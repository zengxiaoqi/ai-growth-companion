/**
 * 道具契约：分镜怎么**声明**道具，以及声明的边界在哪。
 *
 * 为什么换掉旧做法：道具曾经由一张 10 项词表从旁白里"猜"出来
 * （`video/prop-lexicon.ts`，现已退为只读兼容层）。猜的问题不是不准，是
 * **封闭**——词表不认的词，分镜就不敢写（写了也白写），于是语料里只剩
 * 苹果和皮球。等于让一张 10 行的表决定了课程内容能说什么。
 *
 * 现在反过来：写分镜的模型直接声明这一幕有哪些实物（`props[].name` 是自由
 * 字符串），我们只约束**空间关系**与**数量**——那是契约该管的事，不是内容。
 *
 * 这里刻意不做的事：
 *  - 不给"允许的道具名"清单（那又是枚举）；
 *  - 不按词猜 place（模型说"手里拿着"就是 hand，我们不去解析中文）；
 *  - 不替模型补道具（声明的画不出来 → 占位件 + warn，见 prop-resolver）。
 */

/** `place` 是空间关系，不是内容：拿在手里 / 放在地上 / 穿在身上 / 在 X 上 / 在 X 里 */
export const PROP_PLACES = ['hand', 'floor', 'worn', 'on', 'in'] as const;
export type PropPlace = (typeof PROP_PLACES)[number];

/** 锚点能提供的几何类别；`@sky` 是场景级承载方 */
export const PROP_AFFORDS = ['surface', 'container', 'canopy', 'page', '@sky'] as const;
export type PropAfford = (typeof PROP_AFFORDS)[number];

export const PROP_STATE_KINDS = ['split', 'open', 'empty', 'full'] as const;
export type PropStateKind = (typeof PROP_STATE_KINDS)[number];

export type PropState =
  | { kind: 'split'; pieces: number; from?: number }
  | { kind: 'open'; shows: string; from?: number }
  | { kind: 'empty' | 'full'; contents: string; from?: number };

/** 每幕最多几个道具：再多画面就成杂货铺，而且生成预算会被一节课吃光 */
export const MAX_PROPS_PER_SCENE = 3;
/** 名字上限：超过这个长度的多半不是名词，而是半句话 */
export const MAX_PROP_NAME_LENGTH = 12;
/** 缺省高度比：约等于一个"能看清但不抢戏"的小物件 */
export const DEFAULT_PROP_HEIGHT_RATIO = 0.35;
export const MIN_PROP_HEIGHT_RATIO = 0.08;
export const MAX_PROP_HEIGHT_RATIO = 0.9;

export interface DeclaredProp {
  /** 规范化后的名字，同课去重用 */
  id: string;
  /** 展示用名字（保留原样，只去首尾空白与多余空格） */
  label: string;
  heightRatio: number;
  place: PropPlace;
  holder?: string;
  /** place=on/in 时的承载方（另一个道具的 id） */
  anchor?: string;
  /** 这个道具作为承载方能提供的几何类别 */
  affords?: PropAfford;
  /** 显式数量。缺省 1 只是渲染默认值，不算声明（不参与绑定检查） */
  count?: number;
  state?: PropState;
  /** 部位编号个数（手指、星角、花瓣都适用，不对"手"特判） */
  parts?: number;
  /** 数量/状态绑定到旁白原文的片段；显式数量必须带 */
  quote?: string;
}

/** 归一化过程中的问题：不中断，但必须可见（写进证据/生成反馈） */
export type ContractProblem = {
  code: string;
  detail: string;
  propId?: string;
};

/**
 * 道具声明不再单独读开关：`scene-contract-mode.ts` 的 `sceneContractMode()`
 * 是唯一读取入口（off/props/v2），否则 PROP_GEN 与 SCENE_CONTRACT_V2 会在
 * 不同代码路径上各自解释"开了没有"，字段在某个中转点被静默丢掉。
 */

/** 名字规范化：这道闸门只挡"明显不是名词"的输入，不判断词义 */
export function normalizePropName(raw: unknown): string {
  const text = String(raw ?? '')
    // 控制字符与零宽字符会让"同一个名字"在去重时变成两个
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length > MAX_PROP_NAME_LENGTH) return '';
  // 纯标点/纯数字不能当道具名（"3""!!"），但"7 号球"这种是合法的
  if (!/[\u4e00-\u9fa5a-zA-Z]/.test(text)) return '';
  return text;
}

/** id 只用于去重与查找：英文小写，中文原样 */
export function propIdOf(name: string): string {
  return name.trim().toLowerCase();
}

function clampRatio(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PROP_HEIGHT_RATIO;
  return Math.min(MAX_PROP_HEIGHT_RATIO, Math.max(MIN_PROP_HEIGHT_RATIO, n));
}

