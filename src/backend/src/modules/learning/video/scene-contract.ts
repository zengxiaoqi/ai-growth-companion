/**
 * 场景契约：一幕分镜**显式声明**的时段、道具状态、承载、数量、部位与编号轨道，
 * 以及这些声明是否和旁白对得上。
 *
 * 这个模块只做两件事：
 *  1. 把模型写的内容归一化成可渲染、可仲裁的结构；
 *  2. 用"引用片段"核对数字，不解析中文语义、不做名词/量词匹配。
 *
 * 数字核对是**位置绑定**：`quote` 去标点后必须是旁白去标点后的子串，
 * 且引用区间里的基数等于声明值。反向核对把旁白里的数字分成数列、算式、
 * 序数、其余四类，只有"其余"必须被引用覆盖。分类只依赖数字书写语法
 * （见方案 §0.1 第 2 条），不依赖任何量词表。
 *
 * 一个刻意的方向差：汉字"一"同时是数词和不定冠词（一起、一个、一些）。
 * 纯语法无法区分，若把反向核对里的 1 也当作未绑定，几乎每句旁白都会失败。
 * 因此反向核对把数值 1 视同缺省数量（不参与核对）；显式写出 count=1 时
 * 正向核对仍然要求 quote。
 */

import {
  ContractProblem,
  DeclaredProp,
  normalizeDeclaredPropsWithProblems,
  normalizePropName,
} from './prop-contract';
import { capabilityOf } from './stage-pure/contract-capabilities';
import { VENUE_IDS } from './stage-pure/venue-ids';
import { isVenueId } from './scene-venue';
import type {
  ContractPlace,
  ContractStateKind,
  DeclaredSemantics,
  TimeOfDay,
} from './stage-pure/contract-capabilities';
import { ACTOR_INSTANCE_MAX, isEnsembleVerb } from './scene-interaction';
import {
  VISUAL_STYLE_IDS,
  normalizeVisualStyleId,
  type VisualStyleId,
} from './visual-styles';

export type SceneSetting = { timeOfDay: TimeOfDay; venue?: string };

export type ActionTrackContract = {
  cells: string[];
  runner?: string;
  path?: number[];
  highlight?: number[];
  quote: string;
};

export type SceneContract = {
  setting?: SceneSetting;
  /** 视觉风格（生成素材时生效）；缺省 = 默认风格 */
  styleId?: VisualStyleId;
  props: DeclaredProp[];
  track?: ActionTrackContract;
  /** 本幕是否声明了群像（同形象多个演员）。空/老分镜为 undefined */
  ensemble?: boolean;
  /** 归一化时发现的问题（字段被丢弃/改写的原因） */
  problems: ContractProblem[];
};

const TIME_OF_DAY: readonly string[] = ['day', 'dusk', 'night'];
const asRecord = (value: unknown): Record<string, any> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : null;
const textOf = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();

export function isTimeOfDay(value: unknown): value is TimeOfDay {
  return typeof value === 'string' && TIME_OF_DAY.includes(value);
}

function normalizeSetting(raw: unknown, problems: ContractProblem[]): SceneSetting | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const record = asRecord(raw);
  // 场地声明先于时段校验：两者独立，场地写坏了不该顺带吞掉 timeOfDay 的诊断
  let venue: string | undefined;
  const rawVenue = textOf(record?.venue ?? record?.place).toLowerCase();
  if (rawVenue) {
    if (isVenueId(rawVenue)) venue = rawVenue;
    else {
      problems.push({
        code: 'setting-invalid-venue',
        detail: `venue "${rawVenue}" is not one of [${VENUE_IDS.join(', ')}]`,
      });
    }
  }
  const tod = textOf(typeof raw === 'string' ? raw : record?.timeOfDay ?? record?.time ?? record?.tod).toLowerCase();
  if (!tod) return undefined;
  if (!isTimeOfDay(tod)) {
    problems.push({ code: 'setting-invalid', detail: `timeOfDay "${tod}" is not day/dusk/night` });
    return undefined;
  }
  return { timeOfDay: tod, ...(venue ? { venue } : {}) };
}

