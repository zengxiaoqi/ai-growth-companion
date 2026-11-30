/**
 * Shared animation template definitions.
 * Used by backend for LLM prompt generation and validation.
 * Must stay in sync with frontend registry.
 */

import {
  ACTION_MODES,
  actionTemplateId,
  type ActionMode,
} from '../modules/learning/video/stage-pure/action-params';
import { capabilityOf } from '../modules/learning/video/stage-pure/contract-capabilities';

export interface AnimationTemplateSummary {
  id: string;
  domain: string;
  description: string;
  engine: 'p5' | 'three' | 'remotion';
  ageGroups: ('3-4' | '5-6' | 'all')[];
  params: { name: string; type: string; required: boolean; label: string }[];
}

export const ANIMATION_TEMPLATES: AnimationTemplateSummary[] = [
  {
    id: 'language.character-stroke',
    domain: 'language',
    description: '汉字笔画动画，逐笔显示汉字书写过程',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'character',
        type: 'string',
        required: true,
        label: '要演示的汉字',
      },
      {
        name: 'strokeColor',
        type: 'color',
        required: false,
        label: '笔画颜色',
      },
      {
        name: 'showGrid',
        type: 'boolean',
        required: false,
        label: '显示田字格',
      },
    ],
  },
  {
    id: 'language.word-reveal',
    domain: 'language',
    description: '词语揭示动画，逐字出现并高亮显示',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'words',
        type: 'string[]',
        required: true,
        label: '要展示的词语列表',
      },
      {
        name: 'revealSpeed',
        type: 'number',
        required: false,
        label: '每个字出现间隔(毫秒)',
      },
      {
        name: 'highlightColor',
        type: 'color',
        required: false,
        label: '高亮颜色',
      },
    ],
  },
  {
    id: 'language.story-scene',
    domain: 'language',
    description: '故事场景动画，简单背景加角色移动',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'bgType',
        type: 'string',
        required: false,
        label: '背景类型(day/night/indoor)',
      },
      {
        name: 'characters',
        type: 'string[]',
        required: false,
        label: '角色名称列表',
      },
      {
        name: 'items',
        type: 'string[]',
        required: false,
        label: '场景物品列表',
      },
    ],
  },
  {
    id: 'language.whiteboard-story',
    domain: 'language',
    description: '白板手绘故事，按叙事顺序逐区落墨、添彩，末帧展示完整画面',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'sourceImage',
        type: 'string',
        required: true,
        label: '无文字完整彩图，public/uploads 或 Remotion public 下的 PNG/JPEG 路径',
      },
      {
        name: 'canvas',
        type: 'object',
        required: true,
        label: '原图像素尺寸，例如 {width:1536,height:864}',
      },
      {
        name: 'regions',
        type: 'object[]',
        required: true,
        label: '1–8 个叙事分区，含 id、sequence、region，可附 subtitle/startMs/durationMs/protectedRegions',
      },
      {
        name: 'paper',
        type: 'color',
        required: false,
        label: '纸底颜色，默认 #F6F1E3',
      },
      {
        name: 'colorFill',
        type: 'string',
        required: false,
        label: '上色方式 contour-wipe 或 brush',
      },
    ],
  },
  {
    id: 'math.counting-objects',
    domain: 'math',
    description: '物体计数动画，逐个出现并显示数字计数',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'objectType',
        type: 'string',
        required: false,
        label: '物体类型(apple/star/ball/heart)',
      },
      {
        name: 'targetCount',
        type: 'number',
        required: true,
        label: '目标数量',
      },
      {
        name: 'objectColor',
        type: 'color',
        required: false,
        label: '物体颜色',
      },
    ],
  },
  {
    id: 'math.shape-builder',
    domain: 'math',
    description: '图形拼搭动画，几何图形组合变换',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'shapes',
        type: 'string[]',
        required: false,
        label: '形状列表(circle/square/triangle)',
      },
      {
        name: 'buildOrder',
        type: 'number[]',
        required: false,
        label: '构建顺序',
      },
      {
        name: 'shapeColors',
        type: 'string[]',
        required: false,
        label: '形状颜色列表',
      },
    ],
  },
  {
    id: 'math.number-line',
    domain: 'math',
    description: '数字线动画，标尺上跳跃标记数字',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'startNum', type: 'number', required: false, label: '起始数字' },
      { name: 'endNum', type: 'number', required: false, label: '结束数字' },
      {
        name: 'highlightNum',
        type: 'number',
        required: false,
        label: '高亮数字',
      },
      {
        name: 'hopSequence',
        type: 'number[]',
        required: false,
        label: '跳跃序列',
      },
    ],
  },
  {
    id: 'math.abacus',
    domain: 'math',
    description: '算盘动画，珠子上下移动演示计数',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'rows', type: 'number', required: false, label: '算盘行数' },
      {
        name: 'values',
        type: 'number[]',
        required: false,
        label: '每行目标数量',
      },
      {
        name: 'showNumbers',
        type: 'boolean',
        required: false,
        label: '显示数字标签',
      },
    ],
  },
  {
    id: 'math.whiteboard-explain',
    domain: 'math',
    description: '数学白板讲解，用摆一摆、画一画和说一说展示数量、图形与算式',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'subject', type: 'string', required: false, label: '讲解主题' },
      {
        name: 'kind',
        type: 'string',
        required: false,
        label: '类型(counting/shapes/number-line/arithmetic/comparison)',
      },
      { name: 'steps', type: 'string[]', required: false, label: '四步讲解提示' },
      { name: 'count', type: 'number', required: false, label: '计数数量' },
      { name: 'left', type: 'number', required: false, label: '左边数量' },
      { name: 'right', type: 'number', required: false, label: '右边数量' },
      {
        name: 'operation',
        type: 'string',
        required: false,
        label: '算式类型(addition/subtraction)',
      },
      { name: 'start', type: 'number', required: false, label: '数轴起点' },
      { name: 'end', type: 'number', required: false, label: '数轴终点' },
      { name: 'colors', type: 'string[]', required: false, label: '画笔颜色' },
      { name: 'lineColor', type: 'color', required: false, label: '线条颜色' },
      { name: 'paper', type: 'color', required: false, label: '白板底色' },
    ],
  },
  {
    id: 'science.water-cycle',
    domain: 'science',
    description: '水循环动画，展示蒸发、凝结、降雨过程',
    engine: 'p5',
    ageGroups: ['5-6'],
    params: [
      { name: 'speed', type: 'number', required: false, label: '动画速度' },
      {
        name: 'showLabels',
        type: 'boolean',
        required: false,
        label: '显示标签',
      },
    ],
  },
  {
    id: 'science.day-night-cycle',
    domain: 'science',
    description: '日夜交替动画，3D地球自转展示白天黑夜',
    engine: 'three',
    ageGroups: ['5-6'],
    params: [
      {
        name: 'rotationSpeed',
        type: 'number',
        required: false,
        label: '旋转速度',
      },
      {
        name: 'showLabels',
        type: 'boolean',
        required: false,
        label: '显示标签',
      },
    ],
  },
  {
    id: 'science.plant-growth',
    domain: 'science',
    description: '植物生长动画，从种子到开花的完整过程',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'plantType',
        type: 'string',
        required: false,
        label: '植物类型(flower/tree/vegetable)',
      },
      { name: 'stages', type: 'number', required: false, label: '生长阶段数' },
    ],
  },
  {
    id: 'science.seasons-cycle',
    domain: 'science',
    description: '四季变化动画，同一场景展示春夏秋冬的不同景象',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'seasonNames',
        type: 'string[]',
        required: false,
        label: '季节名称列表',
      },
      {
        name: 'focusSeason',
        type: 'number',
        required: false,
        label: '聚焦的季节序号',
      },
      {
        name: 'showLabels',
        type: 'boolean',
        required: false,
        label: '显示季节标签',
      },
    ],
  },
  {
    id: 'science.rainbow',
    domain: 'science',
    description: '彩虹动画，七色弧逐色展开，可高亮外圈/内圈并标注颜色顺序',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'highlightRing',
        type: 'string',
        required: false,
        label: '高亮圈层(outer/inner/none)',
      },
      {
        name: 'showLabels',
        type: 'boolean',
        required: false,
        label: '显示颜色标签',
      },
    ],
  },
  {
    id: 'science.light-refraction',
    domain: 'science',
    description: '光的折射动画，阳光穿过小水珠分散成七色光',
    engine: 'p5',
    ageGroups: ['5-6'],
    params: [
      { name: 'speed', type: 'number', required: false, label: '动画速度' },
      {
        name: 'showLabels',
        type: 'boolean',
        required: false,
        label: '显示标签',
      },
    ],
  },
  {
    id: 'science.concept-card',
    domain: 'science',
    description: '科学概念卡，以学科矢量图示和观察、实验、回顾提示衔接白板示范',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'subject', type: 'string', required: false, label: '探索主题' },
      { name: 'kind', type: 'string', required: false, label: '科学现象类型' },
      { name: 'mode', type: 'string', required: false, label: '观察/实验/回顾模式' },
      { name: 'steps', type: 'string[]', required: false, label: '探索提示' },
      { name: 'paper', type: 'color', required: false, label: '卡片底色' },
    ],
  },
  {
    id: 'science.whiteboard-process',
    domain: 'science',
    description: '科学过程白板，按观察、实验、发现和解释分步展示科学现象',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'subject', type: 'string', required: false, label: '探索主题' },
      {
        name: 'kind',
        type: 'string',
        required: false,
        label: '类型(water-cycle/plant-growth/day-night/seasons/rainbow/magnet/states/process)',
      },
      { name: 'steps', type: 'string[]', required: false, label: '四步探索提示' },
      { name: 'colors', type: 'string[]', required: false, label: '画笔颜色' },
      { name: 'lineColor', type: 'color', required: false, label: '线条颜色' },
      { name: 'paper', type: 'color', required: false, label: '白板底色' },
    ],
  },
  {
    id: 'art.color-mixing',
    domain: 'art',
    description: '颜色混合动画，两种颜色混合展示结果',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'color1', type: 'color', required: false, label: '颜色1' },
      { name: 'color2', type: 'color', required: false, label: '颜色2' },
      {
        name: 'resultLabel',
        type: 'string',
        required: false,
        label: '结果颜色名称',
      },
    ],
  },
  {
    id: 'art.drawing-steps',
    domain: 'art',
    description: '分步绘画动画，一笔一笔教学简笔画',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'steps',
        type: 'string[]',
        required: false,
        label: '绘画步骤(形状列表)',
      },
      { name: 'lineColor', type: 'color', required: false, label: '线条颜色' },
    ],
  },
  {
    id: 'art.explanation-card',
    domain: 'art',
    description: '美术静态讲解卡，展示角色、绘画步骤和完整示例，不进行逐笔演示',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'steps', type: 'string[]', required: false, label: '静态绘画步骤' },
      { name: 'characters', type: 'string[]', required: false, label: '讲解角色' },
    ],
  },
  {
    id: 'art.whiteboard-demo',
    domain: 'art',
    description: '美术白板示范，按主题逐笔绘制并展示静态讲解后的完整作品',
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [
      { name: 'subject', type: 'string', required: false, label: '示范主题' },
      {
        name: 'drawingKind',
        type: 'string',
        required: false,
        label: '绘画类型(rainbow/flower/house/tree/fish/cat/sun/butterfly/generic)',
      },
      { name: 'steps', type: 'string[]', required: false, label: '四步绘画提示' },
      { name: 'colors', type: 'string[]', required: false, label: '画笔颜色' },
      { name: 'lineColor', type: 'color', required: false, label: '线条颜色' },
      { name: 'paper', type: 'color', required: false, label: '白板底色' },
    ],
  },
  {
    id: 'social.emotion-faces',
    domain: 'social',
    description: '表情变化动画，展示喜怒哀乐不同表情',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'emotions',
        type: 'string[]',
        required: false,
        label: '表情序列(happy/sad/angry/surprised)',
      },
      {
        name: 'transitionSpeed',
        type: 'number',
        required: false,
        label: '切换速度',
      },
    ],
  },
  {
    id: 'social.daily-routine',
    domain: 'social',
    description: '日常作息动画，时间线展示一天的活动',
    engine: 'p5',
    ageGroups: ['3-4', '5-6'],
    params: [
      {
        name: 'activities',
        type: 'string[]',
        required: false,
        label: '活动名称列表',
      },
      {
        name: 'highlightIndex',
        type: 'number',
        required: false,
        label: '当前高亮的活动索引',
      },
    ],
  },
];