function normalizePlace(value: unknown): PropPlace | null {
  const raw = String(value ?? '').toLowerCase();
  return (PROP_PLACES as readonly string[]).includes(raw) ? (raw as PropPlace) : null;
}

const asRecord = (value: unknown): Record<string, any> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null;

const intIn = (value: unknown, lo: number, hi: number): number | null => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
};

const textOf = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * 状态的规范形状是 `state: { kind, pieces|shows|contents, from }`，但模型也常写
 * `state: "split", pieces: 4`（细节放在兄弟字段上）。两种都读：拆分只认嵌套里的
 * `count` 当作 pieces，平铺的 `count` 是道具数量，不能当切块数。
 */
function normalizeState(
  raw: unknown,
  source: Record<string, any>,
  problems: ContractProblem[],
  propId: string,
): PropState | undefined {
  if (raw === undefined || raw === null || raw === 'whole') return undefined;
  const record = asRecord(raw);
  const kind = textOf(typeof raw === 'string' ? raw : record?.kind ?? record?.type ?? record?.state).toLowerCase();
  if (!(PROP_STATE_KINDS as readonly string[]).includes(kind)) {
    problems.push({ code: 'state-unknown', detail: `unknown state "${kind}"`, propId });
    return undefined;
  }
  const nested = Boolean(record);
  const from = intIn(nested ? record?.from ?? record?.stateFrom : source.from ?? source.stateFrom, 0, 99) ?? undefined;
  if (kind === 'split') {
    const pieces = intIn(nested ? record?.pieces ?? record?.count : source.pieces, 2, 8);
    if (pieces === null) {
      problems.push({ code: 'split-pieces-invalid', detail: 'split needs pieces 2-8', propId });
      return undefined;
    }
    return { kind: 'split', pieces, ...(from !== undefined ? { from } : {}) };
  }
  const inner = nested
    ? record?.shows ?? record?.content ?? record?.inside
    : source.shows ?? source.content ?? source.inside;
  if (kind === 'open') {
    const shows = normalizePropName(inner);
    if (!shows) {
      problems.push({ code: 'open-shows-missing', detail: 'open needs shows (a prop name)', propId });
      return undefined;
    }
    return { kind: 'open', shows, ...(from !== undefined ? { from } : {}) };
  }
  const contents = normalizePropName(
    nested ? record?.contents ?? record?.content ?? record?.shows : source.contents ?? source.content ?? source.shows,
  );
  if (!contents) {
    problems.push({ code: 'state-contents-missing', detail: `${kind} needs contents (a prop name)`, propId });
    return undefined;
  }
  return { kind: kind as 'empty' | 'full', contents, ...(from !== undefined ? { from } : {}) };
}

/**
 * 把模型写的 `props` 变成可渲染的声明。
 *
 * 宽容读、严格出：接受字符串、对象、单值或数组（模型三种都写过），
 * 出去的一定是去重、限长、限量的列表。**不可解析的项直接丢**，
 * 不猜、不补——猜出来的道具比没有道具更让人困惑。
 */
