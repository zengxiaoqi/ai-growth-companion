/**
 * 场景计划（编译层）：把分镜的结构化信号编译成渲染层能按键分派的 `ScenePlan`。
 *
 * 为什么要有这一层：
 * 渲染模板（`science-stage.tsx`）是写进任务目录的字符串，import 不到后端的
 * `choreography` / `scene-graph` / `scene-interaction`，于是它只能从旁白文本里
 * 重新猜"谁在变大""哪里是安全提示"。r18 的实测是：`beats.motion` 18/18 拍都有，
 * 模板一次没读；`swell` 0/21；六个场景六种 relation，渲染出来却是同一种卡片网格。
 *
 * 编译层把"猜"收回服务端一次做完，且是纯函数：同样的 scene 永远得到同样的 plan。
 * 渲染层只剩三件事——按 `mode` 选舞台、按 `beats[].motion` 推动效、按
 * `actions[].primitive` 演状态变化。
 *
 * 硬规则：
 *  - 任何兜底都写进 `degradations`，不静默（§9.7 原则 3）。
 *  - 不调用 LLM，不读全局状态，不做主题分支——主题只出现在 `visual-lexicon` 数据里。
 */

import {
  MOTION_PRESETS,
  ageMotionProfile,
  beatWindows,
  enforceAgeProfile,
  sanitizeBeats,
  splitSentences,
  type MotionPreset,
} from './choreography';
import { normalizeSceneGraph, type GraphNode, type SceneGraph } from './scene-graph';
import {
  PRIMITIVE_TRENDS,
  TRANSFORM_PRIMITIVES,
  primitiveForPhrase,
  primitiveForSwell,
  type TransformPrimitive,
} from './transform-primitives';
import { labelWithNarrationModifier, resolveVisual, scaleForLabel } from './visual-lexicon';

export const SCENE_PLAN_MODES = ['show', 'process', 'cycle', 'compare', 'flow', 'group'] as const;
export type ScenePlanMode = (typeof SCENE_PLAN_MODES)[number];

/**
 * 计划编译口径版本。改编译规则（派生实体、焦点/入场策略、布局分派）后必须递增，
 * 并确保 `AUTHOR_VERSION` 引用它（§9.7.8.4）：否则重试会按旧规则重放磁盘上的
 * props 与候选证据，新的编译逻辑永远到不了成片（task 48 attempt 20 实测）。
 */
export const SCENE_PLAN_VERSION = 3;

export type ScenePlanEntity = {
  nodeId: string;
  label: string;
  category: string;
  shape: string;
  tint?: string;
  role: string;
  sign?: string;
  /** 总结卡的补充说明（编译层派生的旁白分句） */
  detail?: string;
  /** 总结卡对应的图谱节点：让素材层能用该节点已生成的图标与形状 */
  sourceId?: string;
  /** 入场帧：按节点顺序错开，且必须早于该节点首次被讲解的拍 */
  enter?: number;
  /** 尺寸修饰语（大/小）带出的渲染缩放 */
  scale?: number;
  /** 占位形（只表动作，不是实物）——编译期会换成场景主题的实物形 */
  placeholder?: boolean;
  /**
   * 形变方向（expand/contract）：动作卡是主体的一个「状态」而非瞬时动效，
   * 基线几何随方向不同，抽帧任意一帧都能分辨「拉长」与「缩回」。
   */
  trend?: 'expand' | 'contract';
  /**
   * 动作节点背后的实物形状。旁白讲「拉长泡泡糖」时，只画箭头儿童对不上主体，
   * 画面要同时出现糖块（subjectShape）和变形箭头。
   */
  subjectShape?: string;
  subjectTint?: string;
};

export type ScenePlanBeat = {
  sentenceIndex: number;
  span?: number;
  /** [起始帧, 结束帧)，相对场景 */
  frameSpan: [number, number];
  focus?: string;
  reveal: string[];
  motion: MotionPreset;
};

export type ScenePlanAction = {
  nodeId: string;
  primitive: TransformPrimitive;
  /** 原语参数端点（0..1），缺省 0→1 */
  from?: number;
  to?: number;
  frameSpan: [number, number];
};

export type ScenePlanCaution = {
  kind: 'safety' | 'risk';
  text: string;
  frameSpan: [number, number];
};

export type ScenePlan = {
  mode: ScenePlanMode;
  /** 布局签名：mode + 构图变体。§9.7.8 的"布局签名数量"按它统计。 */
  layout: string;
  entities: ScenePlanEntity[];
  beats: ScenePlanBeat[];
  actions: ScenePlanAction[];
  cautions: ScenePlanCaution[];
  degradations: string[];
};

export type ScenePlanInput = {
  id: string;
  title?: string;
  narration: string;
  durationFrames: number;
  topic?: string;
  accentColor?: string;
  beats?: unknown;
  sceneGraph?: { relation?: unknown; caption?: unknown; nodes?: unknown } | null;
  figure?: { labels?: Array<{ text?: unknown }>; shapes?: unknown[] } | null;
  summaryPoints?: Array<{ title?: unknown; detail?: unknown }>;
  sceneType?: string;
  /** 分镜若直接给了警示（未来字段），优先于旁白推导 */
  cautions?: Array<{ kind?: unknown; text?: unknown }>;
};

