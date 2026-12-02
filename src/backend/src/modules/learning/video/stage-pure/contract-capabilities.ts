/* eslint-disable */
// 自动生成，请勿手改。来源：src/video-remotion/src/stage/contract-capabilities.ts
// 重生成：cd src/backend && npm run sync:three-stage
/**
 * 渲染组件的能力元数据：这一幕声明了哪些语义，这个组件能不能兑现。
 *
 * 原则：契约里写了、渲染器没读、画面照旧，是不允许的。所以每个组件在这里
 * 登记"我消费什么"；仲裁时把"本幕声明的语义 − 候选组件能消费的语义"算一遍，
 * 结果不为空就让位。没有登记能力的组件拿不到 contract 对象，也不会被选中去
 * 渲染声明了语义的幕。
 *
 * 纯 TS，无 React 依赖；与 scene-labels 一起由 sync:three-stage 拷贝给后端，
 * 保证"后端校验的能力"与"渲染端实际能力"是同一份数据。
 */

import { labelsOf } from './scene-labels';

export type ContractPlace = 'on' | 'in';
export type ContractStateKind = 'split' | 'open' | 'empty' | 'full';
export type TimeOfDay = 'day' | 'dusk' | 'night';

/** 一幕显式声明的语义集合。空对象表示老分镜，不参与能力仲裁。 */
export type DeclaredSemantics = {
  setting?: TimeOfDay;
  state?: ContractStateKind[];
  place?: ContractPlace[];
  count?: boolean;
  parts?: boolean;
  track?: boolean;
  /** 群像：同一形象的多个演员（actors[].count > 1） */
  ensemble?: boolean;
};

export type RendererCapability = {
  consumes: {
    count?: boolean;
    state?: readonly ContractStateKind[];
    place?: readonly ContractPlace[];
    parts?: boolean;
    track?: boolean;
    /** 能不能画同一形象的多个身体（群像）；图标条不算 */
    ensemble?: boolean;
    /** apply = 做时段变换；agnostic = 背景抽象，时段没有意义（也不是"没实现"） */
    setting?: 'apply' | 'agnostic';
  };
  /** fixed = 画固定内容；params = 主体由参数决定 */
  subjectSource: 'fixed' | 'params';
  renderedLabels?: readonly string[];
  /** 颜色本身就是知识内容（混色、彩虹）：时段不能压暗它 */
  colorSemantic?: boolean;
};

const ACTION_MODES = [
  'show',
  'compare',
  'count',
  'classify',
  'steps',
  'cause-effect',
  'change',
  'quiz',
  'recap',
  'track',
] as const;

const actionCapability = (mode: (typeof ACTION_MODES)[number]): RendererCapability => ({
  // 所有 action.* 都画在 2.5D 主题背景上，时段由它负责
  consumes: {
    setting: 'apply',
    count: mode === 'count',
    track: mode === 'track',
  },
  subjectSource: 'params',
});

const REGISTRY: Record<string, RendererCapability> = {
  // 推导舞台（让位后的落点）：道具、角色、画板都在这里画
  'dynamic.story-scene': {
    consumes: { count: true, state: ['split', 'open', 'empty', 'full'], place: ['on', 'in'], parts: true, track: true, ensemble: true, setting: 'apply' },
    subjectSource: 'params',
  },
  'language.story-scene': {
    consumes: {},
    subjectSource: 'params',
  },
  'language.character-stroke': { consumes: {}, subjectSource: 'params' },
  'language.word-reveal': { consumes: {}, subjectSource: 'params' },
  'language.whiteboard-story': { consumes: {}, subjectSource: 'params' },
  'math.whiteboard-explain': { consumes: {}, subjectSource: 'params' },
  'science.whiteboard-process': { consumes: {}, subjectSource: 'params' },
  'art.whiteboard-demo': { consumes: {}, subjectSource: 'params' },
  'math.counting-objects': { consumes: { count: true }, subjectSource: 'params' },
  'math.shape-builder': { consumes: {}, subjectSource: 'params' },
  'math.number-line': { consumes: {}, subjectSource: 'params' },
  'math.abacus': { consumes: {}, subjectSource: 'params' },

  'science.water-cycle': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.water-cycle') },
  'science.day-night-cycle': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.day-night-cycle') },
  'science.plant-growth': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.plant-growth') },
  'science.seasons-cycle': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.seasons-cycle') },
  'science.rainbow': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.rainbow'), colorSemantic: true },
  'science.light-refraction': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.light-refraction'), colorSemantic: true },
  'science.concept-card': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('science.concept-card') },
  'art.color-mixing': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('art.color-mixing'), colorSemantic: true },
  'art.drawing-steps': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('art.drawing-steps') },
  'art.explanation-card': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('art.explanation-card') },
  'social.emotion-faces': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('social.emotion-faces') },
  'social.daily-routine': { consumes: { setting: 'agnostic' }, subjectSource: 'fixed', renderedLabels: labelsOf('social.daily-routine') },
};