export function normalizeDeclaredPropsWithProblems(raw: unknown): {
  props: DeclaredProp[];
  problems: ContractProblem[];
} {
  const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  const out: DeclaredProp[] = [];
  const problems: ContractProblem[] = [];
  const seen = new Set<string>();

  for (const item of list) {
    if (out.length >= MAX_PROPS_PER_SCENE) break;
    const source = typeof item === 'string' ? { name: item } : asRecord(item) || {};
    const label = normalizePropName(source.name ?? source.label ?? source.subject ?? source.id);
    if (!label) continue;
    const id = propIdOf(label);
    if (seen.has(id)) continue;

    let state = normalizeState(source.state, source, problems, id);
    // shows / contents 各算一个道具名额：它们同样要被画出来
    const budgetCost = 1 + (state && state.kind !== 'split' ? 1 : 0);
    if (out.length + budgetCost > MAX_PROPS_PER_SCENE) {
      problems.push({ code: 'prop-budget', detail: `${id} exceeds MAX_PROPS_PER_SCENE (shows/contents count)`, propId: id });
      continue;
    }
    seen.add(id);

    const holderRaw = source.holder ?? source.actorId ?? source.by;
    let holder = typeof holderRaw === 'string' && holderRaw.trim() ? holderRaw.trim().toLowerCase() : undefined;

    let place = normalizePlace(source.place ?? source.at);
    const anchor = normalizePropName(source.anchor ?? source.on ?? source.in);
    let anchorId = anchor ? propIdOf(anchor) : undefined;
    const affordsRaw = textOf(source.affords).toLowerCase();
    const affords = (PROP_AFFORDS as readonly string[]).includes(affordsRaw)
      ? (affordsRaw as PropAfford)
      : undefined;
    if (affordsRaw && !affords) {
      problems.push({ code: 'affords-unknown', detail: `unknown affords "${affordsRaw}"`, propId: id });
    }

    // worn 保留旧语义，不与 anchor/state 组合；同时出现时丢掉后两者
    if (place === 'worn') {
      if (anchorId || state) {
        problems.push({ code: 'worn-conflict', detail: 'worn drops anchor/state', propId: id });
      }
      anchorId = undefined;
      state = undefined;
    } else if (anchorId) {
      if (anchorId === id) {
        problems.push({ code: 'anchor-self', detail: 'prop cannot be anchored to itself', propId: id });
        anchorId = undefined;
      } else if (holder) {
        problems.push({ code: 'holder-anchor-conflict', detail: 'anchor wins over holder', propId: id });
        holder = undefined;
      }
      if (place !== 'on' && place !== 'in') {
        if (place) {
          problems.push({ code: 'anchor-requires-on-in', detail: `place "${place}" replaced by "on" because anchor is set`, propId: id });
        }
        place = 'on';
      }
    } else if (place === 'on' || place === 'in') {
      problems.push({ code: 'anchor-missing', detail: `place "${place}" needs an anchor`, propId: id });
    }
    if (!place) place = holder ? 'hand' : 'floor';

    const countRaw = source.count ?? source.quantity;
    let count = intIn(countRaw, 1, 10) ?? undefined;
    if (countRaw !== undefined && count === undefined) {
      problems.push({ code: 'count-invalid', detail: 'count must be an integer 1-10', propId: id });
    }
    const partsRaw = source.parts ?? source.partCount;
    const parts = intIn(partsRaw, 1, 10) ?? undefined;
    if (partsRaw !== undefined && parts === undefined) {
      problems.push({ code: 'parts-invalid', detail: 'parts must be an integer 1-10', propId: id });
    }
    if (state?.kind === 'split' && count !== undefined) {
      // split 是一个物体切成几块；"N 个切开的苹果"要写 N 个道具
      problems.push({ code: 'split-count-conflict', detail: 'split drops explicit count', propId: id });
      count = undefined;
    }
    const quote = textOf(source.quote) || undefined;

    out.push({
      id,
      label,
      heightRatio: clampRatio(source.heightRatio ?? source.height ?? source.size),
      place,
      ...(holder ? { holder } : {}),
      ...(anchorId ? { anchor: anchorId } : {}),
      ...(affords ? { affords } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(state ? { state } : {}),
      ...(parts !== undefined ? { parts } : {}),
      ...(quote ? { quote } : {}),
    });
  }

  validateAnchors(out, problems);
  return { props: out, problems };
}

/** 锚点自引用/未知/嵌套/循环的收口校验（组合规则见方案 §4.7） */
function validateAnchors(props: DeclaredProp[], problems: ContractProblem[]): void {
  const byId = new Map(props.map((prop) => [prop.id, prop]));
  for (const prop of props) {
    if (!prop.anchor) continue;
    // @sky 是场景级承载方（§4.3），不要求存在同名道具
    if (prop.anchor === '@sky') continue;
    const anchor = byId.get(prop.anchor);
    if (!anchor) {
      problems.push({ code: 'anchor-unknown', detail: `anchor "${prop.anchor}" is not a declared prop`, propId: prop.id });
      continue;
    }
    if (anchor.anchor) {
      // 只允许一层：A 在 B 上，B 不能再在 C 上
      problems.push({ code: 'anchor-nested', detail: `"${anchor.id}" is itself anchored; nesting depth is 1`, propId: prop.id });
      delete prop.anchor;
      if (prop.place === 'on' || prop.place === 'in') prop.place = 'floor';
      continue;
    }
    // 循环：跟随 anchor 链，超过 1 跳即拒绝
    const seen = new Set([prop.id]);
    let cursor: DeclaredProp | undefined = anchor;
    let hops = 0;
    while (cursor?.anchor && hops < props.length + 1) {
      if (seen.has(cursor.id)) {
        problems.push({ code: 'anchor-cycle', detail: 'anchor cycle detected', propId: prop.id });
        delete prop.anchor;
        if (prop.place === 'on' || prop.place === 'in') prop.place = 'floor';
        break;
      }
      seen.add(cursor.id);
      cursor = byId.get(cursor.anchor);
      hops += 1;
    }
  }
}

/** 兼容旧调用：只要道具列表，不要问题清单 */
export function normalizeDeclaredProps(raw: unknown): DeclaredProp[] {
  return normalizeDeclaredPropsWithProblems(raw).props;
}