export type ScenePlanContext = {
  fps?: number;
  ageGroup?: string;
};

/**
 * 安全/风险提示的唯一推导口径。
 *
 * 以前这一组正则有两份：模板里的场景提示条，和 `agent-remotion.service.ts`
 * 的抽帧锚点。两份必然漂移——QA 抽的帧和画面上显示的提示条不是同一句。
 * 现在只在这里出现，`plan.cautions` 同时供场景提示、抽帧锚点和 QA 采样。
 */
export const CAUTION_RULES: Array<{ kind: 'safety' | 'risk'; pattern: RegExp }> = [
  {
    kind: 'safety',
    pattern: /不能吞|不要吞|别吞|勿吞|不能吃|不要吃|do not swallow|don't swallow/i,
  },
  {
    kind: 'risk',
    pattern: /太大.{0,4}破|会破|爆裂|burst|pop/i,
  },
];

/** 提示条比旁白提前出现的量：原 `clauseStartFrame` 的 leadSeconds=2 同口径。 */
export const CAUTION_LEAD_SEC = 2;

type ClauseSpan = { text: string; start: number; end: number };

/** 逗号级分句的帧窗（按字数比例）。提示条与 QA 锚点都按这个口径。 */
export function clauseFrameSpans(narration: string, durationFrames: number): ClauseSpan[] {
  const clauses = String(narration || '')
    .split(/[，。！？；,.!?;]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!clauses.length) return [];
  const weights = clauses.map((clause) => Math.max(1, clause.length));
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let cursor = 0;
  return clauses.map((text, index) => {
    const start = Math.floor((durationFrames * cursor) / total);
    cursor += weights[index];
    const end = index + 1 === clauses.length
      ? durationFrames
      : Math.floor((durationFrames * cursor) / total);
    return { text, start, end: Math.max(start + 1, end) };
  });
}

function clampFrame(value: number, durationFrames: number): number {
  return Math.max(0, Math.min(durationFrames, Math.round(value)));
}

function entityForNode(node: GraphNode, narration = '', siblings: Set<string> = new Set()): ScenePlanEntity {
  // 屏幕上的字与图形必须一致：label 本身命中形状词（「小圆片」）时以 label 为准，
  // 否则才回落到 subject（检索用名词）。否则「小圆片」会因 subject「泡泡糖片」
  // 里更长的「泡泡糖」命中而被画成糖条。
  const display = labelWithNarrationModifier(node.label || node.subject, narration, siblings);
  const byLabel = resolveVisual(display);
  const visual = byLabel.shape === 'label-card' ? resolveVisual(`${node.subject || ''} ${display}`.trim()) : byLabel;
  const scale = scaleForLabel(display);
  const subjectDisplay = String(node.subject || '').trim();
  const subjectVisual = subjectDisplay && subjectDisplay !== display ? resolveVisual(subjectDisplay) : undefined;
  // 动作占位形（拉长/缩回）要带着它作用的主体一起出现，否则画面只有箭头
  const subjectShape = visual.placeholder && subjectVisual
    && !subjectVisual.placeholder && subjectVisual.shape !== 'label-card' && subjectVisual.shape !== visual.shape
    ? subjectVisual.shape
    : undefined;
  const subjectTint = subjectShape ? subjectVisual?.tint : undefined;
  // 动作名 → 形变方向：占位卡画的是状态的「样子」，不只是箭头方向。
  const trend = visual.placeholder
    ? PRIMITIVE_TRENDS[primitiveForSwell(node.swell) ?? primitiveForPhrase(`${display} ${subjectDisplay}`) as TransformPrimitive]
    : undefined;
  return {
    nodeId: node.id,
    label: display,
    category: visual.category,
    shape: visual.shape,
    ...(visual.tint ? { tint: visual.tint } : {}),
    role: node.role,
    ...(node.sign ? { sign: node.sign } : {}),
    ...(scale ? { scale } : {}),
    ...(visual.placeholder ? { placeholder: true } : {}),
    ...(trend ? { trend } : {}),
    ...(subjectShape ? { subjectShape } : {}),
    ...(subjectTint ? { subjectTint } : {}),
  };
}

/** 「粉红色是草莓味」→ 草莓味：旁白用判断句给名词补属性时，屏幕卡片同步补这一行。 */
function copulaDetail(label: string, narration: string): string | undefined {
  const text = String(label || '').trim();
  const sentence = String(narration || '');
  if (!text) return undefined;
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = sentence.match(new RegExp(`${escaped}\\s*是([^，。！？；,.!?;]{1,8})`));
  const detail = match ? match[1].trim() : '';
  return detail && detail !== text ? detail : undefined;
}

/** 总结卡里的填充句/安全句口径，和模板旧逻辑同源，现在只留一份。 */
const SUMMARY_FILLER = /^(小朋友|今天|接下来|现在|首先|然后|最后|记住|看一看|听一听)/;
const SUMMARY_SAFETY = /安全|不能|不要|别|记得|必须|小心|危险|帮助/;

