import type { ActivityType } from '../ai/agent/tools/generate-activity';
import { suggestTemplateByDomain } from '../../animations/animation-templates';
import { isValidGlyphText, TRACE_PATH_LIMITS } from '../../common/activity/trace-path';
import { resolveTopicLabel } from './topic-label';

export type ActivityData = Record<string, any> & {
  type?: ActivityType;
  title?: string;
};

export type LessonSceneStepType =
  'watch' | 'write' | 'draw' | 'roleplay' | 'experiment' | 'practice';
export type LessonSceneMode =
  'playback' | 'guided_trace' | 'free_draw' | 'dialogue' | 'simulation' | 'activity_shell';
export type SceneTimelineActionType =
  'enter' | 'move' | 'highlight' | 'state_change' | 'particle' | 'caption' | 'pause';

export interface SceneBackground {
  /** 具体环境名称，不能归一化为 day/night 后丢失。 */
  name?: string;
  type: 'day' | 'night' | 'indoor' | 'seasonal' | 'abstract';
  themeColor?: string;
  accentColor?: string;
  season?: 'spring' | 'summer' | 'autumn' | 'winter';
}

export interface SceneCharacter {
  id: string;
  label: string;
  pose?: string;
  mood?: string;
  color?: string;
}

export interface SceneItem {
  id: string;
  label: string;
  kind?: string;
  state?: string;
  color?: string;
}

export interface SceneAudioMedia {
  url: string;
  durationSec?: number;
  title?: string;
  licenseRef?: string;
}

export interface SceneImageMedia {
  url: string;
  alt?: string;
  licenseRef?: string;
}

export interface SceneMedia {
  audio?: SceneAudioMedia;
  image?: SceneImageMedia;
}

export interface SceneStep {
  index: number;
  label: string;
  caption?: string;
  asset?: SceneImageMedia;
}

export interface SceneVisual {
  overlays?: Array<{ name: string }>;
  background?: SceneBackground;
  characters?: SceneCharacter[];
  items?: SceneItem[];
  steps?: SceneStep[];
  effects?: string[];
  caption?: string;
  media?: SceneMedia;
  templateId?: string;
  templateParams?: Record<string, any>;
  /**
   * v2 场景契约声明（方案 §3.1 #5）：watchScene 是课程包到动态分镜的中转站，
   * 这些字段必须原样透传；归一化和校验在 `video/scene-contract.ts` 做一次。
   */
  setting?: { timeOfDay?: string };
  props?: unknown[];
  track?: Record<string, unknown>;
  templateReason?: string;
  /** 幕级视觉风格声明（P2-A）：原样透传到场景契约，归一化在 scene-contract 做一次 */
  styleId?: string;
}

export interface SceneTimelineAction {
  type: SceneTimelineActionType;
  target?: string;
  value?: string;
  durationSec?: number;
  atSec?: number;
}

export interface TraceGlyphTarget {
  id: string;
  label: string;
  kind: 'glyph';
  text: string;
  fontSize?: number;
}

export interface TracePolylineTarget {
  id: string;
  label: string;
  kind: 'polyline';
  points: Array<{ x: number; y: number }>;
}

export type TracePathSpec = TraceGlyphTarget | TracePolylineTarget;

export interface TracePathInteraction {
  type: 'trace_path';
  prompt?: string;
  targets: TracePathSpec[];
  minCoverage?: number;
}

export interface LaunchActivityInteraction {
  type: 'launch_activity';
  prompt?: string;
  activityType: ActivityType;
  activityData: ActivityData;
}

export interface FreeDrawInteraction {
  type: 'free_draw';
  prompt?: string;
  suggestedColors?: string[];
  minStrokes?: number;
}

export interface DialogueTurnInteraction {
  type: 'dialogue_turn';
  prompt?: string;
  speaker?: string;
  text?: string;
  childLine?: string;
  keywords?: string[];
  options?: string[];
}

export interface ExperimentObserve {
  question: string;
  options: string[];
  correctIndex: number;
}

export interface ExperimentStepInteraction {
  type: 'experiment_step';
  prompt?: string;
  instruction?: string;
  action?: string;
  targets?: string[];
  reveal?: string;
  observe?: ExperimentObserve;
}

export type SceneInteraction =
  | TracePathInteraction
  | LaunchActivityInteraction
  | FreeDrawInteraction
  | DialogueTurnInteraction
  | ExperimentStepInteraction;

export interface LessonScene {
  id: string;
  title: string;
  narration: string;
  onScreenText?: string;
  durationSec: number;
  sceneRole?: string;
  visual?: SceneVisual;
  timeline?: SceneTimelineAction[];
  interaction?: SceneInteraction;
  fallbackActivity?: {
    activityType: ActivityType;
    activityData: ActivityData;
  };
}

export interface LessonSceneCompletionPolicy {
  type: 'all_scenes' | 'any_interaction';
  passingScore?: number;
  minCoverage?: number;
}

export interface LessonSceneDocument {
  version: 1;
  stepType: LessonSceneStepType;
  mode: LessonSceneMode;
  scenes: LessonScene[];
  completionPolicy?: LessonSceneCompletionPolicy;
}

type AnyRecord = Record<string, any>;

export const ART_EXPLANATION_TEMPLATE_ID = 'art.explanation-card';

const ALLOWED_STEP_TYPES = new Set<LessonSceneStepType>([
  'watch',
  'write',
  'draw',
  'roleplay',
  'experiment',
  'practice',
]);
const ALLOWED_MODES = new Set<LessonSceneMode>([
  'playback',
  'guided_trace',
  'free_draw',
  'dialogue',
  'simulation',
  'activity_shell',
]);
const ALLOWED_TIMELINE_TYPES = new Set<SceneTimelineActionType>([
  'enter',
  'move',
  'highlight',
  'state_change',
  'particle',
  'caption',
  'pause',
]);

function toText(value: any, fallback = ''): string {
  if (value == null) return fallback;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || fallback;
}

function toSafeInt(value: any, fallback: number, min = 0, max = 3600): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function toStringArray(value: any, max = 6): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => toText(item))
    .filter(Boolean)
    .slice(0, max);
}

const DEFAULT_DRAW_COLORS = [
  '#FF6B6B',
  '#FFA94D',
  '#FFD43B',
  '#69DB7C',
  '#4DABF7',
  '#9775FA',
  '#F783AC',
  '#8D6E63',
];

function sanitizeHexColors(value: any): string[] {
  const colors = toStringArray(value, 10).filter((color) =>
    /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color),
  );
  return colors.length > 0 ? colors : [...DEFAULT_DRAW_COLORS];
}

function sanitizeObserve(raw: any): ExperimentObserve | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const question = toText(raw.question);
  const options = toStringArray(raw.options, 4);
  if (!question || options.length < 2) return undefined;
  const correctIndex = toSafeInt(raw.correctIndex, 0, 0, options.length - 1);
  return { question, options, correctIndex };
}

function sanitizeBackground(raw: any): SceneBackground | undefined {
  if (typeof raw === 'string' && toText(raw)) return { type: 'abstract', name: toText(raw) };
  if (!raw || typeof raw !== 'object') return undefined;
  const name = toText(raw.name || raw.label) || undefined;
  const type = toText(raw.type, 'abstract') as SceneBackground['type'];
  // 名字才是「在哪儿」的事实：时段/场地归类不认识，也不能把名字一起丢掉。
  if (!['day', 'night', 'indoor', 'seasonal', 'abstract'].includes(type)) {
    return name ? { type: 'abstract', name } : undefined;
  }
  const season = toText(raw.season) as SceneBackground['season'];
  return {
    type,
    name,
    themeColor: toText(raw.themeColor) || undefined,
    accentColor: toText(raw.accentColor) || undefined,
    season: ['spring', 'summer', 'autumn', 'winter'].includes(season) ? season : undefined,
  };
}

function sanitizeCharacters(value: any): SceneCharacter[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const characters = value
    .map((entry: any, index: number) => ({
      id: toText(entry?.id, `character-${index + 1}`),
      label: toText(typeof entry === 'string' ? entry : entry?.label || entry?.name),
      pose: toText(entry?.pose) || undefined,
      mood: toText(entry?.mood) || undefined,
      color: toText(entry?.color) || undefined,
    }))
    .filter((entry) => entry.label);
  return characters.length > 0 ? characters.slice(0, 8) : undefined;
}