function normalizeIndexList(raw: unknown, cellCount: number): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .map((value) => Math.round(Number(value)))
    .filter((n) => Number.isFinite(n) && n >= 0 && n < cellCount);
  return out.length ? out : undefined;
}

function normalizeTrack(raw: unknown, problems: ContractProblem[]): ActionTrackContract | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const cells = Array.isArray(record.cells)
    ? record.cells.map((cell) => textOf(cell)).filter(Boolean).slice(0, 12)
    : [];
  if (cells.length < 1) {
    problems.push({ code: 'track-cells-missing', detail: 'track needs 1-12 non-empty cells' });
    return undefined;
  }
  const runner = normalizePropName(record.runner ?? record.subject);
  const quote = textOf(record.quote);
  if (!quote) {
    problems.push({ code: 'track-quote-missing', detail: 'track needs quote (a narration fragment)' });
  }
  return {
    cells,
    ...(runner ? { runner } : {}),
    ...(normalizeIndexList(record.path, cells.length) ? { path: normalizeIndexList(record.path, cells.length) } : {}),
    ...(normalizeIndexList(record.highlight, cells.length)
      ? { highlight: normalizeIndexList(record.highlight, cells.length) }
      : {}),
    quote,
  };
}

/** action.track 的契约既可以写在场景顶层，也可以写在模板 params 里 */
function rawTrackOf(rawScene: Record<string, any>): unknown {
  if (rawScene.track !== undefined) return rawScene.track;
  const template = asRecord(rawScene.animationTemplate);
  if (textOf(template?.id) === 'action.track') return template?.params;
  return undefined;
}

/**
 * 一幕后所有写演员的地方，连同"这些演员在演什么动词"：
 *  - performance.actors 是共享表，动作各自继承，所以按整组动作的动词判定；
 *  - performance.actions[].actors 与 interaction.actors 只看自己那一项。
 *
 * 群像校验、数字绑定、契约归一化都要按同一口径读演员，否则同一份声明
 * 在三处被理解成三种东西。
 */
export function rawActorLists(
  rawScene: Record<string, any>,
): Array<{ actors: unknown[]; verbs: string[] }> {
  const lists: Array<{ actors: unknown[]; verbs: string[] }> = [];
  const performance = asRecord(rawScene.performance);
  if (performance) {
    const actions = Array.isArray(performance.actions)
      ? performance.actions.map((item) => asRecord(item)).filter((item): item is Record<string, any> => !!item)
      : [];
    const shared = Array.isArray(performance.actors) ? (performance.actors as unknown[]) : [];
    const actionVerbs = actions.map((action) => textOf(action.verb).toLowerCase()).filter(Boolean);
    if (shared.length && actionVerbs.length) lists.push({ actors: shared, verbs: actionVerbs });
    for (const action of actions) {
      const actors = Array.isArray(action.actors) ? (action.actors as unknown[]) : [];
      if (actors.length) lists.push({ actors, verbs: [textOf(action.verb).toLowerCase()] });
    }
  }
  const interaction = asRecord(rawScene.interaction);
  if (interaction && Array.isArray(interaction.actors)) {
    lists.push({
      actors: interaction.actors as unknown[],
      verbs: [textOf(interaction.verb).toLowerCase()],
    });
  }
  return lists;
}

/** 本幕是否有**可兑现**的群像声明（整数实例数、群像动词、单个形象） */
export function hasRawEnsemble(rawScene: Record<string, any>): boolean {
  return rawActorLists(rawScene).some((list) => {
    if (!list.verbs.length || !list.verbs.every(isEnsembleVerb)) return false;
    return list.actors.some((item) => {
      const count = Number(asRecord(item)?.count);
      return Number.isInteger(count) && count >= 2 && count <= ACTOR_INSTANCE_MAX;
    });
  });
}