function summaryTitle(node: GraphNode): string {
  const subject = String(node.subject || '').trim();
  if (subject && !/^n\d+$/i.test(subject)) return subject;
  const label = String(node.label || '').trim();
  return /^n\d+$/i.test(label) ? '' : label;
}

/**
 * 总结卡的图来自"这张卡在讲什么"，不是"来源节点是什么类别"。
 * 抽象源（颜色/味道）借不到实体形状时按卡名解析词表——「彩色泡泡糖」画糖块，
 * 不画彩虹弧；动作节点（placeholder）例外，拉长/缩回的箭头就是这张卡要讲的东西。
 */
function summaryVisual(
  label: string,
  source: ScenePlanEntity | undefined,
): Pick<ScenePlanEntity, 'category' | 'shape'> & { tint?: string; subjectShape?: string; subjectTint?: string } {
  const visual = resolveVisual(label);
  // 动作源把主体形状带到卡上：总结幕的「拉长的泡泡糖」同样要糖块 + 箭头
  const compound = source?.subjectShape
    ? { subjectShape: source.subjectShape, ...(source.subjectTint ? { subjectTint: source.subjectTint } : {}) }
    : {};
  // 「颜色」节点的 category 由词表给成 nature，知识属性记在 role=abstract 上，两处都要看
  const abstractSource = source ? source.role === 'abstract' || source.category === 'abstract' : false;
  if (source && (source.placeholder || !abstractSource)) {
    const tint = source.tint || visual.tint;
    return { category: source.category, shape: source.shape, ...(tint ? { tint } : {}), ...compound };
  }
  if (visual.shape !== 'label-card') {
    const tint = visual.tint || source?.tint;
    return { category: visual.category, shape: visual.shape, ...(tint ? { tint } : {}), ...compound };
  }
  const tint = source?.tint || visual.tint;
  return {
    category: source?.category || visual.category,
    shape: source?.shape || visual.shape,
    ...(tint ? { tint } : {}),
    ...compound,
  };
}

/**
 * 总结卡由编译层派生一次，模板不再从旁白里现拼：
 * r18 里收尾幕退化成"每张卡一个汉字"的根因，就是渲染期派生拿不到实体形状。
 */
function buildSummaryEntities(
  scene: ScenePlanInput,
  nodes: GraphNode[],
  stage: ScenePlanEntity[],
  clans: ClauseSpan[],
  topic: string,
): ScenePlanEntity[] {
  const declared = (scene.summaryPoints || []).slice(0, 6);
  if (declared.length) {
    return declared.map((point, index) => {
      const label = String(point?.title ?? '').trim() || `知识点${index + 1}`;
      // 卡名常是「拉长的泡泡糖」这类带修饰的合成词，取命中最长的节点标题，
      // 否则会先撞上更短的「泡泡糖」节点，把动作源的箭头丢掉
      const node = nodes
        .map((item) => ({ item, title: summaryTitle(item) }))
        .filter(({ title }) => Boolean(title) && (label.includes(title) || title.includes(label)))
        .sort((a, b) => b.title.length - a.title.length)[0]?.item;
      const source = node
        ? stage.find((entity) => entity.nodeId === node.id)
        : stage.find((entity) => entity.label && (label.includes(entity.label) || entity.label.includes(label)));
      const visual = summaryVisual(label, source);
      const detail = String(point?.detail ?? '').trim();
      return {
        nodeId: `summary-${index}`,
        label,
        ...visual,
        role: 'summary',
        ...(source?.sign ? { sign: source.sign } : {}),
        ...(detail ? { detail } : {}),
        ...(node ? { sourceId: node.id } : {}),
      };
    });
  }
  if (!nodes.length) return [];

  const used = new Set<string>();
  const points: ScenePlanEntity[] = [];
  for (const node of nodes) {
    const entity = stage.find((item) => item.nodeId === node.id);
    const title = summaryTitle(node) || String(node.label || '').trim();
    const terms = [node.label, node.subject].map((term) => String(term || '').trim()).filter(Boolean);
    const span = clans.find((clause) => !used.has(clause.text) && terms.some((term) => clause.text.includes(term)));
    if (span) used.add(span.text);
    const label = title || (span ? span.text.slice(0, 12) : '');
    if (!label) continue;
    points.push({
      nodeId: `summary-${points.length}`,
      label,
      ...summaryVisual(label, entity),
      role: 'summary',
      ...(entity?.sign ? { sign: entity.sign } : {}),
      ...(span ? { detail: span.text } : {}),
      ...(node ? { sourceId: node.id } : {}),
    });
  }

  const extras = clans
    .map((span, index) => ({ span, index }))
    .filter((item) => !used.has(item.span.text))
    .filter((item) => item.span.text.length >= 5 && !SUMMARY_FILLER.test(item.span.text));
  const safety = extras.filter((item) => SUMMARY_SAFETY.test(item.span.text));
  const selected = [...safety, ...extras.filter((item) => safety.indexOf(item) < 0)]
    .slice(0, points.length >= 4 ? 3 : 6)
    .sort((a, b) => a.index - b.index);
  const extraPoints = selected.map((item) => {
    const visual = resolveVisual(item.span.text);
    return {
      nodeId: '',
      label: item.span.text.slice(0, 12),
      category: visual.category,
      shape: visual.shape,
      ...(visual.tint ? { tint: visual.tint } : {}),
      role: 'summary',
      ...(item.span.text.length > 12 ? { detail: item.span.text } : {}),
    } satisfies ScenePlanEntity;
  });
  const combined = [...points, ...extraPoints].slice(0, 6);
  if (combined.length > 1 && topic && combined[0].label && topic.includes(combined[0].label) && combined.length >= 4) {
    combined.shift();
  }
  return combined.map((entity, index) => ({ ...entity, nodeId: `summary-${index}` }));
}