function sanitizeItems(value: any): SceneItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .map((entry: any, index: number) => ({
      id: toText(entry?.id, `item-${index + 1}`),
      label: toText(typeof entry === 'string' ? entry : entry?.label || entry?.name),
      kind: toText(entry?.kind) || undefined,
      state: toText(entry?.state) || undefined,
      color: toText(entry?.color) || undefined,
    }))
    .filter((entry) => entry.label);
  return items.length > 0 ? items.slice(0, 12) : undefined;
}

function sanitizeSteps(value: any): SceneStep[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const steps = value
    .map((entry: any, index: number): SceneStep | null => {
      const label = toText(entry?.label);
      if (!label) return null;
      const assetUrl = toText(entry?.asset?.url);
      return {
        index: toSafeInt(entry?.index, index + 1, 1, 99),
        label,
        caption: toText(entry?.caption) || undefined,
        ...(assetUrl
          ? {
              asset: {
                url: assetUrl,
                alt: toText(entry?.asset?.alt) || undefined,
                licenseRef: toText(entry?.asset?.licenseRef) || undefined,
              },
            }
          : {}),
      };
    })
    .filter((entry): entry is SceneStep => entry !== null);
  return steps.length > 0 ? steps.slice(0, 8) : undefined;
}

function sanitizeSceneMedia(raw: any): SceneMedia | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const media: SceneMedia = {};
  if (raw.audio && typeof raw.audio === 'object' && toText(raw.audio.url)) {
    media.audio = {
      url: toText(raw.audio.url),
      durationSec:
        raw.audio.durationSec != null
          ? toSafeInt(raw.audio.durationSec, 0, 0, 600)
          : undefined,
      title: toText(raw.audio.title) || undefined,
      licenseRef: toText(raw.audio.licenseRef) || undefined,
    };
  }
  if (raw.image && typeof raw.image === 'object' && toText(raw.image.url)) {
    media.image = {
      url: toText(raw.image.url),
      alt: toText(raw.image.alt) || undefined,
      licenseRef: toText(raw.image.licenseRef) || undefined,
    };
  }
  return media.audio || media.image ? media : undefined;
}

function sanitizeVisual(raw: any): SceneVisual | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const authoredTemplate = extractExplicitTemplateHint(raw);
  const visual: SceneVisual = {
    background: sanitizeBackground(raw.background),
    overlays: Array.isArray(raw.overlays) ? raw.overlays.map((entry: any) => ({
      name: toText(typeof entry === 'string' ? entry : entry?.name || entry?.label),
    })).filter((entry: { name: string }) => entry.name) : undefined,
    characters: sanitizeCharacters(raw.characters),
    items: sanitizeItems(raw.items),
    steps: sanitizeSteps(raw.steps),
    effects: toStringArray(raw.effects),
    caption: toText(raw.caption) || undefined,
    media: sanitizeSceneMedia(raw.media),
    templateId: toText(raw.templateId) || authoredTemplate?.templateId,
    templateParams:
      raw.templateParams && typeof raw.templateParams === 'object'
        ? raw.templateParams
        : authoredTemplate?.templateParams,
    setting:
      raw.setting && typeof raw.setting === 'object' && !Array.isArray(raw.setting)
        ? (raw.setting as SceneVisual['setting'])
        : undefined,
    props: Array.isArray(raw.props) ? raw.props : undefined,
    track:
      raw.track && typeof raw.track === 'object' && !Array.isArray(raw.track)
        ? (raw.track as Record<string, unknown>)
        : undefined,
    templateReason: toText(raw.templateReason) || undefined,
    styleId: toText(raw.styleId) || undefined,
  };
  return visual.background ||
    visual.characters ||
    visual.items ||
    visual.steps?.length ||
    visual.effects?.length ||
    visual.caption ||
    visual.media ||
    visual.templateId ||
    visual.setting ||
    visual.props?.length ||
    visual.overlays?.length ||
    visual.track ||
    visual.templateReason ||
    visual.styleId
    ? visual
    : undefined;
}

function sanitizeTimeline(value: any): SceneTimelineAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const timeline = value
    .map((entry: any) => {
      const type = toText(entry?.type) as SceneTimelineActionType;
      if (!ALLOWED_TIMELINE_TYPES.has(type)) return null;
      return {
        type,
        target: toText(entry?.target) || undefined,
        value: toText(entry?.value) || undefined,
        durationSec:
          entry?.durationSec != null ? toSafeInt(entry.durationSec, 1, 0, 60) : undefined,
        atSec: entry?.atSec != null ? toSafeInt(entry.atSec, 0, 0, 3600) : undefined,
      };
    })
    .filter(Boolean) as SceneTimelineAction[];
  return timeline.length > 0 ? timeline.slice(0, 12) : undefined;
}

function sanitizeTraceTargets(value: any): TracePathSpec[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry: any, index: number) => {
      const kind = toText(entry?.kind, 'glyph');
      if (kind === 'polyline' && Array.isArray(entry?.points)) {
        const points = entry.points
          .map((point: any) => ({
            x: Number(point?.x),
            y: Number(point?.y),
          }))
          .filter((point: any) => Number.isFinite(point.x) && Number.isFinite(point.y))
          .map((point: any) => ({
            x: Math.max(0, Math.min(1, point.x)),
            y: Math.max(0, Math.min(1, point.y)),
          }));
        if (points.length >= 2) {
          return {
            id: toText(entry?.id, `trace-${index + 1}`),
            label: toText(entry?.label, `描一描 ${index + 1}`),
            kind: 'polyline' as const,
            points,
          };
        }
      }

      const text = toText(entry?.text || entry?.label);
      if (!text) return null;
      return {
        id: toText(entry?.id, `trace-${index + 1}`),
        label: toText(entry?.label, text),
        kind: 'glyph' as const,
        text,
        fontSize: entry?.fontSize != null ? toSafeInt(entry.fontSize, 72, 24, 140) : undefined,
      };
    })
    .filter(Boolean) as TracePathSpec[];
}

function sanitizeInteraction(raw: any): SceneInteraction | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const type = toText(raw.type);
  if (type === 'trace_path') {
    const targets = sanitizeTraceTargets(raw.targets);
    if (targets.length === 0) return undefined;
    return {
      type: 'trace_path',
      prompt: toText(raw.prompt) || undefined,
      targets,
      minCoverage:
        raw.minCoverage != null ? Math.max(0.1, Math.min(1, Number(raw.minCoverage))) : undefined,
    };
  }

  if (type === 'launch_activity') {
    const activityType = toText(raw.activityType) as ActivityType;
    if (!activityType) return undefined;
    const activityData =
      raw.activityData && typeof raw.activityData === 'object'
        ? (raw.activityData as ActivityData)
        : ({
            type: activityType,
            title: toText(raw.prompt, '互动练习'),
          } as ActivityData);
    return {
      type: 'launch_activity',
      prompt: toText(raw.prompt) || undefined,
      activityType,
      activityData,
    };
  }

  if (type === 'free_draw') {
    return {
      type: 'free_draw',
      prompt: toText(raw.prompt) || undefined,
      suggestedColors: sanitizeHexColors(raw.suggestedColors),
      minStrokes: raw.minStrokes != null ? toSafeInt(raw.minStrokes, 6, 1, 30) : undefined,
    };
  }

  if (type === 'dialogue_turn') {
    const text = toText(raw.text);
    const childLine = toText(raw.childLine);
    if (!text && !childLine) return undefined;
    return {
      type: 'dialogue_turn',
      prompt: toText(raw.prompt) || undefined,
      speaker: toText(raw.speaker) || undefined,
      text: text || undefined,
      childLine: childLine || undefined,
      keywords: toStringArray(raw.keywords, 6),
      options: toStringArray(raw.options, 4),
    };
  }

  if (type === 'experiment_step') {
    const instruction = toText(raw.instruction || raw.prompt);
    if (!instruction) return undefined;
    return {
      type: 'experiment_step',
      prompt: toText(raw.prompt) || undefined,
      instruction,
      action: toText(raw.action, 'tap_target'),
      targets: toStringArray(raw.targets, 6),
      reveal: toText(raw.reveal) || undefined,
      observe: sanitizeObserve(raw.observe),
    };
  }

  return undefined;
}

function sanitizeFallbackActivity(raw: any): LessonScene['fallbackActivity'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const activityType = toText(raw.activityType) as ActivityType;
  const activityData =
    raw.activityData && typeof raw.activityData === 'object'
      ? (raw.activityData as ActivityData)
      : null;
  if (!activityType || !activityData) return undefined;
  return { activityType, activityData };
}

