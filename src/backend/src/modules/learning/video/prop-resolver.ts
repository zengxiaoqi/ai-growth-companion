/**
 * 道具解析：把分镜声明的**名字**变成可渲染的**几何**（装配期，一次）。
 *
 * 三件事，责任分开：
 *  1. `prop-contract.ts` 决定"这一幕声明了哪些道具"（去重、限量、限长）；
 *  2. 这里决定"每个名字怎么画出来"（内置 → 现画 → 占位件）；
 *  3. 渲染层 `character/prop-glyph.tsx` 只负责把几何按尺寸摆到世界坐标里。
 *
 * 为什么不在渲染帧里生成：Remotion 逐帧渲染、多进程并行、要求确定性。帧内调
 * 模型会得到"同一帧不同 worker 不同图"（画面抖动）、"某一帧失败整片重渲"、
 * 以及"缓存键算不出来"。所以生成在装配期做一次，几何随 props JSON 下发，
 * 渲染是纯函数。对使用者来说同样是"分镜写完、出片就有"，只是不在帧循环里。
 *
 * 失败语义（这条最容易被写错）：**画不出来要看得见**。
 * 返回 null 只会让画面安静地少一个东西，1080 帧里没人找得出来；所以这里
 * 一定给出占位件，并带 warn 说明是哪个名字、哪几幕。
 */

import { PROP_LABELS } from './prop-lexicon';
import {
  PROP_PLACES,
  propIdOf,
  type PropAfford,
  type PropPlace,
  type PropState,
} from './prop-contract';
import { derivePropUsage, type PropGeometry, type PropUsage } from './prop-geometry';

/**
 * 量不出真实占位时的兜底高度占比。
 *
 * 正常路径**不用这个数**：`loadSubjectSvg` 会把生成物光栅化后量 alpha 包围盒，
 * 拿真实的内容高度比（实测 12 个样本落在 0.55~0.95，没有一个正好是 0.75）。
 * 这个常量只服务两种边角：光栅化失败（依赖缺失/渲染器不认某个属性），
 * 以及占位件——占位件是代码画的，它的几何是确定的，见 `placeholderArt`。
 */
export const PROP_GEN_FILL = 0.75;

/**
 * 占位件的内容高度占比。
 *
 * 不是估的：`PlaceholderGlyph` 画的是 `side = canvas × 0.66` 的正方形，
 * 所以它的真实占位就是 0.66。以前沿用 0.75，占位件会被画成目标高度的 88%，
 * 六个占位并排时大小还不一致——占位件本来就该是"缺东西"的信号，
 * 尺寸再乱就变成噪声了。
 */
const PLACEHOLDER_FILL = 0.66;

/** 导出给测试与画廊用：占位件的实际占位比例 */
export const PROP_PLACEHOLDER_FILL = PLACEHOLDER_FILL;

/** 装配期算出的绘图参数：渲染层拿它和尺寸算出最终变换 */
export interface PropArtPayload {
  /** 已消毒、不含外层 <svg>；缺失即占位 */
  markup?: string;
  /** 绘图盒边长（内置 160 / 生成按 viewBox） */
  canvas: number;
  /** 内容占盒高的比例（内置 1 / 生成实测 / 占位 0.66） */
  fill: number;
  /**
   * 内容水平中心在画布里的 x。
   *
   * 缺省（内置道具）表示"画布正中"——内置几何约定成 0..canvas 且居中，
   * 与渲染层的默认值一致，所以老道具一个字节都不会变。
   */
  anchorX?: number;
  /** 内容底边在画布里的 y。缺省表示"按垂直居中推算"（内置道具的老假设） */
  anchorY?: number;
  source: 'builtin' | 'library' | 'generated' | 'placeholder';
  /** 课程级 alpha 几何（§6.1）：同一 id 一课只算一次，使用级派生不写回这里 */
  geometry?: PropGeometry;
}

/** 生成通道的抽象：单测传假实现，生产传视觉素材服务 */
export interface PropSvgSource {
  loadSvg(name: string, styleId?: string): Promise<{
    markup: string;
    canvas: number;
    box?: { fill: number; anchorX: number; anchorY: number };
    geometry?: PropGeometry;
  } | null>;
  /** 内置道具的几何（markup 来自渲染层事实源）；缺省时内置道具不贴 art */
  loadBuiltin?(id: string): Promise<{ markup: string; canvas: number; geometry?: PropGeometry } | null>;
}

/**
 * 渲染输入里的一条道具。
 *
 * 尺寸/位置是**可选**的：历史分镜的 props 只有 {id,label}（那时尺寸统一由
 * PROP_SIZE 决定），新的声明式道具才带 heightRatio 与 place。把这两组混在
 * 一个类型里，是为了让渲染层"有没有声明"不影响读取方式——少一个分支，
 * 就少一处"老课走了新路径"的意外。
 */