function _matchEntity(entities: ScenePlanEntity[], ref: unknown): ScenePlanEntity | undefined {
  const value = String(ref ?? '').trim();
  if (!value) return undefined;
  return (
    entities.find((entity) => entity.nodeId === value || entity.label === value)
    || entities.find((entity) => entity.label && (value.includes(entity.label) || entity.label.includes(value)))
  );
}

/**
 * 分镜若直接声明了警示（结构化字段），用它；否则走唯一一份 legacy 推导。
 * 无论哪条路径，结果都只有一份，供三处消费。
 */
function buildCautions(scene: ScenePlanInput, clans: ClauseSpan[], fps: number): ScenePlanCaution[] {
  const declared = (scene.cautions || [])
    .map((entry) => ({
      kind: entry?.kind === 'risk' ? ('risk' as const) : entry?.kind === 'safety' ? ('safety' as const) : undefined,
      text: String(entry?.text ?? '').trim(),
    }))
    .filter((entry): entry is { kind: 'safety' | 'risk'; text: string } => Boolean(entry.kind && entry.text));
  if (declared.length) {
    const found = declared
      .map((entry) => clsSpanForText(clans, entry.text))
      .filter((span): span is ClauseSpan => Boolean(span));
    if (found.length === declared.length) {
      return declared.map((entry, index) => ({
        kind: entry.kind,
        text: entry.text,
        frameSpan: [
          clampFrame(found[index].start - fps * CAUTION_LEAD_SEC, scene.durationFrames),
          clampFrame(found[index].end, scene.durationFrames),
        ],
      }));
    }
  }
  const cautions: ScenePlanCaution[] = [];
  const used = new Set<string>();
  for (const rule of CAUTION_RULES) {
    const clause = clans.find((span) => !used.has(span.text) && rule.pattern.test(span.text));
    if (!clause) continue;
    used.add(clause.text);
    cautions.push({
      kind: rule.kind,
      text: clause.text.slice(0, 20),
      frameSpan: [
        clampFrame(clause.start - fps * CAUTION_LEAD_SEC, scene.durationFrames),
        clampFrame(clause.end, scene.durationFrames),
      ],
    });
  }
  return cautions;
}

function clsSpanForText(spans: ClauseSpan[], text: string): ClauseSpan | undefined {
  return spans.find((span) => span.text.includes(text) || text.includes(span.text));
}

function focusSpansFor(beats: ScenePlanBeat[], entity: ScenePlanEntity): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const beat of beats) {
    const focus = String(beat.focus ?? '').trim();
    if (!focus) continue;
    if (focus === entity.nodeId || focus === entity.label || focus.includes(entity.label)) {
      spans.push(beat.frameSpan);
    }
  }
  return spans;
}

function buildActions(
  scene: ScenePlanInput,
  nodes: GraphNode[],
  entities: ScenePlanEntity[],
  beats: ScenePlanBeat[],
  clans: ClauseSpan[],
  degradations: string[],
): ScenePlanAction[] {
  const actions: ScenePlanAction[] = [];
  const durationFrames = scene.durationFrames;
  const defaultSpan: [number, number] = [0, clampFrame(durationFrames * 0.8, durationFrames)];

  for (const node of nodes) {
    const entity = entities.find((item) => item.nodeId === node.id);
    if (!entity) continue;
    const spans = focusSpansFor(beats, entity);
    const span = spans[0] || defaultSpan;

    const declared = primitiveForSwell(node.swell);
    if (declared) {
      actions.push({ nodeId: node.id, primitive: declared, frameSpan: span });
      continue;
    }

    // 标签本身是动作名（「拉长」「缩回」）：这是数据驱动，不是主题分支
    const byLabel = primitiveForPhrase(node.label) || primitiveForPhrase(node.subject);
    if (byLabel) {
      actions.push({ nodeId: node.id, primitive: byLabel, frameSpan: span });
      continue;
    }

    // 分镜的 beat 声明了 swell 动效，但节点没给 swell：按该拍旁白判断方向
    const swellBeat = beats.find((beat) => {
      if (beat.motion !== 'swell') return false;
      const focus = String(beat.focus ?? '').trim();
      return focus === entity.nodeId || focus === entity.label || focus.includes(entity.label);
    });
    if (swellBeat) {
      const clause = clans.find((item) => item.text.includes(node.label) || item.text.includes(node.subject))?.text || '';
      const primitive = primitiveForPhrase(clause) || 'grow';
      actions.push({ nodeId: node.id, primitive, frameSpan: swellBeat.frameSpan });
      degradations.push(`verb:derived:${primitive}:${node.label}`);
      continue;
    }

    // 最后一条：在旁白里找"提到该节点且有变化动词"的分句（旧分镜的兼容路径）
    const legacy = clans.find((clause) => {
      const mentions = node.label && clause.text.includes(node.label) || node.subject && clause.text.includes(node.subject);
      return Boolean(mentions && primitiveForPhrase(clause.text));
    });
    if (legacy) {
      const primitive = primitiveForPhrase(legacy.text) as TransformPrimitive;
      actions.push({ nodeId: node.id, primitive, frameSpan: [legacy.start, legacy.end] });
      degradations.push(`legacy-verb:${primitive}:${node.label}`);
    }
  }
  return actions;
}