for (const mode of ACTION_MODES) {
  REGISTRY[`action.${mode}`] = actionCapability(mode);
}

export function capabilityOf(templateId: string | undefined): RendererCapability | undefined {
  return templateId ? REGISTRY[templateId] : undefined;
}

export function knownCapabilityIds(): readonly string[] {
  return Object.keys(REGISTRY);
}

/**
 * 本幕声明的语义里，这个组件兑现不了的部分。
 *
 * 只比较"本幕真的声明了"的维度：没声明 count 的幕不会因为组件不支持 count 被拒。
 * setting=agnostic 视为兑现（抽象背景不适用时段，不等于忽略）。
 */
export function missingCapabilities(
  capability: RendererCapability | undefined,
  semantics: DeclaredSemantics | undefined,
): string[] {
  if (!semantics) return [];
  const missing: string[] = [];
  if (semantics.setting && semantics.setting !== 'day') {
    const setting = capability?.consumes.setting;
    if (setting !== 'apply' && setting !== 'agnostic') missing.push(`setting:${semantics.setting}`);
  }
  if (semantics.count && !capability?.consumes.count) missing.push('count');
  if (semantics.parts && !capability?.consumes.parts) missing.push('parts');
  if (semantics.track && !capability?.consumes.track) missing.push('track');
  if (semantics.ensemble && !capability?.consumes.ensemble) missing.push('ensemble');
  for (const state of semantics.state || []) {
    if (!(capability?.consumes.state || []).includes(state)) missing.push(`state:${state}`);
  }
  for (const place of semantics.place || []) {
    if (!(capability?.consumes.place || []).includes(place)) missing.push(`place:${place}`);
  }
  return missing;
}

/** 场景契约在渲染端的最小结构（topic-video 侧另有一份可序列化类型） */
export type ContractView = {
  setting?: { timeOfDay?: TimeOfDay };
  props?: Array<{
    place?: string;
    count?: number;
    parts?: number;
    state?: { kind?: string };
  }>;
  track?: unknown;
  /** 演员表：群像声明（actors[].count > 1）从这里推导 ensemble */
  performance?: {
    actors?: Array<{ id?: string; count?: number }>;
    actions?: Array<{ actors?: Array<{ id?: string; count?: number }> }>;
  };
  interaction?: { actors?: Array<{ id?: string; count?: number }> };
};

function actorHasEnsemble(actors: Array<{ count?: number }> | undefined): boolean {
  return (actors || []).some((actor) => {
    const count = Number(actor?.count);
    return Number.isInteger(count) && count > 1;
  });
}

/** 从渲染输入推导"本幕声明了哪些语义"（与后端 declaredSemanticsOf 同口径） */
export function semanticsOfContractView(contract: ContractView | undefined): DeclaredSemantics {
  if (!contract) return {};
  const state = new Set<ContractStateKind>();
  const place = new Set<ContractPlace>();
  let count = false;
  let parts = false;
  for (const prop of contract.props || []) {
    if (typeof prop.count === 'number' && prop.count > 1) count = true;
    if (typeof prop.parts === 'number') parts = true;
    const kind = prop.state?.kind;
    if (kind === 'split' || kind === 'open' || kind === 'empty' || kind === 'full') state.add(kind);
    if (prop.place === 'on' || prop.place === 'in') place.add(prop.place);
  }
  const ensemble =
    actorHasEnsemble(contract.performance?.actors) ||
    (contract.performance?.actions || []).some((action) => actorHasEnsemble(action?.actors)) ||
    actorHasEnsemble(contract.interaction?.actors);
  const tod = contract.setting?.timeOfDay;
  return {
    ...(tod && tod !== 'day' ? { setting: tod } : {}),
    ...(state.size ? { state: [...state] } : {}),
    ...(place.size ? { place: [...place] } : {}),
    ...(count ? { count } : {}),
    ...(parts ? { parts } : {}),
    ...(contract.track ? { track: true } : {}),
    ...(ensemble ? { ensemble } : {}),
  };
}

/** 语义集合是否为空（空 = 老分镜，不触发能力仲裁） */
export function hasSemantics(semantics: DeclaredSemantics | undefined): boolean {
  if (!semantics) return false;
  return Boolean(
    (semantics.setting && semantics.setting !== 'day') ||
      semantics.count ||
      semantics.parts ||
      semantics.track ||
      semantics.ensemble ||
      (semantics.state || []).length ||
      (semantics.place || []).length,
  );
}