function sanitizeCompletionPolicy(
  raw: any,
  fallbackMode: LessonSceneMode,
): LessonSceneCompletionPolicy {
  const type = toText(
    raw?.type,
    fallbackMode === 'activity_shell' ? 'any_interaction' : 'all_scenes',
  );
  return {
    type: type === 'any_interaction' ? 'any_interaction' : 'all_scenes',
    passingScore: raw?.passingScore != null ? toSafeInt(raw.passingScore, 80, 0, 100) : undefined,
    minCoverage:
      raw?.minCoverage != null ? Math.max(0.1, Math.min(1, Number(raw.minCoverage))) : undefined,
  };
}

export function sanitizeSceneDocument(
  raw: any,
  stepType: LessonSceneStepType,
  fallbackMode: LessonSceneMode,
): LessonSceneDocument | null {
  if (!raw || typeof raw !== 'object') return null;
  const resolvedStepType = toText(raw.stepType, stepType) as LessonSceneStepType;
  const resolvedMode = toText(raw.mode, fallbackMode) as LessonSceneMode;
  const scenesRaw = Array.isArray(raw.scenes) ? raw.scenes : [];

  const scenes = scenesRaw
    .map((entry: any, index: number) => {
      const templateHint = extractExplicitTemplateHint(entry);
      const sceneMedia = sanitizeSceneMedia(entry?.media ?? entry?.visual?.media);
      const authoredVisual =
        entry?.visual && typeof entry.visual === 'object' ? entry.visual : undefined;
      const contractFields = {
        ...(entry?.setting !== undefined ? { setting: entry.setting } : {}),
        ...(Array.isArray(entry?.props) ? { props: entry.props } : {}),
        ...(entry?.track !== undefined ? { track: entry.track } : {}),
        ...(entry?.templateReason ? { templateReason: entry.templateReason } : {}),
        ...(entry?.styleId !== undefined
          ? { styleId: entry.styleId }
          : entry?.visual?.styleId !== undefined
            ? { styleId: entry.visual.styleId }
            : {}),
      };
      const rawVisual =
        authoredVisual || sceneMedia
          ? {
              ...(authoredVisual || {}),
              templateId: authoredVisual?.templateId || templateHint?.templateId,
              templateParams: authoredVisual?.templateParams || templateHint?.templateParams,
              ...(sceneMedia ? { media: sceneMedia } : {}),
            }
          : templateHint
            ? {
                templateId: templateHint.templateId,
                templateParams: templateHint.templateParams,
              }
            : undefined;
      const scene: LessonScene = {
        id: toText(entry?.id, `${stepType}-scene-${index + 1}`),
        title: toText(entry?.title || entry?.scene || entry?.caption, `场景 ${index + 1}`),
        narration: toText(entry?.narration),
        onScreenText: toText(entry?.onScreenText || entry?.caption) || undefined,
        durationSec: toSafeInt(
          entry?.durationSec,
          fallbackMode === 'guided_trace' ? 20 : 12,
          3,
          180,
        ),
        sceneRole: toText(entry?.sceneRole) || undefined,
        visual: sanitizeVisual(
          rawVisual
            ? { ...contractFields, ...rawVisual }
            : Object.keys(contractFields).length
              ? contractFields
              : undefined,
        ),
        timeline: sanitizeTimeline(entry?.timeline),
        interaction: sanitizeInteraction(entry?.interaction),
        fallbackActivity: sanitizeFallbackActivity(entry?.fallbackActivity),
      };
      return scene.title || scene.narration || scene.interaction ? scene : null;
    })
    .filter(Boolean) as LessonScene[];

  if (scenes.length === 0) return null;

  return {
    version: 1,
    stepType: ALLOWED_STEP_TYPES.has(resolvedStepType) ? resolvedStepType : stepType,
    mode: ALLOWED_MODES.has(resolvedMode) ? resolvedMode : fallbackMode,
    scenes: scenes.slice(0, 12),
    completionPolicy: sanitizeCompletionPolicy(raw.completionPolicy, fallbackMode),
  };
}

function inferWatchBackground(source: string): SceneBackground {
  if (/(夜|晚上|星星|月亮|黑夜)/.test(source)) return { type: 'night' };
  if (/(教室|课堂|室内|老师)/.test(source)) return { type: 'indoor' };
  if (/(四季|季节|春夏秋冬)/.test(source)) return { type: 'seasonal' };
  return { type: 'day' };
}

function extractTeachingCharacter(source: string): string | null {
  const patterns = [
    /认识[“"'‘]?([一-鿿])[”"'’]?字/,
    /[“"'‘]([一-鿿])[”"'’]字/,
    /([一-鿿])字讲解/,
    /汉字[“"'‘]?([一-鿿])[”"'’]?/,
  ];

  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) return match[1];
  }

  return null;
}

function extractRevealWords(source: string): string[] {
  const quoted = source.match(/[“"'‘]([一-鿿]{2,8})[”"'’]/)?.[1];
  if (quoted) return quoted.length <= 4 ? quoted.split('') : [quoted];

  const separated = source
    .split(/[、，,\s]+/)
    .map((part) => (part.match(/[一-鿿]{1,4}/g) || []).join(''))
    .map((part) => part.replace(/^(认识|学习|复习|了解|观察)/, ''))
    .filter(Boolean);
  if (separated.length >= 2) return Array.from(new Set(separated)).slice(0, 4);

  if (/(认识|复习|词语|生字|汉字|朗读)/.test(source)) {
    const chars = (source.match(/[一-鿿]/g) || []).filter(
      (char) => !'认识复习字词语讲解朗读老师小朋友的'.includes(char),
    );
    const uniqueChars = Array.from(new Set(chars));
    if (uniqueChars.length >= 2) return uniqueChars.slice(0, 4);
  }

  const phrase = source.match(/[一-鿿]{2,4}/g)?.find((item) => item.length >= 2);
  return phrase ? [phrase] : [];
}

function inferSeasonIndex(source: string): number {
  if (/春/.test(source)) return 0;
  if (/夏/.test(source)) return 1;
  if (/秋/.test(source)) return 2;
  if (/冬/.test(source)) return 3;
  return -1;
}

type TemplateHint = Pick<SceneVisual, 'templateId' | 'templateParams'>;

const STORY_CHARACTER_IDS = new Set([
  'rabbit',
  'bear',
  'cat',
  'dog',
  'monkey',
  'panda',
  'penguin',
  'elephant',
  'lion',
  'giraffe',
  'frog',
  'butterfly',
  'bee',
  'snake',
  'turtle',
  'owl',
  'horse',
  'cow',
  'pig',
  'chicken',
]);

const LESSON_NUMBER_PATTERN = String.raw`(?:[0-9]+|二十|十九|十八|十七|十六|十五|十四|十三|十二|十一|十|[零一二三四五六七八九两])`;
const CHINESE_LESSON_NUMBERS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
  十三: 13,
  十四: 14,
  十五: 15,
  十六: 16,
  十七: 17,
  十八: 18,
  十九: 19,
  二十: 20,
};

function parseLessonNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : undefined;
  }
  const text = toText(value);
  if (!text) return undefined;
  if (/^[0-9]+$/.test(text)) return Number(text);
  return CHINESE_LESSON_NUMBERS[text];
}