/**
 * 分镜的 beat.focus 偶尔会"讲完具体成员又跳回类别词"（泡泡糖→粉/黄/蓝→泡泡糖），
 * 视觉焦点跟着跳，孩子会以为讲解又回到了类别。规则放在数据侧：
 * 类别节点（名字是 ≥2 个其他节点 subject 的中心语）若在"这一句没点名任何节点"时
 * 被设成焦点，就沿用上一拍的焦点；点了名就照分镜走。
 */
function stabilizeBeatFocus(beats: ScenePlanBeat[], nodes: GraphNode[], narration: string): ScenePlanBeat[] {
  const sentences = splitSentences(narration);
  const categoryIds = new Set(
    nodes
      // 中文复合词的中心语在后（「彩色泡泡糖」的中心语是「泡泡糖」）：
      // 以 label 结尾的兄弟节点 ≥2 个，这个词才是类别；「泡泡」是前缀修饰，不是类别。
      .filter((node) => nodes.filter((other) => other.id !== node.id
        && (other.subject.endsWith(node.label) || other.label.endsWith(node.label))).length >= 2)
      .map((node) => node.id),
  );
  if (!categoryIds.size && !beats.some((beat) => String(beat.focus ?? '').trim())) return beats;
  // 「泡泡」出现在「泡泡糖」里不算点名：先剥掉更长的同门词再判断
  const siblingTerms = [...new Set(nodes.flatMap((node) => [node.label, node.subject]).filter(Boolean))];
  const termIndex = (sentence: string, term: string): number => {
    if (!sentence.includes(term)) return -1;
    const stripped = siblingTerms.reduce(
      (text, sibling) => (sibling !== term && sibling.length > term.length ? text.split(sibling).join(' ') : text),
      sentence,
    );
    return stripped.indexOf(term);
  };
  const mentionAt = (sentence: string, node: GraphNode): number => {
    const indexes = [node.label, node.subject]
      .filter(Boolean)
      .map((term) => termIndex(sentence, term))
      .filter((index) => index >= 0);
    return indexes.length ? Math.min(...indexes) : -1;
  };
  const orderedMentions = (sentence: string): GraphNode[] =>
    nodes
      .map((node) => ({ node, at: mentionAt(sentence, node) }))
      .filter((item) => item.at >= 0)
      .sort((a, b) => a.at - b.at)
      .map((item) => item.node);

  let previous: string | undefined;
  const stabilized = beats.map((beat) => {
    const focus = String(beat.focus ?? '').trim();
    const sentence = sentences[beat.sentenceIndex] || '';
    const named = orderedMentions(sentence);
    // 屏幕上画的是 label；subject 只是检索名词。「吹泡泡」里的「泡泡」是话题词，
    // 不能让 subject 命中抢走这一步的焦点——只有当没有 label 被念到时才退到 subject
    const labelNamed = named.filter((node) => termIndex(sentence, String(node.label || '').trim()) >= 0);
    const candidates = labelNamed.length ? labelNamed : named;
    let next = beat;
    if (candidates.length) {
      const namesFocus = candidates.some((node) => node.id === focus);
      const member = candidates.find((node) => !categoryIds.has(node.id));
      // 这一句点了具体成员，焦点就该跟着成员走，而不是停在类别词上
      if (!namesFocus) {
        next = { ...beat, focus: (member || candidates[0]).id };
      } else if (categoryIds.has(focus) && member && member.id !== focus) {
        next = { ...beat, focus: member.id };
      }
    } else if (focus && categoryIds.has(focus) && previous && previous !== focus) {
      // 这一句没点任何具体成员：沿用上一拍，避免焦点跳回类别
      next = { ...beat, focus: previous };
    }
    const resolved = String(next.focus ?? '').trim();
    if (resolved) previous = resolved;
    return next;
  });

  // 一句话点名多个主体时，把这一拍按顺序切成子拍轮播焦点；
  // 否则一帧只圈得住第一个，后面讲到的成员永远是静态标签（r18 QA 实测）。
  // 只轮播"标签真被念到"的成员，并按分镜的节点顺序（讲解顺序）排列：
  // 「吹泡泡」里的「泡泡」是话题词，不是这一步要讲的主体。
  const out: ScenePlanBeat[] = [];
  for (const beat of stabilized) {
    const sentence = sentences[beat.sentenceIndex] || '';
    const members = orderedMentions(sentence)
      .filter((node) => !categoryIds.has(node.id))
      .filter((node) => termIndex(sentence, String(node.label || '').trim()) >= 0)
      .sort((a, b) => nodes.indexOf(a) - nodes.indexOf(b));
    const [start, end] = beat.frameSpan;
    if (members.length < 2 || end - start < members.length * 12) {
      out.push(beat);
      continue;
    }
    const slice = Math.floor((end - start) / members.length);
    members.forEach((node, index) => {
      const from = start + slice * index;
      out.push({
        ...beat,
        focus: node.id,
        frameSpan: [from, index === members.length - 1 ? end : from + slice],
        motion: index === 0 ? beat.motion : 'focus-ring',
      });
    });
  }
  return out;
}

