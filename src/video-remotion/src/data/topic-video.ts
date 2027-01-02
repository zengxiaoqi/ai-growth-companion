export type AnimationTemplateId =
  | 'language.character-stroke'
  | 'language.word-reveal'
  | 'language.story-scene'
  | 'language.whiteboard-story'
  | 'math.counting-objects'
  | 'math.shape-builder'
  | 'math.number-line'
  | 'math.abacus'
  | 'math.whiteboard-explain'
  | 'science.water-cycle'
  | 'science.day-night-cycle'
  | 'science.plant-growth'
  | 'science.seasons-cycle'
  | 'science.rainbow'
  | 'science.light-refraction'
  | 'science.concept-card'
  | 'science.whiteboard-process'
  | 'art.color-mixing'
  | 'art.drawing-steps'
  | 'art.explanation-card'
  | 'art.whiteboard-demo'
  | 'social.emotion-faces'
  | 'social.daily-routine'
  | 'action.show'
  | 'action.compare'
  | 'action.count'
  | 'action.classify'
  | 'action.steps'
  | 'action.cause-effect'
  | 'action.change'
  | 'action.quiz'
  | 'action.recap'
  | 'action.track';

export type AnimationTemplateData = {
  id: AnimationTemplateId;
  params: Record<string, any>;
};

export type SlideLayout = "hero" | "grid" | "list";

export type WhiteboardRect = { x: number; y: number; width: number; height: number };

export type ResolvedWhiteboardRegion = {
  id: string;
  label?: string;
  sequence: number;
  narrativeRole?: string;
  subtitle?: string;
  region: WhiteboardRect;
  startMs?: number;
  durationMs?: number;
  protectedRegions?: WhiteboardRect[];
  cueIndex?: number;
  reveal?: {
    direction?: 'left_to_right' | 'right_to_left' | 'top_to_bottom' | 'bottom_to_top';
    maskPaddingPx?: number;
    protectedRegions?: WhiteboardRect[];
  };
  startFrame: number;
  durationFrames: number;
  inkFrames: number;
  colorFrames: number;
};

export type ResolvedWhiteboardConfig = {
  sourceImage: string;
  paper: string;
  inkPath: 'grid';
  colorFill: 'contour-wipe' | 'brush';
  canvas: { width: number; height: number };
  regions: ResolvedWhiteboardRegion[];
  timingSource: 'subtitlePages' | 'authored' | 'estimated';
};

export type SubtitlePageCue = { tokens: string[]; starts: number[] };

export type SlideItem = {
  emoji?: string;
  assetSrc?: string;
  label: string;
};

export type SceneVisual = {
  /** Scene background type: day, night, indoor, spring, summer, autumn, winter */
  bgType?: string;
  /** Scene caption / on-screen text */
  caption?: string;
  /** Named characters in the scene (e.g. ["老师", "小朋友"]) */
  characters?: string[];
  /** Named items/objects in the scene (e.g. ["太阳", "花", "树叶"]) */
  items?: string[];
  /** Visual mood / atmosphere for rendering hints */
  mood?: 'playful' | 'calm' | 'exciting' | 'mysterious' | 'warm';
};

/** v2 场景契约在渲染端读取的最小结构（由 AnimatedSceneRouter 按能力传入） */
export type TeachingContract = {
  setting?: { timeOfDay: 'day' | 'dusk' | 'night' };
  props?: Array<{
    id: string;
    label: string;
    place?: 'hand' | 'floor' | 'worn' | 'on' | 'in';
    anchor?: string;
    affords?: 'surface' | 'container' | 'canopy' | 'page' | '@sky';
    count?: number;
    parts?: number;
    state?:
      | { kind: 'split'; pieces: number; from?: number }
      | { kind: 'open'; shows: string; from?: number }
      | { kind: 'empty' | 'full'; contents: string; from?: number };
  }>;
  track?: {
    cells: string[];
    runner?: string;
    path?: number[];
    highlight?: number[];
    quote?: string;
  };
};

export type BlenderFrameSequence = {
  /** public/ 下的相对目录，例如 blender/task-12-... */
  dir: string;
  frameCount: number;
  framePattern?: string;
  fps?: number;
  templateId?: string;
  jobId?: string;
  sequenceSha256?: string;
};

export type TeachingSlide = {
  backgroundAssetSrc?: string;
  overlayAssetSrc?: string[];
  /** 按角色身份解析的素材；包含生成图或明确标注缺图的占位，不按位置猜主角。 */
  characterAssets?: Record<string, string>;
  /**
   * 主体运动方式显式提示（fly/swim/crawl/hop/morph/erupt/float）。
   * 缺省时连续模式按主体标签+标题/旁白语境通用解析（subject-motion.ts），
   * 不按主题硬编码；后端只在确知时下发。
   */
  subjectMotion?: string;
  title: string;
  emoji?: string;
  subtitle?: string;
  bgColor: string;
  accentColor: string;
  layout: SlideLayout;
  items?: SlideItem[];
  narration: string;
  narrationSrc?: string;
  durationFrames?: number;
  subtitlePages?: SubtitlePageCue[];
  whiteboardAsset?: string;
  whiteboard?: ResolvedWhiteboardConfig;
  animationTemplate?: AnimationTemplateData;
  /** v2 契约；只有声明了能力且能兑现的渲染组件会收到 */
  contract?: TeachingContract;
  /** Rich visual scene description for SVG-based rendering */
  visual?: SceneVisual;
  /** Blender 预渲染好的序列帧；存在时本幕由 BlenderFrameScene 合成 */
  blenderFrames?: BlenderFrameSequence;
};