function normalizeStyleId(raw: unknown, problems: ContractProblem[]): VisualStyleId | undefined {
  if (raw === undefined || raw === null) return undefined;
  const text = textOf(raw).toLowerCase();
  if (!text) return undefined;
  const styleId = normalizeVisualStyleId(text);
  if (styleId) return styleId;
  problems.push({
    code: 'style-invalid',
    detail: `styleId "${text}" is not one of [${VISUAL_STYLE_IDS.join(', ')}]`,
  });
  return undefined;
}

export function normalizeSceneContract(rawScene: unknown): SceneContract {
  const scene = asRecord(rawScene) || {};
  const problems: ContractProblem[] = [];
  const setting = normalizeSetting(scene.setting, problems);
  if (!setting) {
    problems.push({ code: 'setting-missing', detail: 'v2 scenes require setting.timeOfDay' });
  }
  const styleId = normalizeStyleId(scene.styleId, problems);
  const { props, problems: propProblems } = normalizeDeclaredPropsWithProblems(scene.props);
  problems.push(...propProblems);
  const track = normalizeTrack(rawTrackOf(scene), problems);
  return {
    ...(setting ? { setting } : {}),
    ...(styleId ? { styleId } : {}),
    props,
    ...(track ? { track } : {}),
    ...(hasRawEnsemble(scene) ? { ensemble: true } : {}),
    problems,
  };
}