/** 集合/流程类舞台可以把主体作为一个成员/起点补进去；compare 是成对对照、
 * process 是单主体形变，额外成员会破坏这两种构图，主体由变形/对照画面承担。 */
const SUBJECT_CARRIER_MODES = new Set<ScenePlanMode>(['show', 'flow', 'group']);

/**
 * 主题主体到场：旁白点名了主题名词，分镜图谱里却没有它的实体时，在集合/流程舞台
 * 补一个主体实体（task 48 scene 3 因主体缺席被判 blocker）。名词来自主题文本在
 * visual-lexicon 里的最长命中，查不到就不补——不为单个课程写规则。
 */
function planSubjectCarrier(args: {
  entities: ScenePlanEntity[];
  beats: ScenePlanBeat[];
  sentences: string[];
  mode: ScenePlanMode;
  topicTerm?: string;
  topicVisual: { category: string; shape: string; tint?: string };
}): { entity: ScenePlanEntity; beats: ScenePlanBeat[] } | null {
  const term = String(args.topicTerm || '').trim();
  if (!term || !SUBJECT_CARRIER_MODES.has(args.mode)) return null;
  if (!args.sentences.join('').includes(term)) return null;
  const covered = args.entities.some((entity) => String(entity.label || '').includes(term));
  if (covered) return null;

  const entity: ScenePlanEntity = {
    nodeId: 'subject-carrier',
    label: term,
    category: args.topicVisual.category,
    shape: args.topicVisual.shape,
    ...(args.topicVisual.tint ? { tint: args.topicVisual.tint } : {}),
    role: 'object',
    enter: 0,
  };
  const entityById = new Map(args.entities.map((item) => [item.nodeId, item]));
  // 「泡泡糖」里含「糖」：判断某个词是否真被念到时，先剥掉更长的同场词，
  // 否则「泡泡糖为什么甜甜的」会被当成点了「糖」（task 48 scene 3 实测）。
  const longTerms = [term, ...args.entities.map((item) => String(item.label || ''))];
  const names = (sentence: string, word: string): boolean => {
    if (!word || !sentence.includes(word)) return false;
    const stripped = longTerms.reduce(
      (text, sibling) => (sibling !== word && sibling.length > word.length ? text.split(sibling).join(' ') : text),
      sentence,
    );
    return stripped.includes(word);
  };
  const beats = args.beats.map((beat) => {
    const sentence = args.sentences[beat.sentenceIndex] || '';
    if (!names(sentence, term)) return beat;
    const reveal = beat.reveal.includes(entity.nodeId) ? beat.reveal : [...beat.reveal, entity.nodeId];
    const focusEntity = entityById.get(String(beat.focus ?? ''));
    // 这一句同时点了别的实体（如「加了糖和果汁」）时焦点留在它们身上，
    // 只讲到主题本身时才把焦点交给主体。
    const focusNamed = Boolean(focusEntity && names(sentence, String(focusEntity.label || '')));
    return { ...beat, reveal, ...(focusNamed ? {} : { focus: entity.nodeId }) };
  });
  return { entity, beats };
}

function buildBeats(
  scene: ScenePlanInput,
  graph: SceneGraph | null,
  fps: number,
  ageGroup: string | undefined,
): ScenePlanBeat[] {
  const durationFrames = scene.durationFrames;
  const figureLabels = (scene.figure?.labels || [])
    .map((label) => String(label?.text ?? '').trim())
    .filter(Boolean);
  const beats = sanitizeBeats(
    scene.beats,
    { narration: scene.narration, graph, figureLabels },
    ageGroup,
  );
  if (!beats.length) return [];
  const profile = ageMotionProfile(ageGroup);
  const windows = enforceAgeProfile(beatWindows(beats, scene.narration, durationFrames / fps), profile);
  return windows.map((window) => ({
    sentenceIndex: window.beat.sentenceIndex,
    ...(window.beat.span ? { span: window.beat.span } : {}),
    frameSpan: [
      clampFrame(window.startSec * fps, durationFrames),
      Math.max(
        clampFrame(window.startSec * fps, durationFrames) + 1,
        clampFrame(window.endSec * fps, durationFrames),
      ),
    ] as [number, number],
    ...(window.beat.focus ? { focus: window.beat.focus } : {}),
    reveal: Array.isArray(window.beat.reveal) ? window.beat.reveal.slice(0, 6) : [],
    motion: window.beat.motion,
  }));
}