/**
 * 通用教学动作模板（action.*）：按"教学动作"而不是"主题"划分，任何主题都能套用。
 * 渲染在 video-remotion 的 ActionScene（2.5D 视差背景 + 弹入主体 + 逐字字幕）。
 * 参数契约的唯一来源是 video-remotion/src/stage/action-params.ts，
 * 这里只负责向 LLM 描述"什么时候用、要给哪些参数"。
 */
const ACTION_COMMON_PARAMS: AnimationTemplateSummary['params'] = [
  {
    name: 'theme',
    type: 'string',
    required: false,
    label: '背景主题(meadow草地/forest森林/indoor室内/seaside海边/night夜晚/classroom教室/plain素色)',
  },
  {
    name: 'camera',
    type: 'string',
    required: false,
    label: '镜头(static/push-in/pull-out/pan-left/pan-right/drift)',
  },
];

const ACTION_TEMPLATE_DOCS: Record<
  ActionMode,
  { description: string; params: AnimationTemplateSummary['params'] }
> = {
  show: {
    description:
      '【展示】认识一个具体事物：主体居中放大，周围逐条标出特征。适合"这是什么、有什么特点"',
    params: [
      { name: 'subjects', type: 'object[]', required: true, label: '主体 [{name,emoji}]，取第 1 个' },
      { name: 'features', type: 'string[]', required: false, label: '特征标注(≤4条，每条≤12字)' },
    ],
  },
  compare: {
    description: '【对比】两个事物并排比较大小、多少、长短等。适合"谁大谁小、有什么不同"',
    params: [
      { name: 'subjects', type: 'object[]', required: true, label: '恰好 2 个主体 [{name,emoji}]' },
      { name: 'sizes', type: 'number[]', required: false, label: '左右相对大小，如 [1.3,0.7]' },
      { name: 'rows', type: 'object[]', required: false, label: '对比行(≤3) [{label,left,right}]' },
    ],
  },
  count: {
    description: '【数数】同一种事物逐个出现并计数，最后给出总数。适合"数一数有几个"',
    params: [
      { name: 'subjects', type: 'object[]', required: true, label: '被数的事物 [{name,emoji}]，取第 1 个' },
      { name: 'count', type: 'number', required: true, label: '数量 1-10' },
      { name: 'unit', type: 'string', required: false, label: '量词(个/只/朵…)' },
    ],
  },
  classify: {
    description: '【分类】把事物按类别分进两个篮子。适合"哪些是水果、哪些是动物"',
    params: [
      {
        name: 'groups',
        type: 'object[]',
        required: true,
        label: '恰好 2 组 [{label,items:[{name,emoji}]}]，每组 1-3 个',
      },
    ],
  },
  steps: {
    description: '【步骤】按顺序展示做事的步骤（2-5 步）。适合"怎么做、先做什么后做什么"',
    params: [
      { name: 'steps', type: 'object[]', required: true, label: '步骤 [{text,emoji}]，text≤18字' },
    ],
  },
  'cause-effect': {
    description: '【因果】一个原因引出一个结果。适合"为什么、会怎样"',
    params: [
      { name: 'cause', type: 'object', required: true, label: '原因 {text,emoji}' },
      { name: 'effect', type: 'object', required: true, label: '结果 {text,emoji}' },
    ],
  },
  change: {
    description: '【变化】同一事物经历的几个阶段（2-4 个）。适合"种子变花、毛毛虫变蝴蝶"',
    params: [
      { name: 'stages', type: 'object[]', required: true, label: '阶段 [{label,emoji}]，label≤8字' },
    ],
  },
  quiz: {
    description: '【提问】抛出一个问题，给 2-3 个选项，稍后揭晓答案。适合课中停顿互动',
    params: [
      { name: 'question', type: 'string', required: true, label: '问题(≤24字)' },
      { name: 'options', type: 'object[]', required: true, label: '选项 [{text,emoji}]，2-3 个' },
      { name: 'answerIndex', type: 'number', required: true, label: '正确选项下标(从0开始)' },
    ],
  },
  recap: {
    description: '【回顾】用 2-4 个要点总结本节所学。适合最后一幕',
    params: [
      { name: 'points', type: 'string[]', required: true, label: '要点(≤4条，每条≤20字)' },
      { name: 'subjects', type: 'object[]', required: false, label: '欢呼的主角 [{name,emoji}]' },
    ],
  },
  track: {
    description: '【编号轨道】把一串格子按顺序编号，一个小主角逐格移动。适合"第一…第二…"逐项走一遍或有先后路径的内容',
    params: [
      { name: 'cells', type: 'string[]', required: true, label: '格子文字(2-12个，按顺序)' },
      { name: 'runner', type: 'string', required: false, label: '沿轨道移动的主角名' },
      { name: 'path', type: 'number[]', required: false, label: '走格顺序(格子下标)，缺省按书写顺序' },
      { name: 'highlight', type: 'number[]', required: false, label: '要强调的格子下标' },
      { name: 'quote', type: 'string', required: true, label: '本幕旁白里列举这些格子的原文片段' },
    ],
  },
};