function normalizeNumberLineTemplate(
  source: string,
  params: Record<string, any> = {},
): TemplateHint {
  const bound = (value: number) => Math.max(0, Math.min(20, value));
  const startMatch = new RegExp(
    String.raw`(?:从|由)\s*(${LESSON_NUMBER_PATTERN})\s*(?:开始|出发)?`,
  ).exec(source);
  const endMatch = new RegExp(
    String.raw`(?:到|跳到|来到|前进到|后退到)\s*(${LESSON_NUMBER_PATTERN})`,
  ).exec(source);
  const stepMatch = new RegExp(
    String.raw`(?:跳了?|走|移动|前进|后退)\s*(${LESSON_NUMBER_PATTERN})\s*(?:步|格)`,
  ).exec(source);
  const expressionMatch = new RegExp(
    String.raw`(${LESSON_NUMBER_PATTERN})\s*(加(?:上)?|减(?:去)?|[-−+])\s*(${LESSON_NUMBER_PATTERN})(?:\s*(?:等于|＝|=)\s*(${LESSON_NUMBER_PATTERN}))?`,
  ).exec(source);
  const expressionOperation = expressionMatch
    ? /减|-|−/.test(expressionMatch[2])
      ? 'subtraction'
      : 'addition'
    : undefined;
  const backward = /向后|往左|倒退|倒着|减法|减少|减去|减/.test(source);
  const forward = /向前|往右|递增|增加|加上|加法|加/.test(source);
  const direction = backward ? -1 : forward ? 1 : undefined;
  const explicitStart = parseLessonNumber(params.startNum);
  const explicitEnd = parseLessonNumber(params.endNum);
  const explicitHighlight = parseLessonNumber(params.highlightNum);
  let start = explicitStart ?? (startMatch ? parseLessonNumber(startMatch[1]) : undefined);
  let end = explicitEnd ?? (endMatch ? parseLessonNumber(endMatch[1]) : undefined);
  if (expressionMatch) {
    const expressionLeft = parseLessonNumber(expressionMatch[1]);
    const expressionRight = parseLessonNumber(expressionMatch[3]);
    const expressionResult = parseLessonNumber(expressionMatch[4]);
    if (start === undefined) start = expressionLeft;
    if (explicitEnd === undefined) {
      end = expressionResult ?? (
        expressionLeft !== undefined && expressionRight !== undefined
          ? expressionOperation === 'subtraction'
            ? expressionLeft - expressionRight
            : expressionLeft + expressionRight
          : undefined
      );
    }
  }
  const steps = stepMatch ? parseLessonNumber(stepMatch[1]) : undefined;

  if (start !== undefined && end === undefined && steps !== undefined && direction) {
    end = start + direction * steps;
  } else if (start === undefined && end !== undefined && steps !== undefined && direction) {
    start = end - direction * steps;
  }

  const normalizedStart = start === undefined ? undefined : bound(start);
  const normalizedEnd = end === undefined ? undefined : bound(end);
  const character = /兔/.test(source) ? 'rabbit' : /蛙/.test(source) ? 'frog' : undefined;
  const next: Record<string, any> = { ...params };
  if (normalizedStart !== undefined) next.startNum = normalizedStart;
  if (normalizedEnd !== undefined) next.endNum = normalizedEnd;
  if (explicitHighlight === undefined && normalizedEnd !== undefined) {
    next.highlightNum = normalizedEnd;
  }
  if (!toText(params.character) && character) next.character = character;
  if (
    !(Array.isArray(params.hopSequence) && params.hopSequence.length > 0) &&
    normalizedStart !== undefined &&
    normalizedEnd !== undefined
  ) {
    const hopDirection = normalizedEnd >= normalizedStart ? 1 : -1;
    next.hopSequence = Array.from(
      { length: Math.abs(normalizedEnd - normalizedStart) + 1 },
      (_, index) => normalizedStart + index * hopDirection,
    );
  }
  return { templateId: 'math.number-line', templateParams: next };
}

function normalizeStoryCharacter(name: string): string {
  const normalized = name.trim();
  const aliases: Array<[RegExp, string]> = [
    [/兔/i, 'rabbit'],
    [/熊/i, 'bear'],
    [/猫/i, 'cat'],
    [/狗/i, 'dog'],
    [/猴/i, 'monkey'],
    [/熊猫/i, 'panda'],
    [/企鹅/i, 'penguin'],
    [/大象/i, 'elephant'],
    [/狮子/i, 'lion'],
    [/长颈鹿/i, 'giraffe'],
    [/蛙/i, 'frog'],
    [/蝴蝶/i, 'butterfly'],
    [/蜜蜂|蜂/i, 'bee'],
    [/蛇/i, 'snake'],
    [/乌龟/i, 'turtle'],
    [/猫头鹰/i, 'owl'],
    [/马/i, 'horse'],
    [/牛/i, 'cow'],
    [/猪/i, 'pig'],
    [/鸡/i, 'chicken'],
  ];
  return aliases.find(([pattern]) => pattern.test(normalized))?.[1] || normalized;
}

function normalizeStoryProp(name: string): string {
  const normalized = name.trim();
  const aliases: Array<[RegExp, string]> = [
    [/篮子|筐|basket/i, 'basket'],
    [/苹果|apple/i, 'apple'],
    [/香蕉|banana/i, 'banana'],
    [/花朵|鲜花|花/i, 'flower'],
    [/大树|树/i, 'tree'],
    [/房子|小屋/i, 'house'],
    [/书|图书/i, 'book'],
    [/球/i, 'ball'],
  ];
  return aliases.find(([pattern]) => pattern.test(normalized))?.[1] || normalized;
}

function structuredStoryItems(
  scene: AnyRecord,
  source: string,
): Array<{ name: string; size: number }> {
  const props: AnyRecord[] = Array.isArray(scene?.props) ? scene.props : [];
  return props.flatMap((prop) => {
    const rawName = toText(prop?.name || prop?.label);
    if (!rawName) return [];
    const name = normalizeStoryProp(rawName);
    const labels = name === 'apple' ? '苹果' : name === 'basket' ? '篮子' : rawName;
    const countMatch = new RegExp(
      String.raw`(${LESSON_NUMBER_PATTERN})\s*(?:个|只|颗|朵|本)?\s*(?:${labels})`,
      'i',
    ).exec(source);
    const parsedCount = countMatch ? parseLessonNumber(countMatch[1]) : undefined;
    const count = Math.max(1, Math.min(8, parsedCount ?? 1));
    const parsedRatio = Number(prop?.heightRatio);
    const ratio = Number.isFinite(parsedRatio) && parsedRatio > 0 ? parsedRatio : 0.1;
    const size = Math.max(44, Math.min(132, Math.round(ratio * 600)));
    return Array.from({ length: count }, () => ({ name, size }));
  }).slice(0, 10);
}

function extractExplicitTemplateHint(scene: AnyRecord): TemplateHint | null {
  const authored = scene?.animationTemplate;
  const authoredId = typeof authored === 'string' ? toText(authored) : toText(authored?.id);
  const templateId = toText(scene?.visual?.templateId, toText(scene?.templateId, authoredId));
  if (!templateId) return null;
  const params = [
    scene?.visual?.templateParams,
    authored?.params,
    scene?.animationParams,
    scene?.templateParams,
  ].find((value) => value && typeof value === 'object' && !Array.isArray(value));
  return {
    templateId,
    templateParams: params || undefined,
  };
}

function performanceCharacters(scene: AnyRecord, preferId = false): string[] {
  const actors: AnyRecord[] = Array.isArray(scene?.performance?.actors)
    ? scene.performance.actors
    : [];
  return Array.from(
    new Set(
      actors
        .map((actor: AnyRecord) => {
          const name = toText(actor?.label || actor?.name || actor?.id);
          if (!preferId) return name;
          const id = toText(actor?.id);
          return STORY_CHARACTER_IDS.has(id) ? id : normalizeStoryCharacter(name);
        })
        .filter(Boolean),
    ),
  ).slice(0, 8);
}

function storyItems(scene: AnyRecord, source: string): string[] {
  const structured = structuredStoryItems(scene, source);
  if (structured.length > 0) return structured.map((item) => item.name);
  const keywords =
    source.match(
      /花心|花瓣|花茎|花杆|叶子|花朵|画纸|蜡笔|太阳|彩虹|房子|大树|小鱼|小猫|蝴蝶|花/g,
    ) || [];
  return Array.from(new Set(keywords)).slice(0, 6);
}

function inferArtSubject(source: string): string {
  return (
    source.match(/彩虹|花朵|房子|大树|小鱼|小猫|太阳|蝴蝶/)?.[0] || (/花/.test(source) ? '花' : '')
  );
}