function layoutFor(
  graph: SceneGraph | null,
  hasFigure: boolean,
  actions: ScenePlanAction[],
): { layout: string; mode: ScenePlanMode } {
  if (hasFigure) return { layout: 'show:figure', mode: 'show' };
  if (!graph) return { layout: 'show:hero', mode: 'show' };
  const hasAction = actions.length > 0;
  switch (graph.relation) {
    case 'growth':
      return { layout: 'process:axis', mode: 'process' };
    case 'cycle':
      return { layout: 'cycle:ring', mode: 'cycle' };
    case 'compare':
      return { layout: 'compare:pair', mode: 'compare' };
    case 'split':
      return { layout: 'flow:radial', mode: 'flow' };
    case 'chain':
      return hasAction
        ? { layout: 'process:chain', mode: 'process' }
        : { layout: 'flow:chain', mode: 'flow' };
    case 'group':
    default:
      return { layout: 'group:grid', mode: 'group' };
  }
}

/** 纯函数：同一 scene + 同一 ctx 永远得到同一份 plan。 */
export function compileScenePlan(scene: ScenePlanInput, ctx: ScenePlanContext = {}): ScenePlan {
  const fps = Number(ctx.fps) > 0 ? Number(ctx.fps) : 30;
  const durationFrames = Math.max(1, Math.round(Number(scene.durationFrames) || 1));
  const input: ScenePlanInput = { ...scene, durationFrames };
  const degradations: string[] = [];

  const graph = input.sceneGraph ? normalizeSceneGraph(input.sceneGraph) : null;
  const hasFigure = Boolean(input.figure && (input.figure.shapes?.length || input.figure.labels?.length));
  if (input.sceneGraph && !graph) degradations.push('graph:invalid');
  if (!input.sceneGraph && !hasFigure) degradations.push('graph:missing');

  const nodes = graph?.nodes || [];
  const siblingLabels = new Set(nodes.map((node) => String(node.label || '').trim()).filter(Boolean));
  const topicVisual = resolveVisual(String(input.topic || input.title || ''));
  const entities = nodes.map((node) => {
    const entity = entityForNode(node, input.narration, siblingLabels);
    const detail = copulaDetail(entity.label, input.narration);
    const base = detail ? { ...entity, detail } : entity;
    // 「拉长」「缩回」这类只表动作的节点借主题的颜色，但保留动作形状：
    // 换成主题的静态形状后，"弹性"就没有任何对应的画面了（QA 实测）。
    if (base.placeholder && !topicVisual.placeholder) {
      const tint = base.tint || topicVisual.tint;
      return tint === base.tint ? base : { ...base, tint };
    }
    return base;
  });
  const beats = stabilizeBeatFocus(buildBeats(input, graph, fps, ctx.ageGroup), nodes, input.narration);
  const clans = clauseFrameSpans(input.narration, durationFrames);
  const actions = buildActions(input, nodes, entities, beats, clans, degradations);
  const cautions = buildCautions(input, clans, fps);
  const { layout, mode } = layoutFor(graph, hasFigure, actions);

  // 入场帧：按节点顺序错开（8/12/16…），但不得晚于旁白第一次念到它的句子。
  // 字幕按句显示：句子里点了名、画面上还没有，就会被判定图文不符（r18 实测）。
  // 「泡泡」出现在「泡泡糖」里不算点名——先剥掉更长的同门标签再判断。
  const sentences = splitSentences(input.narration);
  const carrier = planSubjectCarrier({
    entities,
    beats,
    sentences,
    mode,
    topicTerm: topicVisual.matched,
    topicVisual,
  });
  const planEntities = carrier ? [carrier.entity, ...entities] : entities;
  const planBeats = carrier ? carrier.beats : beats;
  // 派生实体属于兜底：图谱漏了旁白点名的主题主体，记进 degradations 供指标回归
  if (carrier) degradations.push('subject:carrier-added');
  const enteredEntities = planEntities.map((entity, index) => {
    const node = nodes.find((item) => item.id === entity.nodeId);
    const terms = [node?.label, node?.subject, entity.label]
      .map((term) => String(term || '').trim())
      .filter(Boolean);
    const mentionedAt = terms.reduce<number | undefined>((found, term) => {
      if (found !== undefined) return found;
      const sentenceIndex = sentences.findIndex((sentence) => {
        const stripped = [...siblingLabels].reduce(
          (text, sibling) => (sibling !== term && sibling.includes(term) ? text.split(sibling).join(' ') : text),
          sentence,
        );
        return stripped.includes(term);
      });
      if (sentenceIndex < 0) return undefined;
      const beat = planBeats.find((item) => item.sentenceIndex === sentenceIndex);
      return beat ? beat.frameSpan[0] : durationFrames;
    }, undefined);
    const beatFrames = planBeats
      .filter((beat) => beat.reveal.includes(entity.nodeId)
        || (beat.focus && (beat.focus === entity.nodeId || beat.focus === entity.label)))
      .map((beat) => beat.frameSpan[0]);
    const own = beatFrames.length ? Math.min(...beatFrames) : durationFrames;
    // 比台词早一拍入场：抽帧锚点常落在句子边界，卡在句首会出现"字幕已念到、图才刚冒头"
    const mentionEnter = mentionedAt === undefined ? durationFrames : Math.max(0, mentionedAt - Math.round(fps * 0.8));
    return { ...entity, enter: Math.min(own, mentionEnter, 8 + index * 4) };
  });

  const summaryEntities = buildSummaryEntities(input, nodes, entities, clans, String(input.topic || input.title || ''));

  return {
    mode,
    layout,
    entities: [...enteredEntities, ...summaryEntities],
    beats: planBeats,
    actions,
    cautions,
    degradations,
  };
}