for (const mode of ACTION_MODES) {
  const doc = ACTION_TEMPLATE_DOCS[mode];
  ANIMATION_TEMPLATES.push({
    id: actionTemplateId(mode),
    domain: 'common',
    description: doc.description,
    engine: 'remotion',
    ageGroups: ['3-4', '5-6'],
    params: [...doc.params, ...ACTION_COMMON_PARAMS],
  });
}

/**
 * 模板在契约语义上能兑现什么（来自渲染端同步过来的能力表）。
 *
 * 分镜模型选模板时看不到这张表，就会出现"声明了 parts:5、选了不消费 parts 的
 * 白板模板"——sanitize 把模板丢掉、画面退回推导舞台，知识图（数轴）被替换
 * （实测任务 84 第 2 幕）。把能力直接写进模板清单，选择时就能避开。
 */
function describeConsumes(templateId: string): string {
  const capability = capabilityOf(templateId);
  if (!capability) return '不兑现任何契约语义';
  const c = capability.consumes;
  const parts = [
    c.count ? 'count' : '',
    c.parts ? 'parts' : '',
    c.track ? 'track' : '',
    ...(c.state || []).map((s) => `state:${s}`),
    ...(c.place || []).map((p) => `place:${p}`),
  ].filter(Boolean);
  return parts.length ? `兑现 ${parts.join(', ')}` : '不兑现 count/parts/state/place';
}