function normalizeDynamicStoryTemplate(
  scene: AnyRecord,
  source: string,
  params?: Record<string, any>,
  domain?: string,
): TemplateHint {
  const background = toText(scene?.visual?.background?.type);
  const bgType = ['day', 'night', 'indoor'].includes(background)
    ? background
    : inferWatchBackground(source).type === 'seasonal'
      ? 'day'
      : inferWatchBackground(source).type;
  const artSubject = inferArtSubject(source);
  const hasAuthoredItems = Array.isArray(params?.items) && params.items.length > 0;
  const useArtSubject = domain === 'art' && Boolean(artSubject) && !hasAuthoredItems;
  const headline = [
    toText(scene?.onScreenText || scene?.caption),
    toText(scene?.title || scene?.scene || scene?.shot),
  ].join(' ');
  const artPresentation = !useArtSubject
    ? undefined
    : /看看|观察|认识/.test(headline)
      ? 'labels'
      : /涂颜色|上色|涂色/.test(headline)
        ? 'coloring'
        : /完成|画完|举起|展示/.test(headline)
          ? 'celebrate'
          : undefined;
  const speech = Array.isArray(scene?.performance?.actions)
    ? toText(
        scene.performance.actions.find((action: AnyRecord) => toText(action?.speech))?.speech,
      )
    : '';
  const structuredItems = structuredStoryItems(scene, source);
  const propGap = 30;
  const propsWidth =
    structuredItems.reduce((total, item) => total + item.size, 0) +
    Math.max(0, structuredItems.length - 1) * propGap;
  const storyLayout =
    structuredItems.length > 0
      ? {
          itemSize: Math.min(...structuredItems.map((item) => item.size)),
          itemSizes: structuredItems.map((item) => item.size),
          itemX: Math.max(0.32, Math.min(0.52, (1280 - propsWidth - 72) / 1280)),
          itemGap: propGap / 1280,
          characterX: structuredItems.some((item) => item.name === 'basket') ? 0.18 : 0.3,
          characterSize: structuredItems.some((item) => item.name === 'basket') ? 96 : 84,
          speechY: 0.4,
          showItemLabels: false,
        }
      : undefined;
  return {
    templateId: 'language.story-scene',
    templateParams: {
      ...(params || {}),
      bgType: toText(params?.bgType) || bgType,
      characters:
        Array.isArray(params?.characters) && params.characters.length > 0
          ? params.characters
          : performanceCharacters(scene, true),
      items: hasAuthoredItems
        ? params.items
        : useArtSubject
          ? [artSubject]
          : storyItems(scene, source),
      ...(useArtSubject
        ? {
            cleanBackground: true,
            showPartLabels: artPresentation === 'labels',
            coloring: artPresentation === 'coloring',
            celebrate: artPresentation === 'celebrate',
            itemSize: artPresentation === 'labels' ? 300 : 330,
            itemX: artPresentation === 'labels' ? 0.56 : 0.51,
          }
        : storyLayout
          ? {
              itemSize: params?.itemSize ?? storyLayout.itemSize,
              itemSizes: Array.isArray(params?.itemSizes) ? params.itemSizes : storyLayout.itemSizes,
              itemX: params?.itemX ?? storyLayout.itemX,
              itemGap: params?.itemGap ?? storyLayout.itemGap,
              characterX: params?.characterX ?? storyLayout.characterX,
              characterSize: params?.characterSize ?? storyLayout.characterSize,
              speechY: params?.speechY ?? storyLayout.speechY,
              showItemLabels: params?.showItemLabels ?? storyLayout.showItemLabels,
            }
          : {}),
      speech:
        toText(params?.speech) ||
        speech ||
        (artPresentation === 'labels'
          ? /花/.test(artSubject)
            ? '找找花的四个部分'
            : `看看${artSubject}的样子`
          : artPresentation === 'celebrate'
            ? /花/.test(artSubject)
              ? '每朵花都不一样～'
              : '看看你的小作品'
            : undefined),
    },
  };
}

function artExplanationTemplate(scene: AnyRecord, source: string): TemplateHint {
  const steps = Array.isArray(scene?.visual?.items)
    ? scene.visual.items
        .map((item: AnyRecord) => toText(item?.label || item))
        .filter(Boolean)
        .slice(0, 4)
    : [];
  const inferredSubject = inferArtSubject(source);
  const subject = inferredSubject === '花' ? '一朵花' : inferredSubject || '小作品';
  const drawingKind =
    subject === '花朵' || subject === '一朵花'
      ? 'flower'
      : subject === '房子'
        ? 'house'
        : subject === '大树'
          ? 'tree'
          : subject === '小鱼'
            ? 'fish'
            : subject === '小猫'
              ? 'cat'
              : subject === '太阳'
                ? 'sun'
                : subject === '蝴蝶'
                  ? 'butterfly'
                  : subject === '彩虹'
                    ? 'rainbow'
                    : 'generic';
  return {
    templateId: ART_EXPLANATION_TEMPLATE_ID,
    templateParams: {
      steps,
      characters: performanceCharacters(scene),
      subject,
      drawingKind,
    },
  };
}