export interface ScenePropEntry {
  id: string;
  label: string;
  heightRatio?: number;
  place?: PropPlace;
  holder?: string;
  /** place=on/in 的承载道具 id */
  anchor?: string;
  affords?: PropAfford;
  count?: number;
  state?: PropState;
  parts?: number;
  quote?: string;
  art?: PropArtPayload;
  /** state=open 的内页 / empty|full 的内容物几何：两者不是独立道具，但同样要画 */
  stateArt?: { shows?: PropArtPayload; contents?: PropArtPayload };
  /** 使用级派生（§6.1 第二层）：挂点/部位/降级证据，不写回共享 art */
  usage?: PropUsage;
}

/**
 * 内置道具的名字集合：这些**不走生成**，由渲染层用自带几何画。
 *
 * 为什么用 `PROP_LABELS` 的键：后端拿不到渲染层的 `PROP_BUILTIN_MARKUP`
 * （跨工程 import 会把渲染源码拖进 Nest 的编译产物）。这份集合与渲染层是否
 * 一致由 `test/unit/prop-art.spec.ts` 守着——两边漂移 CI 会红，不会静默
 * 变成"苹果也被重新生成一遍"。
 */
const BUILTIN_IDS = new Set(Object.keys(PROP_LABELS));

/** 占位件：画不出来时用它，至少让人看见"这里差一个东西" */
export function placeholderArt(): PropArtPayload {
  return { canvas: 256, fill: PLACEHOLDER_FILL, source: 'placeholder', markup: undefined };
}

/**
 * 解析一课里所有声明道具的几何。
 *
 * 全部幕一起解析（而不是逐幕）：同一个名字在一节课里只该画一次、只该有一份
 * markup——否则第 1 幕的"水桶"和第 3 幕的"水桶"会长得不一样，孩子会以为是
 * 两个东西。这也是缓存之外的第二道一致性保证。
 */
/**
 * 道具几何的表键：默认风格沿用纯 id（旧缓存/测试口径不变）；声明了非默认
 * 风格时按「风格 + 道具」分开，同一节课里不同幕可以各用各的画风。
 */
function propArtKey(styleId: string | undefined, id: string): string {
  const style = String(styleId || '').trim().toLowerCase();
  return !style || style === 'flat-outline' ? id : `${style}:${id}`;
}

export async function resolveLessonPropArt(
  scenes: Array<{ styleId?: string; props?: ScenePropEntry[] }>,
  source?: PropSvgSource,
  signal?: AbortSignal,
): Promise<Map<string, PropArtPayload>> {
  /** 表键（风格 + id）→ 首次出现的展示名（生成时用名字，不用 id） */
  const wanted = new Map<string, string>();
  /** 表键 → 风格 id（调用 loadSvg 时透传） */
  const styleOf = new Map<string, string | undefined>();
  const order: string[] = [];
  const add = (styleId: string | undefined, name: string, label?: string) => {
    const id = propIdOf(name || label || '');
    if (!id) return;
    const key = propArtKey(styleId, id);
    if (wanted.has(key)) return;
    wanted.set(key, label || name || id);
    styleOf.set(key, styleId);
    order.push(key);
  };
  for (const scene of scenes) {
    for (const prop of scene.props || []) {
      add(scene.styleId, prop.id || prop.label || '', prop.label);
      // state 的内页/内容物也走同一条几何链：它们不是独立道具，但同样要画
      if (prop.state && prop.state.kind !== 'split') {
        add(scene.styleId, prop.state.kind === 'open' ? prop.state.shows : prop.state.contents);
      }
    }
  }

  const result = new Map<string, PropArtPayload>();
  const bareIdOf = (key: string) => (key.includes(':') ? key.slice(key.indexOf(':') + 1) : key);
  const pending = order.filter((key) => !BUILTIN_IDS.has(bareIdOf(key)));

  // 内置道具：markup 与几何由渲染层事实源预热（§6.2）；没有 loader 时保持旧行为（渲染端自带）
  const builtins = await Promise.all(
    order
      .filter((key) => BUILTIN_IDS.has(bareIdOf(key)) && source?.loadBuiltin)
      .map(async (key) => {
        const id = bareIdOf(key);
        signal?.throwIfAborted();
        try {
          const svg = await source!.loadBuiltin!(id);
          if (!svg || !svg.markup) return null;
          const art: PropArtPayload = {
            markup: svg.markup,
            canvas: svg.canvas,
            fill: 1,
            source: 'builtin',
            ...(svg.geometry ? { geometry: svg.geometry } : {}),
          };
          return [key, art] as const;
        } catch {
          signal?.throwIfAborted();
          return null;
        }
      }),
  );
  for (const entry of builtins) if (entry) result.set(entry[0], entry[1]);

  // 生成通道只处理非内置道具
  const resolved = await Promise.all(
    pending.map(async (key) => {
      signal?.throwIfAborted();
      const name = wanted.get(key) || key;
      if (!source) return [key, placeholderArt()] as const;
      try {
        const svg = await source.loadSvg(name, styleOf.get(key));
        if (!svg || !svg.markup) return [key, placeholderArt()] as const;
        const box = svg.box;
        const art: PropArtPayload = {
          markup: svg.markup,
          canvas: svg.canvas,
          fill: box && box.fill > 0 ? box.fill : PROP_GEN_FILL,
          source: 'generated',
          ...(svg.geometry ? { geometry: svg.geometry } : {}),
        };
        // 只有量到了才写下锚点：缺省让渲染层走"居中"的老假设，
        // 而不是把 0 当成合法坐标（0 会把道具整个顶出画面）。
        if (box) {
          art.anchorX = box.anchorX;
          art.anchorY = box.anchorY;
        }
        return [key, art] as const;
      } catch (error) {
        signal?.throwIfAborted();
        return [key, placeholderArt()] as const;
      }
    }),
  );

  for (const [id, art] of resolved) result.set(id, art);

  const missing = resolved.filter(([, art]) => art.source === 'placeholder').map(([id]) => wanted.get(id) || id);
  if (missing.length) {
    // 一条 warn 汇总，不逐条刷屏：运营只需要知道"这一课有哪些名字没画出来"，
    // 想知道细节去看 asset-gen 的层日志（那边记了拒绝原因）。
    // eslint-disable-next-line no-console
    console.warn(
      `[prop-resolver] 占位件 ${missing.length} 个：${missing.join('、')}` +
        `（生成关闭或失败；画面会出现带首字的虚线方块）`,
    );
  }

  return result;
}