/** Build the template list string for LLM prompt context */
export function buildTemplatePromptContext(): string {
  const lines = ANIMATION_TEMPLATES.map((t) => {
    const paramHints = t.params
      .filter((p) => p.required)
      .map((p) => `${p.name}(${p.type})`)
      .join(', ');
    return `- ${t.id}: ${t.description} [需要参数: ${paramHints || '无必填'}] [${describeConsumes(t.id)}]`;
  });
  return [
    `可选的动画模板(为每个场景选择最匹配的模板):`,
    ...lines,
    '能力约束：一幕的 props 声明了 count / parts / state / place 时，只能选方括号里"兑现"了这些语义的模板；',
    '没有合适的模板就不写 animationTemplate——画面会由推导舞台渲染，它兑现全部契约语义。',
    '选了兑现不了的模板，模板会被丢弃，模板想画的内容（数轴、白板步骤等）也会一起丢失。',
  ].join('\n');
}

/** Known template IDs for validation */
export const KNOWN_TEMPLATE_IDS = new Set(ANIMATION_TEMPLATES.map((t) => t.id));

/** Look up a template definition by ID */
export function getTemplateById(id: string): AnimationTemplateSummary | undefined {
  return ANIMATION_TEMPLATES.find((t) => t.id === id);
}

/**
 * @deprecated Use VideoContentAnalyzerService (LLM-based) instead.
 * Kept as fallback when LLM is unavailable.
 */