export function inferWatchTemplateHint(
  scene: AnyRecord,
  domain?: string,
  topic?: string,
): Pick<SceneVisual, 'templateId' | 'templateParams'> {
  const headline = [
    toText(scene?.onScreenText || scene?.caption),
    toText(scene?.title || scene?.scene || scene?.shot),
  ]
    .filter(Boolean)
    .join(' ');
  const source = [
    headline,
    toText(scene?.narration),
    toText(scene?.imagePrompt || scene?.visualPrompt),
  ]
    .filter(Boolean)
    .join(' ');

  const isScience = domain === 'science';
  const isLanguage = domain === 'language';

  if (domain === 'art' && scene?.sceneRole === 'art-explanation') {
    return artExplanationTemplate(scene, source);
  }

  // 1. Explicit template from LLM output, including object-form { id, params }.
  const explicitTemplate = extractExplicitTemplateHint(scene);
  if (explicitTemplate) {
    if (
      explicitTemplate.templateId === 'dynamic.story-scene' ||
      explicitTemplate.templateId === 'language.story-scene'
    ) {
      return normalizeDynamicStoryTemplate(scene, source, explicitTemplate.templateParams, domain);
    }
    return explicitTemplate.templateId === 'math.number-line'
      ? normalizeNumberLineTemplate(
          `${source} ${toText(topic) ? resolveTopicLabel(topic) : ''}`,
          explicitTemplate.templateParams,
        )
      : explicitTemplate;
  }

  if (domain === 'art') {
    if (/(颜色|色彩|调色|混色|红|蓝|黄|绿|紫|橙|粉)/.test(source)) {
      return {
        templateId: 'art.color-mixing',
        templateParams: {},
      };
    }
    return {
      templateId: 'art.drawing-steps',
      templateParams: {},
    };
  }

  // 1.5 Science visuals that illustrate the narration (rainbow / refraction).
  // Skipped for explicit language domain so literacy lessons keep word cards.
  if (!isLanguage) {
    if (/彩虹/.test(source)) {
      const ring = /外圈/.test(headline) ? 'outer' : /内圈/.test(headline) ? 'inner' : 'none';
      return {
        templateId: 'science.rainbow',
        templateParams: { highlightRing: ring, showLabels: true },
      };
    }
    if (/(阳光|光)/.test(source) && /(水珠|折射|弯折|七色|分成)/.test(source)) {
      return {
        templateId: 'science.light-refraction',
        templateParams: { speed: 1, showLabels: true },
      };
    }
  }

  if (!isScience) {
    // 2. Quoted teaching word: 1 char → stroke order, 2 chars → word cards
    const quoted =
      headline.match(/[“"'‘]([一-鿿]{1,2})[”"'’]/)?.[1] ||
      source.match(/[“"'‘]([一-鿿]{1,2})[”"'’]/)?.[1];
    if (quoted) {
      return quoted.length === 1
        ? {
            templateId: 'language.character-stroke',
            templateParams: { character: quoted, showGrid: true },
          }
        : { templateId: 'language.word-reveal', templateParams: { words: [quoted] } };
    }

    // 3. Character stroke detection (single Chinese character)
    const character = extractTeachingCharacter(headline) || extractTeachingCharacter(source);
    if (character) {
      return {
        templateId: 'language.character-stroke',
        templateParams: { character, showGrid: true },
      };
    }

    // 4. Review scene: reveal the keywords listed in the headline
    if (/(复习|总结|回顾)/.test(headline)) {
      const words = extractRevealWords(headline);
      if (words.length > 0) {
        return { templateId: 'language.word-reveal', templateParams: { words } };
      }
    }

    // 5. Color recognition: reveal the seven rainbow color characters
    if (/(颜色|七彩|七色)/.test(source)) {
      return {
        templateId: 'language.word-reveal',
        templateParams: { words: ['红', '橙', '黄', '绿', '青', '蓝', '紫'] },
      };
    }
  }

  // 6. Science domain patterns
  if (/(四季|季节|春夏秋冬|天气|春|夏|秋|冬)/.test(source)) {
    return {
      templateId: 'science.seasons-cycle',
      templateParams: {
        seasonNames: ['春', '夏', '秋', '冬'],
        focusSeason: inferSeasonIndex(source),
        showLabels: true,
      },
    };
  }

  if (/(白天|黑夜|昼夜|太阳|月亮|早晨|晚上|黄昏|地球|星空|影子)/.test(source)) {
    return {
      templateId: 'science.day-night-cycle',
      templateParams: { rotationSpeed: 1, showLabels: true },
    };
  }

  if (/(三态|融化|凝固|水蒸气)/.test(source)) {
    return {
      templateId: 'science.whiteboard-process',
      templateParams: { kind: 'states', subject: headline.slice(0, 18) },
    };
  }

  if (/(声音|磁铁|电场|电|力|运动|浮|沉|热|冷|溶解)/.test(source)) {
    return {
      templateId: 'science.whiteboard-process',
      templateParams: { subject: headline.slice(0, 18) },
    };
  }

  if (/(水循环|蒸发|云|下雨|降水)/.test(source)) {
    return {
      templateId: 'science.water-cycle',
      templateParams: { speed: 1, showLabels: true },
    };
  }

  if (
    /(植物|种子|发芽|开花|生长|树|草|果实|花|蔬菜|动物|昆虫|蝴蝶|蚂蚁|鸟|鱼|食物|水果|营养)/.test(
      source,
    )
  ) {
    return {
      templateId: 'science.plant-growth',
      templateParams: { plantType: 'flower', stages: 5 },
    };
  }

  // 7. Math domain patterns
  if (/(数字|数数|计数|数量|加法|减法|一共|还剩|分成|比大小)/.test(source)) {
    return {
      templateId: 'math.counting-objects',
      templateParams: { objectType: 'star', targetCount: 5 },
    };
  }

  if (/(形状|三角|圆形|方形|图形|长方|正方|梯形|菱形|五角星)/.test(source)) {
    return {
      templateId: 'math.shape-builder',
      templateParams: { shapes: ['circle', 'square', 'triangle'] },
    };
  }

  if (/(数轴|排序|顺序|相邻|倒数|单数|双数|规律)/.test(source)) {
    const normalized = normalizeNumberLineTemplate(
      `${source} ${toText(topic) ? resolveTopicLabel(topic) : ''}`,
    );
    return {
      templateId: 'math.number-line',
      templateParams: {
        startNum: 1,
        endNum: 10,
        ...normalized.templateParams,
      },
    };
  }

  if (/算盘/.test(source)) {
    return {
      templateId: 'math.abacus',
      templateParams: { rows: 5, showNumbers: true },
    };
  }

  // 8. Art domain patterns
  if (/(颜色|色彩|调色|混色|红|蓝|黄|绿|紫|橙|粉)/.test(source)) {
    return {
      templateId: 'art.color-mixing',
      templateParams: {},
    };
  }

  if (/(画画|绘画|简笔画|手工|折纸|剪纸|涂色|描线|音乐|唱歌|乐器|节奏)/.test(source)) {
    return {
      templateId: 'art.drawing-steps',
      templateParams: {},
    };
  }

  // 9. Social domain patterns
  if (/(情绪|表情|开心|生气|难过|害怕|勇敢|害羞|感动|委屈)/.test(source)) {
    return {
      templateId: 'social.emotion-faces',
      templateParams: { emotions: ['happy', 'sad', 'angry', 'surprised'] },
    };
  }

  if (/(作息|习惯|日常|时间安排|一天|起床|睡觉|刷牙|吃饭|家庭|节日)/.test(source)) {
    return {
      templateId: 'social.daily-routine',
      templateParams: {},
    };
  }

  // 10. Domain fallback last: earlier it would let language short-circuit the content rules above
  if (domain) {
    const suggested = suggestTemplateByDomain(domain, source);
    if (suggested === 'language.word-reveal') {
      const words = extractRevealWords(headline);
      if (words.length > 0) {
        return { templateId: suggested, templateParams: { words } };
      }
    } else if (suggested) {
      return { templateId: suggested, templateParams: {} };
    }
  }

  // 11. Word reveal for language content
  const words = extractRevealWords(headline);
  if (words.length > 0) {
    return {
      templateId: 'language.word-reveal',
      templateParams: { words },
    };
  }

  return {
    templateId: 'language.story-scene',
    templateParams: {
      bgType:
        inferWatchBackground(source).type === 'seasonal'
          ? 'day'
          : inferWatchBackground(source).type,
      characters: ['老师', '小朋友'],
      items: toStringArray(source.match(/春|夏|秋|冬|花|太阳|树叶|雪花|观察|发现/g) || []),
    },
  };
}

export function buildWatchTemplateHint(
  source: string,
  scene: AnyRecord,
  domain?: string,
  topic?: string,
): SceneVisual {
  const templateHint = inferWatchTemplateHint(scene, domain, topic);
  const authored = sanitizeVisual(scene?.visual);
  const characterLabels = performanceCharacters(scene);
  const inferredItems = storyItems(scene, source);
  const visual: SceneVisual = {
    background: sanitizeBackground(scene?.background) || authored?.background || inferWatchBackground(source),
    overlays: sanitizeVisual({ overlays: scene?.overlays })?.overlays || authored?.overlays,
    caption: toText(scene?.onScreenText || scene?.caption || authored?.caption) || undefined,
    steps: authored?.steps,
    characters:
      authored?.characters ||
      (characterLabels.length > 0
        ? characterLabels.map((label, index) => ({ id: `character-${index + 1}`, label }))
        : [
            { id: 'teacher', label: '老师' },
            { id: 'child', label: '小朋友' },
          ]),
    items:
      authored?.items ||
      (inferredItems.length > 0
        ? inferredItems.map((label, index) => ({ id: `item-${index + 1}`, label }))
        : toStringArray(source.match(/春|夏|秋|冬|花|太阳|树叶|雪花/g) || []).map(
            (label, index) => ({ id: `item-${index + 1}`, label }),
          )),
    effects: authored?.effects,
    templateId: templateHint.templateId,
    templateParams: templateHint.templateParams,
    // 契约字段按"场景根 → visual"同一优先级透传（方案 §3.1 #5）
    setting:
      scene?.setting && typeof scene.setting === 'object'
        ? (scene.setting as SceneVisual['setting'])
        : authored?.setting,
    props: Array.isArray(scene?.props) ? scene.props : authored?.props,
    track:
      scene?.track && typeof scene.track === 'object' && !Array.isArray(scene.track)
        ? (scene.track as Record<string, unknown>)
        : authored?.track,
    templateReason: toText(scene?.templateReason || authored?.templateReason) || undefined,
    styleId: toText(scene?.styleId || authored?.styleId) || undefined,
  };

  return visual;
}

export function deriveWatchSceneDocument(
  module: AnyRecord,
  topic: string,
  domain?: string,
): LessonSceneDocument {
  const sourceScenes =
    Array.isArray(module?.visualStory?.scenes) && module.visualStory.scenes.length > 0
      ? module.visualStory.scenes
      : Array.isArray(module?.videoLesson?.shots)
        ? module.videoLesson.shots
        : [];
  const label = resolveTopicLabel(topic);

  const scenes = sourceScenes.slice(0, 12).map((entry: AnyRecord, index: number) => {
    const source = [
      toText(entry?.title || entry?.scene || entry?.shot),
      toText(entry?.imagePrompt || entry?.visualPrompt),
      toText(entry?.narration),
      toText(entry?.onScreenText || entry?.caption),
    ].join(' ');
    const sceneMedia = sanitizeSceneMedia(entry?.media ?? entry?.visual?.media);

    return {
      id: `watch-scene-${index + 1}`,
      title: toText(entry?.title || entry?.scene || entry?.shot, `场景 ${index + 1}`),
      narration: toText(entry?.narration, `请跟着老师一起观察${label}。`),
      onScreenText: toText(entry?.onScreenText || entry?.caption) || undefined,
      durationSec: toSafeInt(entry?.durationSec, 12, 3, 120),
      sceneRole: toText(entry?.sceneRole) || undefined,
      visual: {
        ...buildWatchTemplateHint(source, entry, domain, label),
        ...(sceneMedia ? { media: sceneMedia } : {}),
      },
      timeline: [
        {
          type: 'caption',
          value: toText(entry?.onScreenText || entry?.caption),
          atSec: 0,
        },
      ],
    } satisfies LessonScene;
  });

  return {
    version: 1,
    stepType: 'watch',
    mode: 'playback',
    scenes:
      scenes.length > 0
        ? scenes
        : [
            {
              id: 'watch-scene-1',
              title: `认识${label}`,
              narration: `请跟着老师一起认识${label}。`,
              onScreenText: `认识${label}`,
              durationSec: 12,
              visual: {
                background: { type: 'day' },
                caption: `认识${label}`,
                characters: [
                  { id: 'teacher', label: '老师' },
                  { id: 'child', label: '小朋友' },
                ],
              },
            },
          ],
    completionPolicy: { type: 'all_scenes', passingScore: 85 },
  };
}

export function normalizeTracingItems(items: unknown, topic: string): string[] {
  const glyphs: string[] = [];
  const label = resolveTopicLabel(topic);
  const push = (text: string) => {
    if (
      glyphs.length >= TRACE_PATH_LIMITS.maxTargets ||
      glyphs.includes(text) ||
      !isValidGlyphText(text)
    ) {
      return;
    }
    glyphs.push(text);
  };
  for (const item of Array.isArray(items) ? items : []) {
    const text = toText(item);
    if (!text) continue;
    if (isValidGlyphText(text)) {
      push(text);
    } else {
      // 长词/算式拆成单字，只保留可描红的合法字符
      for (const ch of Array.from(text)) push(ch);
    }
  }
  if (glyphs.length === 0) {
    for (const ch of Array.from(label)) push(ch);
  }
  return glyphs.length > 0 ? glyphs : ['一', '二'];
}

export function deriveWriteSceneDocument(writing: AnyRecord, topic: string): LessonSceneDocument {
  const tracingItems = Array.isArray(writing?.tracingItems) ? writing.tracingItems : [];
  const practiceTasks = Array.isArray(writing?.practiceTasks) ? writing.practiceTasks : [];
  const checklist = Array.isArray(writing?.checklist) ? writing.checklist : [];
  const targets = normalizeTracingItems(tracingItems, topic);

  const scenes = targets.slice(0, 6).map((item: any, index: number) => {
    const text = toText(item, resolveTopicLabel(topic));
    return {
      id: `write-scene-${index + 1}`,
      title: `描一描 ${text}`,
      narration: `沿着提示描一描“${text}”，描完整再进入下一项。`,
      onScreenText: `描一描 ${text}`,
      durationSec: 20,
      visual: {
        background: { type: 'indoor' },
        caption: writing?.goal ? toText(writing.goal) : `描一描 ${text}`,
        characters: [{ id: 'teacher', label: '老师' }],
        items: checklist.slice(0, 3).map((label: any, itemIndex: number) => ({
          id: `write-check-${itemIndex + 1}`,
          label: toText(label),
        })),
      },
      interaction: {
        type: 'trace_path',
        prompt: practiceTasks[index] ? toText(practiceTasks[index]) : `描好“${text}”`,
        targets: [
          {
            id: `trace-${index + 1}`,
            label: text,
            kind: 'glyph',
            text,
            fontSize: 200,
          },
        ],
        minCoverage: 0.9,
      },
    } satisfies LessonScene;
  });

  return {
    version: 1,
    stepType: 'write',
    mode: 'guided_trace',
    scenes,
    completionPolicy: {
      type: 'all_scenes',
      minCoverage: 0.9,
      passingScore: 80,
    },
  };
}

export function derivePracticeSceneDocument(
  activityType: ActivityType,
  activityData: ActivityData,
  topic: string,
): LessonSceneDocument {
  const label = resolveTopicLabel(topic);
  return {
    version: 1,
    stepType: 'practice',
    mode: 'activity_shell',
    scenes: [
      {
        id: 'practice-intro',
        title: `${label} 互动练习`,
        narration: `我们先看清楚练习规则，再开始动手挑战。`,
        onScreenText: `${label} 互动练习`,
        durationSec: 10,
        visual: {
          background: { type: 'indoor' },
          caption: toText(activityData?.title, `${label} 互动练习`),
          characters: [
            { id: 'teacher', label: '老师' },
            { id: 'child', label: '小朋友' },
          ],
          items: [
            { id: 'rule-1', label: '看提示' },
            { id: 'rule-2', label: '动动手' },
            { id: 'rule-3', label: '试一试' },
          ],
        },
      },
      {
        id: 'practice-activity',
        title: `开始${toText(activityData?.title, '互动练习')}`,
        narration: `现在轮到你来试一试，完成互动练习吧。`,
        onScreenText: '开始练习',
        durationSec: 20,
        visual: {
          background: { type: 'abstract' },
          caption: toText(activityData?.title, '互动练习'),
          effects: ['focus'],
        },
        interaction: {
          type: 'launch_activity',
          prompt: '开始互动练习',
          activityType,
          activityData,
        },
        fallbackActivity: {
          activityType,
          activityData,
        },
      },
      {
        id: 'practice-feedback',
        title: '练习反馈',
        narration: `做得很好，回顾一下刚才完成的练习重点吧。`,
        onScreenText: '练习完成',
        durationSec: 8,
        visual: {
          background: { type: 'day' },
          caption: '练习完成',
          effects: ['celebrate'],
        },
      },
    ],
    completionPolicy: { type: 'any_interaction', passingScore: 80 },
  };
}

// ─── 领域输出模块：drawing / roleplay / experiment ──────────────────────

export interface DrawingModuleData {
  title: string;
  prompt: string;
  reference?: string;
  suggestedColors: string[];
  minStrokes: number;
  checklist: string[];
}

export function sanitizeDrawingModule(raw: any, topic: string): DrawingModuleData {
  const label = resolveTopicLabel(topic);
  const prompt = toText(raw?.prompt || raw?.task || raw?.goal, `画一画你心中的${label}`);
  const checklist = toStringArray(raw?.checklist, 4);
  return {
    title: toText(raw?.title, `${label} 创意画`),
    prompt,
    reference: toText(raw?.reference || raw?.hint) || undefined,
    suggestedColors: sanitizeHexColors(raw?.suggestedColors),
    minStrokes: toSafeInt(raw?.minStrokes, 6, 1, 30),
    checklist: checklist.length > 0 ? checklist : [`画出了${label}的样子`, '用到了自己喜欢的颜色'],
  };
}

export interface RoleplayTurn {
  speaker: string;
  text: string;
  childLine: string;
  keywords: string[];
  options: string[];
}

export interface RoleplayModuleData {
  title: string;
  scenario: string;
  roles: Array<{ id: string; name: string }>;
  turns: RoleplayTurn[];
  minTurns: number;
}

export function buildFallbackRoleplayTurns(topic: string): RoleplayTurn[] {
  const label = resolveTopicLabel(topic);
  return [
    {
      speaker: '小伙伴',
      text: `你好！我们一起聊聊${label}吧！`,
      childLine: '你好！',
      keywords: ['你好'],
      options: ['你好！', '再听一次'],
    },
    {
      speaker: '小伙伴',
      text: `你最喜欢${label}的什么呀？`,
      childLine: `我最喜欢${label}啦！`,
      keywords: ['喜欢'],
      options: [`我最喜欢${label}啦！`, '再听一次'],
    },
    {
      speaker: '小伙伴',
      text: '和你聊天真开心，下次再一起玩！',
      childLine: '下次见！',
      keywords: ['再见', '下次'],
      options: ['下次见！', '再听一次'],
    },
  ];
}

export function sanitizeRoleplayModule(raw: any, topic: string): RoleplayModuleData {
  const label = resolveTopicLabel(topic);
  const roles = (Array.isArray(raw?.roles) ? raw.roles : [])
    .map((entry: any, index: number) => ({
      id: toText(entry?.id, `role-${index + 1}`),
      name: toText(entry?.name || entry?.label),
    }))
    .filter((entry: { name: string }) => entry.name)
    .slice(0, 4);

  const turns = (Array.isArray(raw?.turns) ? raw.turns : [])
    .map((entry: any): RoleplayTurn | null => {
      const text = toText(entry?.text || entry?.line);
      const childLine = toText(entry?.childLine || entry?.expectedResponse || entry?.reply);
      if (!text && !childLine) return null;
      const options = toStringArray(entry?.options, 4);
      return {
        speaker: toText(entry?.speaker, '小伙伴'),
        text: text || childLine,
        childLine: childLine || text,
        keywords: toStringArray(entry?.keywords, 6),
        options: options.length >= 2 ? options : [childLine || text, '再听一次'],
      };
    })
    .filter(Boolean)
    .slice(0, 8) as RoleplayTurn[];

  const finalTurns = turns.length > 0 ? turns : buildFallbackRoleplayTurns(label);
  return {
    title: toText(raw?.title, `${label} 情景表演`),
    scenario: toText(raw?.scenario || raw?.setting, `一起来演一演关于${label}的小故事`),
    roles: roles.length > 0 ? roles : [{ id: 'partner', name: '小伙伴' }],
    turns: finalTurns,
    minTurns: Math.min(finalTurns.length, toSafeInt(raw?.minTurns, 3, 1, 8)),
  };
}

export interface ExperimentStepData {
  instruction: string;
  action: string;
  targets: string[];
  /** Same-origin situation-picture URL per target (index-aligned, nullable). */
  targetImageUrls?: Array<string | null>;
  reveal: string;
  observe?: ExperimentObserve;
}

export interface ExperimentModuleData {
  title: string;
  question: string;
  materials: string[];
  /** Same-origin situation-picture URL per material (index-aligned, nullable). */
  materialImageUrls?: Array<string | null>;
  steps: ExperimentStepData[];
  conclusion: string;
}

/**
 * Build the lazy-generated situation-picture URL for an experiment label.
 *
 * Labels commonly read "棕熊卡片" — drawing that verbatim would produce a
 * picture of a *card*, not of a bear. Strip the trailing "卡片/卡/图/图片"
 * suffix so the endpoint receives the subject itself. The validation mirrors
 * GET /api/learning/activity-image/:subject (<= 12 chars, no paths or markup).
 */
export function toActivityImageUrl(label: unknown): string | null {
  const raw = typeof label === 'string' ? label.trim() : '';
  if (!raw) return null;
  const subject = raw.replace(/(?:卡片|图片|插画|卡|图)$/u, '').trim();
  if (!subject || subject.length > 12 || /[\\/\x00-\x1f<>]/.test(subject)) return null;
  return `/api/learning/activity-image/${encodeURIComponent(subject)}`;
}

export function sanitizeExperimentModule(raw: any, topic: string): ExperimentModuleData {
  const label = resolveTopicLabel(topic);
  const steps = (Array.isArray(raw?.steps) ? raw.steps : [])
    .map((entry: any, _index: number): ExperimentStepData | null => {
      const instruction = toText(entry?.instruction || entry?.text || entry?.prompt);
      if (!instruction) return null;
      const targets = toStringArray(entry?.targets, 6);
      const finalTargets = targets.length > 0 ? targets : ['试一试'];
      return {
        instruction,
        action: toText(entry?.action, 'tap_target'),
        targets: finalTargets,
        targetImageUrls: finalTargets.map((target) => toActivityImageUrl(target)),
        reveal: toText(entry?.reveal || entry?.result, '仔细看看发生了什么变化'),
        observe: sanitizeObserve(entry?.observe),
      };
    })
    .filter(Boolean)
    .slice(0, 6) as ExperimentStepData[];

  const finalSteps =
    steps.length > 0
      ? steps
      : [
          {
            instruction: `点一点，看看${label}会发生什么`,
            action: 'tap_target',
            targets: [label],
            targetImageUrls: [toActivityImageUrl(label)],
            reveal: `${label}真有趣，你发现了吗？`,
            observe: {
              question: '你看到了什么？',
              options: ['有新发现', '没有变化'],
              correctIndex: 0,
            },
          },
        ];

  const materials = toStringArray(raw?.materials, 6);

  return {
    title: toText(raw?.title, `${label} 小实验`),
    question: toText(raw?.question, `关于${label}，你想知道什么？`),
    materials,
    materialImageUrls: materials.map((material) => toActivityImageUrl(material)),
    steps: finalSteps,
    conclusion: toText(raw?.conclusion, `今天我们通过小实验发现了${label}的秘密`),
  };
}

export function deriveDrawingSceneDocument(
  drawing: DrawingModuleData,
  topic: string,
): LessonSceneDocument {
  return {
    version: 1,
    stepType: 'draw',
    mode: 'free_draw',
    scenes: [
      {
        id: 'draw-intro',
        title: drawing.title,
        narration: drawing.prompt,
        onScreenText: drawing.title,
        durationSec: 10,
        visual: {
          background: { type: 'indoor' },
          caption: drawing.reference || drawing.prompt,
          characters: [{ id: 'teacher', label: '老师' }],
        },
      },
      {
        id: 'draw-canvas',
        title: `画一画${resolveTopicLabel(topic)}`,
        narration: '拿起画笔，画出你自己的想法吧。',
        onScreenText: drawing.prompt,
        durationSec: 60,
        visual: {
          background: { type: 'abstract' },
          caption: drawing.prompt,
          effects: ['focus'],
        },
        interaction: {
          type: 'free_draw',
          prompt: drawing.prompt,
          suggestedColors: drawing.suggestedColors,
          minStrokes: drawing.minStrokes,
        },
      },
      {
        id: 'draw-share',
        title: '欣赏作品',
        narration: '画得真棒！看看自己的作品，说说画了什么。',
        onScreenText: '我的作品',
        durationSec: 10,
        visual: {
          background: { type: 'day' },
          caption: '我的作品',
          effects: ['celebrate'],
          items: drawing.checklist.slice(0, 3).map((label, index) => ({
            id: `draw-check-${index + 1}`,
            label,
          })),
        },
      },
    ],
    completionPolicy: { type: 'any_interaction', passingScore: 80 },
  };
}

export function deriveRoleplaySceneDocument(
  roleplay: RoleplayModuleData,
  topic: string,
): LessonSceneDocument {
  const turnScenes = roleplay.turns.slice(0, 8).map((turn, index) => ({
    id: `roleplay-turn-${index + 1}`,
    title: `${turn.speaker}说话`,
    narration: turn.text,
    onScreenText: turn.text,
    durationSec: 15,
    visual: {
      background: { type: 'indoor' as const },
      caption: roleplay.scenario,
      characters: roleplay.roles.slice(0, 3).map((role) => ({
        id: role.id,
        label: role.name,
      })),
    },
    interaction: {
      type: 'dialogue_turn' as const,
      prompt: `轮到你啦：${turn.childLine}`,
      speaker: turn.speaker,
      text: turn.text,
      childLine: turn.childLine,
      keywords: turn.keywords,
      options: turn.options,
    },
  }));

  return {
    version: 1,
    stepType: 'roleplay',
    mode: 'dialogue',
    scenes: [
      {
        id: 'roleplay-intro',
        title: roleplay.title,
        narration: roleplay.scenario,
        onScreenText: roleplay.scenario,
        durationSec: 10,
        visual: {
          background: { type: 'indoor' },
          caption: roleplay.scenario,
          characters: roleplay.roles.slice(0, 3).map((role) => ({
            id: role.id,
            label: role.name,
          })),
        },
      },
      ...turnScenes,
      {
        id: 'roleplay-outro',
        title: '表演结束',
        narration: `演得真好！${resolveTopicLabel(topic)}的小故事演完啦。`,
        onScreenText: '表演结束',
        durationSec: 8,
        visual: {
          background: { type: 'day' },
          caption: '表演结束',
          effects: ['celebrate'],
        },
      },
    ],
    completionPolicy: { type: 'any_interaction', passingScore: 80 },
  };
}

export function deriveExperimentSceneDocument(
  experiment: ExperimentModuleData,
  _topic: string,
): LessonSceneDocument {
  const stepScenes = experiment.steps.slice(0, 6).map((step, index) => ({
    id: `experiment-step-${index + 1}`,
    title: `第 ${index + 1} 步`,
    narration: step.instruction,
    onScreenText: step.instruction,
    durationSec: 20,
    visual: {
      background: { type: 'indoor' as const },
      caption: experiment.question,
      items: step.targets.slice(0, 4).map((label, itemIndex) => ({
        id: `exp-target-${index + 1}-${itemIndex + 1}`,
        label,
      })),
    },
    interaction: {
      type: 'experiment_step' as const,
      prompt: step.instruction,
      instruction: step.instruction,
      action: step.action,
      targets: step.targets,
      reveal: step.reveal,
      observe: step.observe,
    },
  }));

  return {
    version: 1,
    stepType: 'experiment',
    mode: 'simulation',
    scenes: [
      {
        id: 'experiment-intro',
        title: experiment.title,
        narration: experiment.question,
        onScreenText: experiment.question,
        durationSec: 10,
        visual: {
          background: { type: 'indoor' },
          caption: experiment.question,
          items: experiment.materials.slice(0, 4).map((label, index) => ({
            id: `exp-material-${index + 1}`,
            label,
          })),
        },
      },
      ...stepScenes,
      {
        id: 'experiment-conclusion',
        title: '实验发现',
        narration: experiment.conclusion,
        onScreenText: experiment.conclusion,
        durationSec: 10,
        visual: {
          background: { type: 'day' },
          caption: experiment.conclusion,
          effects: ['celebrate'],
        },
      },
    ],
    completionPolicy: { type: 'any_interaction', passingScore: 80 },
  };
}