/**
 * 整课编译：在单幕编译之上加一条跨幕规则——不许连续两幕使用同一种布局。
 *
 * 这条规则以前靠视觉模型"看"出来，但 QA 是逐幕评审再取平均，结构上看不见
 * "六幕一个样"。放到确定性层后，它可测、可复现，也不消耗 QA 预算。
 */
export function compileLessonPlans(inputs: ScenePlanInput[], ctx: ScenePlanContext = {}): ScenePlan[] {
  const plans = inputs.map((input) => compileScenePlan(input, ctx));
  for (let index = 1; index < plans.length; index += 1) {
    const previous = plans[index - 1];
    const current = plans[index];
    if (current.mode === 'group' && previous.layout === current.layout) {
      plans[index] = {
        ...current,
        layout: 'group:spotlight',
        degradations: [...current.degradations, 'layout:group-repeat'],
      };
    }
  }
  return plans;
}

export type ScenePlanMetrics = {
  scenes: number;
  modeCounts: Record<string, number>;
  layouts: string[];
  layoutCount: number;
  actionScenes: number;
  declaredActionScenes: number;
  legacyActionScenes: number;
  cautionScenes: number;
  motionCounts: Record<string, number>;
  degradations: string[];
};

/** §9.7.8 的确定性指标：不依赖视觉模型，供单测与回归对比。 */
export function summarizeScenePlans(plans: ScenePlan[]): ScenePlanMetrics {
  const modeCounts: Record<string, number> = {};
  const motionCounts: Record<string, number> = {};
  let actionScenes = 0;
  let declaredActionScenes = 0;
  let legacyActionScenes = 0;
  let cautionScenes = 0;
  for (const plan of plans) {
    modeCounts[plan.mode] = (modeCounts[plan.mode] || 0) + 1;
    for (const beat of plan.beats) {
      motionCounts[beat.motion] = (motionCounts[beat.motion] || 0) + 1;
    }
    if (plan.actions.length) actionScenes += 1;
    if (plan.actions.length && !plan.degradations.some((item) => item.startsWith('legacy-verb:'))) {
      declaredActionScenes += 1;
    }
    if (plan.degradations.some((item) => item.startsWith('legacy-verb:'))) legacyActionScenes += 1;
    if (plan.cautions.length) cautionScenes += 1;
  }
  const layouts = plans.map((plan) => plan.layout);
  return {
    scenes: plans.length,
    modeCounts,
    layouts,
    layoutCount: new Set(layouts).size,
    actionScenes,
    declaredActionScenes,
    legacyActionScenes,
    cautionScenes,
    motionCounts,
    degradations: plans.flatMap((plan) => plan.degradations),
  };
}

/**
 * 预置进任务目录的 `contract.ts` 里的 plan 类型声明。
 *
 * 用常量拼联合类型串，避免"契约里的 motion 又退回 string"——r18 的病根之一。
 */
export const SCENE_PLAN_CONTRACT_TYPES = `export type MotionPreset = ${MOTION_PRESETS.map((item) => JSON.stringify(item)).join(' | ')};
export type TransformPrimitive = ${TRANSFORM_PRIMITIVES.map((item) => JSON.stringify(item)).join(' | ')};
export type ScenePlanEntity = {
  nodeId: string;
  label: string;
  category: string;
  shape: string;
  tint?: string;
  role: string;
  sign?: string;
  detail?: string;
  sourceId?: string;
  enter?: number;
  scale?: number;
  placeholder?: boolean;
  trend?: 'expand' | 'contract';
  subjectShape?: string;
  subjectTint?: string;
};
export type ScenePlanBeat = {
  sentenceIndex: number;
  span?: number;
  frameSpan: [number, number];
  focus?: string;
  reveal: string[];
  motion: MotionPreset;
};
export type ScenePlanAction = {
  nodeId: string;
  primitive: TransformPrimitive;
  from?: number;
  to?: number;
  frameSpan: [number, number];
};
export type ScenePlanCaution = {
  kind: "safety" | "risk";
  text: string;
  frameSpan: [number, number];
};
export type ScenePlan = {
  mode: ${SCENE_PLAN_MODES.map((item) => JSON.stringify(item)).join(' | ')};
  layout: string;
  entities: ScenePlanEntity[];
  beats: ScenePlanBeat[];
  actions: ScenePlanAction[];
  cautions: ScenePlanCaution[];
  degradations: string[];
};`;