/** 把解析结果贴回每一幕的道具声明上（渲染层按 scene.props[].art 取） */
export function attachPropArt(
  scenes: Array<{ styleId?: string; props?: ScenePropEntry[] }>,
  art: Map<string, PropArtPayload>,
): void {
  for (const scene of scenes) {
    for (const prop of scene.props || []) {
      const id = propIdOf(prop.id || prop.label || '');
      const payload = art.get(propArtKey(scene.styleId, id)) ?? art.get(id);
      if (payload) prop.art = payload;
      if (prop.state && prop.state.kind !== 'split') {
        const innerId = propIdOf(prop.state.kind === 'open' ? prop.state.shows : prop.state.contents);
        const inner = art.get(propArtKey(scene.styleId, innerId)) ?? art.get(innerId);
        if (inner) {
          prop.stateArt = prop.state.kind === 'open' ? { shows: inner } : { contents: inner };
        }
      }
    }
  }
}

/**
 * 使用级派生（§6.1 第二层）：按幕 + 道具 + affords/parts/count/state 算挂点。
 *
 * 声明的几何语义没兑现时（找不到空腔、部位尖端不足、local 策略缺几何），
 * 问题码写进这一幕的 contract.degradations，但**不改 place**——把 on/in 悄悄
 * 退成 floor 是方案明确禁止的。
 */
export function attachPropUsage(
  scenes: Array<{
    props?: ScenePropEntry[];
    contract?: { degradations?: string[] };
  }>,
): void {
  for (const scene of scenes) {
    const byId = new Map((scene.props || []).map((prop) => [prop.id, prop]));
    for (const prop of scene.props || []) {
      const needsUsage =
        (prop.parts !== undefined && prop.parts > 0) ||
        prop.state !== undefined ||
        prop.place === 'on' ||
        prop.place === 'in';
      if (!needsUsage) continue;
      const anchor = prop.anchor && prop.anchor !== '@sky' ? byId.get(prop.anchor) : undefined;
      const usage = derivePropUsage({
        place: prop.place,
        affords: prop.affords,
        count: prop.count,
        parts: prop.parts,
        state: prop.state,
        anchorAffords: prop.anchor === '@sky' ? '@sky' : anchor?.affords,
        anchorGeometry: anchor?.art?.geometry ?? null,
        ownGeometry: prop.art?.geometry ?? null,
      });
      prop.usage = usage;
      if (usage.issues.length && scene.contract) {
        const existing = scene.contract.degradations || [];
        const added = usage.issues.map((issue) =>
          issue.code === 'geometry-unavailable'
            ? `${prop.id}:contract-unfulfilled: geometry-unavailable`
            : `${prop.id}:${issue.code}`,
        );
        scene.contract.degradations = [...existing, ...added.filter((code) => !existing.includes(code))];
      }
    }
  }
}

/** 供模板与测试共用：place 的合法值来自契约，避免两边各写一份 */
export const PROP_PLACE_VALUES = PROP_PLACES;