export function suggestTemplateByDomain(domain: string, topic: string): string | null {
  const normalizedTopic = String(topic || '').trim();
  if (!normalizedTopic) return null;

  // Language patterns
  if (domain === 'language' || domain === 'literacy') {
    if (/^[\u4e00-\u9fff]$/.test(normalizedTopic)) return 'language.character-stroke';
    if (/(汉字|识字|拼音|词语|词汇|朗读|阅读|认字|生字|写字|笔画|偏旁|部首)/.test(normalizedTopic))
      return 'language.word-reveal';
    if (/(故事|绘本|对话|情景|角色扮演|童话|寓言|儿歌|古诗|诗歌)/.test(normalizedTopic))
      return 'language.story-scene';
    return 'language.word-reveal';
  }

  if (domain === 'math') {
    if (/算盘/.test(normalizedTopic)) return 'math.abacus';
    if (
      /(计数|数数|加法|减法|数量|一共|还剩|分成|形状|三角|圆形|方形|图形|长方|正方|梯形|菱形|数字|数轴|排序|顺序|比大小|比较|相邻|倒数|单数|双数|规律|排列|模式|重复|\d+)/.test(
        normalizedTopic,
      )
    ) {
      return 'math.whiteboard-explain';
    }
    return 'math.whiteboard-explain';
  }

  if (domain === 'science') {
    if (/(四季|季节|春夏秋冬)/.test(normalizedTopic)) return 'science.seasons-cycle';
    if (/(彩虹|七色|七彩)/.test(normalizedTopic)) return 'science.rainbow';
    if (/(折射|弯折|分光|阳光|光)/.test(normalizedTopic)) return 'science.light-refraction';
    if (/(三态|融化|凝固|水蒸气)/.test(normalizedTopic))
      return 'science.whiteboard-process';
    if (/(水循环|下雨|蒸发|降水|云|雨|雪)/.test(normalizedTopic))
      return 'science.water-cycle';
    if (/(白天|黑夜|昼夜|地球|太阳|月亮|星空|影子)/.test(normalizedTopic))
      return 'science.day-night-cycle';
    if (/(植物|种子|发芽|开花|生长|树|花|草|叶子|果树|蔬菜)/.test(normalizedTopic))
      return 'science.plant-growth';
    if (/(动物|昆虫|鸟|鱼|宠物|蝴蝶|蜜蜂|蚂蚁|青蛙|恐龙|兔子|小猫|小狗|熊猫)/.test(normalizedTopic))
      return 'language.story-scene';
    if (/(天气|风|温度|冷热|晴|阴|雾|台风)/.test(normalizedTopic)) return 'science.seasons-cycle';
    if (/(身体|五官|手|脚|眼睛|耳朵|鼻子|嘴巴|骨头|肌肉|心脏)/.test(normalizedTopic))
      return 'social.daily-routine';
    if (/(食物|水果|蔬菜|营养|吃饭|喝水|牛奶|面包|苹果|香蕉|西瓜)/.test(normalizedTopic))
      return 'science.plant-growth';
    if (/(声音|磁铁|电|力|运动|浮|沉|热|冷|溶解)/.test(normalizedTopic))
      return 'science.whiteboard-process';
    return 'science.plant-growth';
  }

  if (domain === 'art') {
    if (/(颜色|色彩|调色|混色|红|蓝|黄|绿|紫|橙|粉|黑|白|灰)/.test(normalizedTopic))
      return 'art.color-mixing';
    if (/(画画|绘画|简笔画|手工|折纸|剪纸|粘贴|涂色|描线|印章)/.test(normalizedTopic))
      return 'art.drawing-steps';
    if (/(音乐|唱歌|乐器|节奏|拍手|鼓|钢琴|小星星)/.test(normalizedTopic))
      return 'art.drawing-steps';
    return 'art.drawing-steps';
  }

  if (domain === 'social') {
    if (/(情绪|表情|开心|生气|难过|害怕|勇敢|害羞|感动|委屈|骄傲)/.test(normalizedTopic))
      return 'social.emotion-faces';
    if (/(作息|习惯|日常|时间安排|一天|早上|晚上|起床|睡觉|刷牙|洗脸|吃饭)/.test(normalizedTopic))
      return 'social.daily-routine';
    if (/(朋友|分享|合作|帮助|礼貌|谢谢|对不起|请|排队|轮流|规则|安全)/.test(normalizedTopic))
      return 'social.emotion-faces';
    if (/(家庭|爸爸|妈妈|爷爷|奶奶|哥哥|姐姐|弟弟|妹妹|家人|亲人)/.test(normalizedTopic))
      return 'social.daily-routine';
    if (/(节日|春节|中秋|元宵|国庆|生日|圣诞|元旦|端午)/.test(normalizedTopic))
      return 'social.daily-routine';
    return 'social.emotion-faces';
  }

  return null;
}

/** Fallback to a domain-appropriate default template when no specific match */
export function getDefaultTemplateForDomain(domain: string): string {
  const defaults: Record<string, string> = {
    language: 'language.word-reveal',
    literacy: 'language.word-reveal',
    math: 'math.counting-objects',
    science: 'science.plant-growth',
    art: 'art.drawing-steps',
    social: 'social.emotion-faces',
  };
  return defaults[domain] || 'language.story-scene';
}