/**
 * 渲染模式：
 * - 'slides'：旧页模型（TransitionSeries 页间转场 + 标题/字幕条），回退用；
 * - 'continuous'：镜头制连续模式（硬切、2–4 秒/镜、运镜+环境动态、浮动字幕）。
 * 缺省按 'slides' 处理以保持直接传 props 的旧调用不变；后端默认下发
 * 'continuous'，可用 env VIDEO_RENDER_MODE=slides 回退。
 */
export type RenderMode = 'slides' | 'continuous';

export type TeachingVideoData = {
  title: string;
  subtitle: string;
  introBg: string;
  outroBg: string;
  slides: TeachingSlide[];
  renderMode?: RenderMode;
};

export const DEFAULT_SLIDE_DURATION = 180; // 6s per slide @30fps
export const GENERIC_INTRO_DURATION = 90; // 3s
export const GENERIC_OUTRO_DURATION = 90; // 3s
export const GENERIC_TRANSITION_DURATION = 12; // 0.4s
/** 连续模式片头/片尾：1.5s 电影化叠字，无标题页、无转场重叠。 */
export const CONTINUOUS_INTRO_DURATION = 45;
export const CONTINUOUS_OUTRO_DURATION = 45;

export const DEFAULT_TOPIC_VIDEO: TeachingVideoData = {
  title: "认识动物",
  subtitle: "3-6岁启蒙课程",
  introBg: "#667EEA",
  outroBg: "#F093FB",
  slides: [
    {
      title: "小猫",
      emoji: "🐱",
      subtitle: "可爱的宠物",
      bgColor: "#FFF5F5",
      accentColor: "#FF6B6B",
      layout: "hero",
      items: [{ emoji: "🐾", label: "爪子" }, { emoji: "🐟", label: "爱吃鱼" }],
      narration: "这是小猫，小猫喜欢吃鱼",
      visual: { bgType: "day", caption: "小猫", characters: ["小猫", "老师"], items: ["鱼", "毛线球"], mood: "playful" },
      animationTemplate: { id: "language.story-scene", params: { bgType: "day", characters: ["小猫", "老师"], items: ["鱼"] } },
    },
    {
      title: "小狗",
      emoji: "🐶",
      subtitle: "忠诚的朋友",
      bgColor: "#FFFBEB",
      accentColor: "#FFD93D",
      layout: "hero",
      items: [{ emoji: "🦴", label: "爱啃骨头" }, { emoji: "🎾", label: "爱玩球" }],
      narration: "这是小狗，小狗汪汪叫",
      visual: { bgType: "day", caption: "小狗", characters: ["小狗", "老师"], items: ["骨头", "球"], mood: "playful" },
      animationTemplate: { id: "language.story-scene", params: { bgType: "day", characters: ["小狗", "老师"], items: ["骨头"] } },
    },
    {
      title: "小鸟",
      emoji: "🐦",
      subtitle: "天空的歌手",
      bgColor: "#EBF5FF",
      accentColor: "#4D96FF",
      layout: "hero",
      items: [{ emoji: "🌿", label: "住在树上" }, { emoji: "🐛", label: "爱吃虫子" }],
      narration: "这是小鸟，小鸟会唱歌",
      visual: { bgType: "day", caption: "小鸟", characters: ["小鸟", "老师"], items: ["树", "虫子"], mood: "calm" },
      animationTemplate: { id: "language.story-scene", params: { bgType: "day", characters: ["小鸟", "老师"], items: ["树"] } },
    },
    {
      title: "小鱼",
      emoji: "🐟",
      subtitle: "水中的精灵",
      bgColor: "#E8F8FF",
      accentColor: "#00B4D8",
      layout: "hero",
      items: [{ emoji: "🌊", label: "住在水里" }, { emoji: "💨", label: "游得很快" }],
      narration: "这是小鱼，小鱼住在水里",
      visual: { bgType: "day", caption: "小鱼", characters: ["小鱼", "老师"], items: ["水", "水草"], mood: "calm" },
      animationTemplate: { id: "science.water-cycle", params: { speed: 1, showLabels: true } },
    },
    {
      title: "蝴蝶",
      emoji: "🦋",
      subtitle: "花间的舞者",
      bgColor: "#F8F0FF",
      accentColor: "#9B59B6",
      layout: "hero",
      items: [{ emoji: "🌸", label: "喜欢花" }, { emoji: "🎨", label: "翅膀很美" }],
      narration: "这是蝴蝶，蝴蝶翅膀很美丽",
      visual: { bgType: "spring", caption: "蝴蝶", characters: ["蝴蝶", "老师"], items: ["花", "翅膀"], mood: "exciting" },
      animationTemplate: { id: "science.plant-growth", params: { plantType: "flower", stages: 4 } },
    },
  ],
};
