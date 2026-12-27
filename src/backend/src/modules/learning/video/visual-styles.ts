/**
 * 儿童向视觉风格规格：素材生成（LLM 现画 SVG / 文生图 / vision 验收）与
 * 场景契约 `styleId` 的唯一真源。
 *
 * 为什么单独成表：风格差异只该体现在"画成什么样"的提示词与缓存维度上，
 * 不应该散落在 asset-gen 的多个提示词字符串里，更不能影响安全区、字幕可读性
 * 和镜头幅度——那些是渲染层与时间轴的约束，与风格无关。
 *
 * 兼容边界：默认风格 `flat-outline` 的提示词文案与改造前逐字一致，缓存键
 * 也沿用旧公式（`subject-icon:${STYLE_VERSION}:${subject}`）；只有声明了
 * 非默认风格时才在缓存键里加入风格 id 与版本。未声明风格时输出不变。
 */

export const VISUAL_STYLE_IDS = ['flat-outline', 'crayon-story', 'paper-cut'] as const;
export type VisualStyleId = (typeof VISUAL_STYLE_IDS)[number];

/** 风格规格结构的版本：改字段语义时 +1 */
export const VISUAL_STYLE_VERSION = 'visual-style-v1';

export const DEFAULT_VISUAL_STYLE_ID: VisualStyleId = 'flat-outline';

export type VisualStyleSpec = {
  id: VisualStyleId;
  /** 单个风格的版本：改该风格的提示词/约束时 +1，只让该风格的缓存失效 */
  version: string;
  label: string;
  /** 层1 SVG 绘制提示词的首句（含主体） */
  svgIntro: (subject: string) => string;
  /** 层1 SVG 绘制提示词的风格约束行（画风、线条、配色上限） */
  svgStyleLine: string;
  /** 层2 文生图提示词的首句（含主体） */
  imageIntro: (subject: string) => string;
  /** 层2 文生图提示词的风格描述（不含背景与禁项） */
  imageStyleLine: string;
  /** vision 验收提示词里的风格判定句（含"不是照片/3D"） */
  visionStyleRule: string;
};

export const VISUAL_STYLES: Readonly<Record<VisualStyleId, VisualStyleSpec>> = {
  'flat-outline': {
    id: 'flat-outline',
    version: 'v1',
    label: '扁平描边',
    svgIntro: (subject) => `为「${subject}」画一个单独的扁平矢量儿童插画图标。`,
    svgStyleLine: '扁平儿童插画风格：粗深色轮廓、圆润造型、纯色填充，颜色 ≤ 6 种',
    imageIntro: (subject) =>
      `Flat vector children's illustration of ${subject}, for a preschool educational video.`,
    imageStyleLine:
      'Simple rounded shapes, bold dark outlines, solid bright colors (max 6), single centered subject',
    visionStyleRule: '扁平矢量儿童插画风格（不是照片/3D）',
  },
  'crayon-story': {
    id: 'crayon-story',
    version: 'v1',
    label: '蜡笔绘本',
    svgIntro: (subject) => `为「${subject}」画一个单独的蜡笔绘本风儿童插画图标。`,
    svgStyleLine:
      '蜡笔绘本风格：暖色系纯色块、略带手绘感的粗轮廓、圆润造型，可用同色系叠层表现蜡笔笔触，颜色 ≤ 8 种',
    imageIntro: (subject) =>
      `Crayon storybook children's illustration of ${subject}, for a preschool educational video.`,
    imageStyleLine:
      'Soft hand-drawn crayon texture, warm rounded shapes, thick slightly wobbly dark outlines, layered solid colors (max 8), single centered subject',
    visionStyleRule: '蜡笔绘本儿童插画风格（不是照片/3D）',
  },
  'paper-cut': {
    id: 'paper-cut',
    version: 'v1',
    label: '剪纸拼贴',
    svgIntro: (subject) => `为「${subject}」画一个单独的剪纸拼贴风儿童插画图标。`,
    svgStyleLine:
      '剪纸拼贴风格：分层纸片色块、清晰剪影轮廓、圆润造型，用纯色错层表现纸片叠放，颜色 ≤ 6 种',
    imageIntro: (subject) =>
      `Layered paper-cut collage illustration of ${subject}, for a preschool educational video.`,
    imageStyleLine:
      'Cut-paper silhouettes with clean rounded edges, flat layered solid colors (max 6), subtle offset shadow via darker flat shapes, single centered subject',
    visionStyleRule: '剪纸拼贴儿童插画风格（不是照片/3D）',
  },
};

export function isVisualStyleId(value: unknown): value is VisualStyleId {
  return typeof value === 'string' && (VISUAL_STYLE_IDS as readonly string[]).includes(value);
}

/** 归一化声明值：非法/空返回 null（调用方决定报错还是回退默认） */
export function normalizeVisualStyleId(value: unknown): VisualStyleId | null {
  const id = String(value ?? '')
    .trim()
    .toLowerCase();
  return isVisualStyleId(id) ? id : null;
}

/** 取风格规格；未声明或非法值回退默认风格（契约层已先行拦截并记 problem） */
export function resolveVisualStyle(value?: string | null): VisualStyleSpec {
  const id = normalizeVisualStyleId(value);
  return VISUAL_STYLES[id ?? DEFAULT_VISUAL_STYLE_ID];
}
