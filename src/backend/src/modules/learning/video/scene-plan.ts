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
  type MotionPreset,
} from './choreography';
import { normalizeSceneGraph, type GraphNode, type SceneGraph } from './scene-graph';
import {
  TRANSFORM_PRIMITIVES,
  primitiveForPhrase,
  primitiveForSwell,
  type TransformPrimitive,
} from './transform-primitives';
import { resolveVisual } from './visual-lexicon';

export const SCENE_PLAN_MODES = ['show', 'process', 'cycle', 'compare', 'flow', 'group'] as const;
export type ScenePlanMode = (typeof SCENE_PLAN_MODES)[number];

export type ScenePlanEntity = {
  nodeId: string;
  label: string;
  category: string;
  shape: string;
  tint?: string;
  role: string;
  sign?: string;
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

function entityForNode(node: GraphNode): ScenePlanEntity {
  const visual = resolveVisual(`${node.subject || ''} ${node.label || ''}`.trim());
  return {
    nodeId: node.id,
    label: node.label || node.subject,
    category: visual.category,
    shape: visual.shape,
    ...(visual.tint ? { tint: visual.tint } : {}),
    role: node.role,
    ...(node.sign ? { sign: node.sign } : {}),
  };
}

function matchEntity(entities: ScenePlanEntity[], ref: unknown): ScenePlanEntity | undefined {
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
  const entities = nodes.map(entityForNode);
  const beats = buildBeats(input, graph, fps, ctx.ageGroup);
  const clans = clauseFrameSpans(input.narration, durationFrames);
  const actions = buildActions(input, nodes, entities, beats, clans, degradations);
  const cautions = buildCautions(input, clans, fps);
  const { layout, mode } = layoutFor(graph, hasFigure, actions);

  const summaryEntities: ScenePlanEntity[] = (input.summaryPoints || []).map((point, index) => {
    const label = String(point?.title ?? '').trim();
    const visual = resolveVisual(label);
    return {
      nodeId: `summary-${index}`,
      label: label || `知识点${index + 1}`,
      category: visual.category,
      shape: visual.shape,
      ...(visual.tint ? { tint: visual.tint } : {}),
      role: 'summary',
    };
  });

  return {
    mode,
    layout,
    entities: [...entities, ...summaryEntities],
    beats,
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