/** 声明了哪些需要渲染器兑现的语义（空 = 老分镜，不参与能力仲裁） */
export function declaredSemanticsOf(contract: SceneContract): DeclaredSemantics {
  const state = new Set<ContractStateKind>();
  const place = new Set<ContractPlace>();
  let count = false;
  let parts = false;
  for (const prop of contract.props) {
    if (prop.count !== undefined && prop.count > 1) count = true;
    if (prop.parts !== undefined) parts = true;
    if (prop.state) state.add(prop.state.kind);
    if (prop.place === 'on' || prop.place === 'in') place.add(prop.place);
  }
  const setting = contract.setting?.timeOfDay;
  return {
    ...(setting && setting !== 'day' ? { setting } : {}),
    ...(state.size ? { state: [...state] } : {}),
    ...(place.size ? { place: [...place] } : {}),
    ...(count ? { count } : {}),
    ...(parts ? { parts } : {}),
    ...(contract.track ? { track: true } : {}),
    ...(contract.ensemble ? { ensemble: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// 数字语法与引用绑定
// ---------------------------------------------------------------------------

// 数字书写语法（方案 §0.1）：阿拉伯数字、中文数字、序数前缀、顿号/逗号数列、算式符号。
// 这不是词表——它描述的是"数字怎么写在句子里"，不描述任何物品或场景。
const CN_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const NUMERAL_CLASS = '零〇一二两三四五六七八九十';
const NUMBER_TOKEN = new RegExp(`[0-9]+|[${NUMERAL_CLASS}]+`, 'g');
const PUNCT_OR_SPACE = /[\p{P}\p{S}\s]/u;
const SEQUENCE_GAP = /^[\s、,，/]+$/;
const EXPRESSION_NEIGHBOR = /[+\-=×÷*/]/;

type NumberToken = {
  start: number;
  end: number;
  text: string;
  value: number | null;
};

function cnValue(text: string): number | null {
  if (!text) return null;
  if (!text.includes('十')) {
    if (text.length === 1) return CN_DIGITS[text] ?? null;
    // "一二" 这种不规范的连写不当作数字
    return null;
  }
  const [tens, ones] = text.split('十');
  const tensValue = tens === '' ? 1 : CN_DIGITS[tens];
  const onesValue = ones === '' ? 0 : CN_DIGITS[ones];
  if (tensValue === undefined || onesValue === undefined) return null;
  if (text.split('十').length > 2) return null;
  return tensValue * 10 + onesValue;
}

function tokenValue(text: string): number | null {
  if (/^[0-9]+$/.test(text)) return Number(text);
  return cnValue(text);
}

function scanNumbers(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  NUMBER_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMBER_TOKEN.exec(text))) {
    tokens.push({
      start: match.index,
      end: match.index + match[0].length,
      text: match[0],
      value: tokenValue(match[0]),
    });
  }
  return tokens;
}

/** 去标点（含空白与符号），同时记录每个字符在原文里的位置 */
function stripWithMap(text: string): { stripped: string; map: number[] } {
  let stripped = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (PUNCT_OR_SPACE.test(char)) continue;
    stripped += char;
    map.push(i);
  }
  return { stripped, map };
}

export function stripPunctuation(text: string): string {
  return stripWithMap(text).stripped;
}

/** quote 在旁白里的原文区间（去标点后匹配，返回原文坐标） */
export function quoteRange(narration: string, quote: string): { start: number; end: number } | null {
  const quoteStripped = stripPunctuation(quote || '');
  if (!quoteStripped) return null;
  const { stripped, map } = stripWithMap(narration || '');
  const index = stripped.indexOf(quoteStripped);
  if (index < 0) return null;
  return { start: map[index], end: map[index + quoteStripped.length - 1] + 1 };
}

/** 引用片段是否本幕旁白里逐字存在的片段（templateReason 用它） */
export function isNarrationFragment(narration: string, fragment: string, minLength = 4): boolean {
  const stripped = stripPunctuation(fragment || '');
  if (stripped.length < minLength) return false;
  return stripPunctuation(narration || '').includes(stripped);
}

type Binding = {
  dimension: string;
  value: number | null;
  quote: string;
  propId?: string;
  label?: string;
};

type QuoteInterval = { start: number; end: number; binding: Binding };

function collectBindings(
  contract: SceneContract,
  rawScene: Record<string, any>,
  templateId: string | undefined,
  params: Record<string, any> | undefined,
): Binding[] {
  const bindings: Binding[] = [];
  for (const prop of contract.props) {
    if (prop.count !== undefined) {
      bindings.push({ dimension: 'count', value: prop.count, quote: prop.quote || '', propId: prop.id, label: prop.label });
    }
    if (prop.parts !== undefined) {
      bindings.push({ dimension: 'parts', value: prop.parts, quote: prop.quote || '', propId: prop.id, label: prop.label });
    }
    if (prop.state?.kind === 'split') {
      bindings.push({ dimension: 'pieces', value: prop.state.pieces, quote: prop.quote || '', propId: prop.id, label: prop.label });
    }
  }
  // 演员群像同样是数量声明：反向核对（旁白数字必须被某条 quote 覆盖）要认得它，
  // 否则"三只小兔"会被 v2 当成没绑定的数字，把合法群像判成问题。
  const seen = new Set<string>();
  for (const list of rawActorLists(rawScene)) {
    if (!list.verbs.length || !list.verbs.every(isEnsembleVerb)) continue;
    for (const item of list.actors) {
      const entry = asRecord(item);
      const count = Number(entry?.count);
      const quote = textOf(entry?.quote);
      // 缺 quote 由群像审计回喂（它知道演员名），这里不重复报
      if (!quote || !Number.isInteger(count) || count < 2 || count > ACTOR_INSTANCE_MAX) continue;
      const key = `${count}|${quote}`;
      if (seen.has(key)) continue;
      seen.add(key);
      bindings.push({
        dimension: 'actor-count',
        value: count,
        quote,
        label: textOf(entry?.label) || textOf(entry?.id),
      });
    }
  }
  // 只有渲染能力真的把 count 当数量的模板才走绑定检查：action.recap 之类也有
  // 名为 count 的参数（版面份数），但它画的不是"旁白里的 N 个东西"。
  const templateCountsObjects = capabilityOf(templateId)?.consumes.count === true;
  if (!templateCountsObjects) return bindings;
  for (const key of ['count', 'targetCount']) {
    const raw = params?.[key];
    const value = Number(raw);
    if (raw === undefined || raw === null || !Number.isFinite(value)) continue;
    // 缺省的 1 是渲染默认值，不是数量声明
    if (Math.round(value) === 1) continue;
    bindings.push({ dimension: `template:${key}`, value: Math.round(value), quote: textOf(params?.quote) });
  }
  return bindings;
}

/** 数列：3 个及以上、相邻两个数字之间只有顿号/逗号/斜杠 */
function sequenceRuns(narration: string, tokens: NumberToken[]): Array<{ from: number; to: number }> {
  const runs: Array<{ from: number; to: number }> = [];
  let runStart = 0;
  while (runStart < tokens.length) {
    let runEnd = runStart;
    while (runEnd + 1 < tokens.length) {
      const gap = narration.slice(tokens[runEnd].end, tokens[runEnd + 1].start);
      if (!SEQUENCE_GAP.test(gap)) break;
      runEnd += 1;
    }
    if (runEnd - runStart + 1 >= 3) runs.push({ from: runStart, to: runEnd });
    runStart = runEnd + 1;
  }
  return runs;
}

/** 反向核对时把旁白数字分类：数列/算式/序数/数值 1 不要求逐项绑定 */
function exemptIndices(narration: string, tokens: NumberToken[]): Set<number> {
  const exempt = new Set<number>();
  for (const run of sequenceRuns(narration, tokens)) {
    for (let i = run.from; i <= run.to; i += 1) exempt.add(i);
  }
  tokens.forEach((token, index) => {
    if (token.value === 1) exempt.add(index);
    const before = narration.slice(0, token.start).trimEnd().slice(-1);
    const after = narration.slice(token.end).trimStart().slice(0, 1);
    if (before === '第') exempt.add(index);
    if (EXPRESSION_NEIGHBOR.test(before) || EXPRESSION_NEIGHBOR.test(after)) exempt.add(index);
  });
  return exempt;
}

function sequenceValues(tokens: NumberToken[]): number[] | null {
  if (tokens.length < 3) return null;
  const values = tokens.map((token) => token.value);
  return values.every((value): value is number => value !== null) ? values : null;
}

/**
 * quote 是否把旁白里的这个数绑住：quote 是旁白片段，且区间内只有一个基数
 * 等于 value（或是一串在该 value 上的数列）。演员群像与道具 count 共用这条判据。
 */
export function quoteBindsNumber(narration: string, quote: string, value: number): boolean {
  const range = quoteRange(narration, quote);
  if (!range) return false;
  const tokens = scanNumbers(narration).filter(
    (token) => token.start >= range.start && token.end <= range.end,
  );
  const sequence = sequenceValues(tokens);
  if (sequence) return sequence.includes(value);
  return tokens.length === 1 && tokens[0].value === value;
}

export type ContractAudit = {
  contract: SceneContract;
  semantics: DeclaredSemantics;
  problems: ContractProblem[];
  hints: string[];
};

/**
 * 核对一幕后：归一化问题 + 正向绑定（画了没说）+ 反向绑定（说了没画）。
 *
 * `templateId/params` 只用于数量类模板（count / targetCount）：它们和道具的 count
 * 走同一条绑定检查，不另开一套。
 */
export function auditSceneContract(
  rawScene: unknown,
  narration: string,
  templateId?: string,
  params?: Record<string, any>,
): ContractAudit {
  const contract = normalizeSceneContract(rawScene);
  const problems: ContractProblem[] = [...contract.problems];
  const hints: string[] = [];
  const intervals: QuoteInterval[] = [];
  const bindings = collectBindings(contract, asRecord(rawScene) || {}, templateId, params);

  for (const binding of bindings) {
    if (!binding.quote) {
      problems.push({
        code: 'missing-quote',
        detail: `${binding.dimension} ${binding.value ?? '?'} needs a quote from narration`,
        ...(binding.propId ? { propId: binding.propId } : {}),
      });
      continue;
    }
    const range = quoteRange(narration, binding.quote);
    if (!range) {
      problems.push({
        code: 'quote-not-in-narration',
        detail: `quote "${binding.quote}" is not a fragment of narration`,
        ...(binding.propId ? { propId: binding.propId } : {}),
      });
      continue;
    }
    intervals.push({ ...range, binding });
    if (binding.label && !stripPunctuation(binding.quote).includes(stripPunctuation(binding.label))) {
      hints.push(`${binding.dimension} quote "${binding.quote}" does not contain prop label "${binding.label}"`);
    }
    if (binding.value === null) continue;
    const tokens = scanNumbers(narration).filter((token) => token.start >= range.start && token.end <= range.end);
    const sequence = sequenceValues(tokens);
    if (sequence) {
      if (!sequence.includes(binding.value)) {
        problems.push({
          code: 'count-mismatch',
          detail: `quote "${binding.quote}" has sequence [${sequence.join(',')}] without declared ${binding.value}`,
          ...(binding.propId ? { propId: binding.propId } : {}),
        });
      }
      continue;
    }
    if (tokens.length !== 1 || tokens[0].value !== binding.value) {
      problems.push({
        code: 'count-mismatch',
        detail: `quote "${binding.quote}" must contain exactly one base equal to ${binding.value}`,
        ...(binding.propId ? { propId: binding.propId } : {}),
      });
    }
  }

  if (contract.track) {
    const quote = contract.track.quote;
    const range = quote ? quoteRange(narration, quote) : null;
    if (!quote) {
      problems.push({ code: 'track-quote-missing', detail: 'track needs quote (a narration fragment)' });
    } else if (!range) {
      problems.push({ code: 'quote-not-in-narration', detail: `track quote "${quote}" is not a fragment of narration` });
    } else {
      intervals.push({ ...range, binding: { dimension: 'track', value: null, quote } });
      const expected = contract.track.cells
        .map((cell) => tokenValue(cell))
        .filter((value): value is number => value !== null);
      if (expected.length === contract.track.cells.length) {
        const actual = scanNumbers(narration)
          .filter((token) => token.start >= range.start && token.end <= range.end)
          .map((token) => token.value);
        if (actual.length !== expected.length || actual.some((value, index) => value !== expected[index])) {
          problems.push({
            code: 'track-mismatch',
            detail: `track cells [${expected.join(',')}] do not match quote numbers [${actual.join(',')}]`,
          });
        }
      }
    }
  }

  const tokens = scanNumbers(narration);
  const hasQuantitySource = Boolean(contract.track) || bindings.some((b) => b.dimension.startsWith('template:'));
  if (hasQuantitySource) {
    // 数列本身不要求逐项绑定，但数量类渲染器要按整串读：整串必须落在某个 quote 里
    for (const run of sequenceRuns(narration, tokens)) {
      const from = tokens[run.from].start;
      const to = tokens[run.to].end;
      const covered = intervals.some((interval) => interval.start <= from && interval.end >= to);
      if (!covered) {
        problems.push({
          code: 'sequence-unquoted',
          detail: `number sequence "${narration.slice(from, to)}" is not covered by any quote`,
        });
      }
    }
  }

  const exempt = exemptIndices(narration, tokens);
  tokens.forEach((token, index) => {
    if (exempt.has(index)) return;
    if (intervals.some((interval) => token.start >= interval.start && token.end <= interval.end)) return;
    problems.push({
      code: 'unbound-number',
      detail: `narration number "${token.text}" is not covered by any declared quote`,
    });
  });

  return { contract, semantics: declaredSemanticsOf(contract), problems, hints };
}