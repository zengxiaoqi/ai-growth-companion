/**
 * 素材词典（素材层的数据表）：主题词 → 形状家族。
 *
 * 解决的问题不是"图标不够多"，而是"图标靠正则写在组件里"：每轮 QA 发现一个
 * 没见过的概念，就往渲染组件里加一条 `if (/某某/)`，21 个分支里 18 个来自同一课。
 * 形状家族是封闭的（约 20 个），主题词是开放的，所以把主题词放进数据表，
 * 渲染器只认 `shape`。
 *
 * 解析顺序（固定，不允许静默）：
 *   1. 词条命中的精确 `shape`；
 *   2. 命中的 `category` 的默认形状；
 *   3. 带标签的实心卡片（`label-card`）——**不存在空心圆/空白占位**。
 *
 * 新增概念 = 加一行数据。需要新形状 = 补一个原语（渲染器的 `ShapeGlyph` 分支），
 * 两者都不能是"为某一课加的判断"。
 */

export const VISUAL_SHAPES = [
  'bubble',
  'ball',
  'elastic',
  'block',
  'granules',
  'disc',
  'fruit-round',
  'fruit-slice',
  'berry-cluster',
  'citrus',
  'liquid-drop',
  'container',
  'creature',
  'plant',
  'tool',
  'body-mouth',
  'sound-wave',
  'flow-lines',
  'shadow',
  'cloud',
  'celestial',
  'color-band',
  'warning',
  'no-swallow',
  'bin',
  'label-card',
] as const;

export type VisualShape = (typeof VISUAL_SHAPES)[number];

export const VISUAL_CATEGORIES = [
  'food',
  'animal',
  'plant',
  'tool',
  'body',
  'nature',
  'material',
  'abstract',
] as const;

export type VisualCategory = (typeof VISUAL_CATEGORIES)[number];

export type VisualEntry = {
  /** 命中词；匹配按"最长词优先"，与顺序无关 */
  terms: string[];
  category: VisualCategory;
  shape: VisualShape;
  /** 语义色（可选）：颜色本身就是知识时（粉色泡泡糖、柠檬黄）才填 */
  tint?: string;
  /** 只表示"动作/状态"的占位形，不是实物：屏幕上应改画被作用的对象 */
  placeholder?: boolean;
};

const RED = '#EF5B6B';
const PINK = '#F783AC';
const YELLOW = '#F2C94C';
const ORANGE = '#F2994A';
const GREEN = '#51B36E';
const BLUE = '#5B8DEF';
const PURPLE = '#9B72E8';
const BROWN = '#A9743F';
const CYAN = '#35C4E0';
const GRAY = '#8C9AA8';

export const VISUAL_LEXICON: VisualEntry[] = [
  // —— 泡泡/糖：形状由"东西是什么"决定，不由课程决定 ——
  { terms: ['泡泡糖', '口香糖', '橡皮糖', '糖果', '奶糖', '软糖'], category: 'food', shape: 'block' },
  { terms: ['泡泡', '气泡', '泡沫', 'bubble'], category: 'nature', shape: 'bubble' },
  { terms: ['大泡泡'], category: 'nature', shape: 'bubble', tint: PINK },
  { terms: ['白糖', '砂糖', '糖粒', '盐', '沙子', 'sugar'], category: 'food', shape: 'granules' },
  { terms: ['糖片', '圆片', '薄片', '药片', '硬币', '盘子'], category: 'material', shape: 'disc' },
  { terms: ['拉长', '伸长', '拉长成', '橡皮筋', '橡皮', 'elastic'], category: 'material', shape: 'elastic', placeholder: true },
  { terms: ['缩回', '回弹', '弹回', '恢复'], category: 'material', shape: 'elastic', placeholder: true },
  // 「弹性」本身是知识（拉一下会变长），画成带拉力箭头的可变形条，不是实物占位
  { terms: ['弹性', '弹力'], category: 'abstract', shape: 'elastic', placeholder: true },
  { terms: ['果汁', '橙汁', '糖浆', '蜂蜜', '牛奶', 'juice'], category: 'food', shape: 'liquid-drop', tint: ORANGE },
  // —— 水果：形状家族按"怎么画"分，颜色走 tint ——
  { terms: ['草莓', 'strawberry'], category: 'food', shape: 'fruit-round', tint: RED },
  { terms: ['柠檬', 'lemon'], category: 'food', shape: 'citrus', tint: YELLOW },
  { terms: ['蓝莓', 'blueberry'], category: 'food', shape: 'berry-cluster', tint: BLUE },
  { terms: ['葡萄', 'grape'], category: 'food', shape: 'berry-cluster', tint: PURPLE },
  { terms: ['西瓜', 'watermelon'], category: 'food', shape: 'fruit-slice', tint: RED },
  { terms: ['苹果', '桃子', '橘子', '橙子', '番茄', 'apple'], category: 'food', shape: 'fruit-round', tint: ORANGE },
  { terms: ['香蕉', 'banana'], category: 'food', shape: 'fruit-round', tint: YELLOW },
  // —— 身体 ——
  { terms: ['嘴', '嘴巴', '舌头', '牙齿', '喉咙', 'mouth'], category: 'body', shape: 'body-mouth' },
  { terms: ['眼睛', '耳朵', '鼻子', '手', '脚', '爪子', '尾巴'], category: 'body', shape: 'body-mouth' },
  // —— 自然 ——
  { terms: ['彩虹', '颜色', '彩色', 'rainbow', 'color'], category: 'nature', shape: 'color-band' },
  // 颜色本身是知识时（"哪些是粉色的？"）画成色卡；只作修饰语时由 COLOR_TINTS 上色，不换形状
  { terms: ['粉红色', '粉色', '粉红'], category: 'nature', shape: 'color-band', tint: PINK },
  { terms: ['红色', '大红'], category: 'nature', shape: 'color-band', tint: RED },
  { terms: ['黄色', '金黄'], category: 'nature', shape: 'color-band', tint: YELLOW },
  { terms: ['蓝色', '天蓝'], category: 'nature', shape: 'color-band', tint: BLUE },
  { terms: ['绿色', '翠绿'], category: 'nature', shape: 'color-band', tint: GREEN },
  { terms: ['紫色'], category: 'nature', shape: 'color-band', tint: PURPLE },
  { terms: ['橙色'], category: 'nature', shape: 'color-band', tint: ORANGE },
  { terms: ['云', '白云', '云朵', '水蒸气', '蒸汽', '雾气', 'cloud'], category: 'nature', shape: 'cloud' },
  { terms: ['水', '水滴', '水珠', '小水珠', '雨', '雨水', '溪流', '河流', 'water', 'rain'], category: 'nature', shape: 'liquid-drop', tint: CYAN },
  { terms: ['冰', '冰块', '冰水'], category: 'material', shape: 'block', tint: CYAN },
  { terms: ['太阳', '阳光', 'sun'], category: 'nature', shape: 'celestial', tint: YELLOW },
  { terms: ['月亮', '月光', 'moon'], category: 'nature', shape: 'celestial', tint: GRAY },
  { terms: ['星星', '星光', 'star'], category: 'nature', shape: 'celestial', tint: YELLOW },
  { terms: ['影子', '阴影', 'shadow'], category: 'nature', shape: 'shadow' },
  { terms: ['声音', '声波', '响声', 'sound'], category: 'nature', shape: 'sound-wave' },
  { terms: ['风', '空气', '气流', '电流', 'wind'], category: 'nature', shape: 'flow-lines' },
  // —— 植物 ——
  { terms: ['种子', '发芽', '幼苗', '小苗', '嫩芽', '芽'], category: 'plant', shape: 'plant', tint: GREEN },
  { terms: ['树', '大树', '小树', '树苗', '植物', 'tree'], category: 'plant', shape: 'plant', tint: GREEN },
  { terms: ['叶子', '树叶', '叶子', '花瓣', '花'], category: 'plant', shape: 'plant', tint: GREEN },
  { terms: ['根', '树根', '根须'], category: 'plant', shape: 'plant', tint: BROWN },
  // —— 动物（通用面孔，不区分物种） ——
  { terms: ['猫', '小兔', '兔子', '熊', '小狗', '狗', '鱼', '鸟', '蜗牛', '动物'], category: 'animal', shape: 'creature' },
  // —— 工具/器物 ——
  { terms: ['磁铁', '吸铁石', 'magnet'], category: 'tool', shape: 'tool', tint: RED },
  { terms: ['桶', '水桶', '杯子', '水壶', '瓶子', '锅', '碗'], category: 'tool', shape: 'container' },
  { terms: ['球', '皮球', 'ball'], category: 'tool', shape: 'ball', tint: ORANGE },
  { terms: ['滑梯', '梯子'], category: 'tool', shape: 'elastic' },
  { terms: ['镜子', '放大镜'], category: 'tool', shape: 'disc', tint: CYAN },
  // —— 抽象：画法由 sign/tshape 决定，颜色不承载语义 ——
  { terms: ['甜', '甜味', '香甜'], category: 'abstract', shape: 'label-card', tint: PINK },
  { terms: ['温度', '热', '冷', '热量'], category: 'abstract', shape: 'label-card', tint: ORANGE },
  { terms: ['时间', '快慢', '多久'], category: 'abstract', shape: 'label-card' },
  { terms: ['力气', '力量'], category: 'abstract', shape: 'label-card' },
  // —— 安全类（提示条用；不作为普通实体） ——
  { terms: ['垃圾', '垃圾桶', '废纸', 'trash'], category: 'tool', shape: 'bin' },
  { terms: ['警告', '危险', '小心', 'warning'], category: 'abstract', shape: 'warning', tint: '#D97706' },
  { terms: ['不能吞', '不要吞', '别吞', 'do not swallow'], category: 'abstract', shape: 'no-swallow', tint: '#D9485F' },
];

/** 类别 → 默认形状。词表没命中具体词时，至少画成"这一类的东西"，不是空白。 */
export const CATEGORY_DEFAULT_SHAPE: Record<VisualCategory, VisualShape> = {
  food: 'fruit-round',
  animal: 'creature',
  plant: 'plant',
  tool: 'tool',
  body: 'body-mouth',
  nature: 'cloud',
  material: 'block',
  abstract: 'label-card',
};

/**
 * 颜色修饰语 → 色板。只在"颜色是旁白在讲的信息"时给词汇上色，
 * 不参与形状选择：粉色泡泡糖仍是糖块，只是粉的。
 */
export const COLOR_TINTS: Array<{ pattern: RegExp; tint: string }> = [
  { pattern: /粉红|粉色|粉|pink/i, tint: PINK },
  { pattern: /橙|orange/i, tint: ORANGE },
  { pattern: /紫|purple/i, tint: PURPLE },
  { pattern: /蓝|blue/i, tint: BLUE },
  { pattern: /绿|green/i, tint: GREEN },
  { pattern: /黄|yellow/i, tint: YELLOW },
  { pattern: /红|red/i, tint: RED },
];

/**
 * 尺寸修饰语 → 缩放。旁白说「大泡泡」时图谱节点常常只写「泡泡」，
 * 屏幕上补回修饰字并按修饰字调整大小，保证画的与念的是同一件事。
 */
export const LABEL_SCALE_MODIFIERS: Array<{ prefix: string; scale: number }> = [
  { prefix: '大', scale: 1.35 },
  { prefix: '小', scale: 0.85 },
];

/** 旁白里以修饰语开头的同一名词短语（如「大泡泡」）优先作为屏幕标签。 */
export function labelWithNarrationModifier(
  label: string,
  narration: string,
  siblings: Set<string> = new Set(),
): string {
  const text = String(label || '').trim();
  if (!text || LABEL_SCALE_MODIFIERS.some((item) => text.startsWith(item.prefix))) return text;
  const sentence = String(narration || '');
  for (let index = sentence.indexOf(text); index >= 0; index = sentence.indexOf(text, index + 1)) {
    const prefix = index > 0 ? sentence[index - 1] : '';
    if (!LABEL_SCALE_MODIFIERS.some((item) => item.prefix === prefix)) continue;
    const enriched = prefix + text;
    if (!siblings.has(enriched)) return enriched;
  }
  return text;
}

/** 标签自带的尺寸修饰语 → 渲染缩放；没写就按 1。 */
export function scaleForLabel(label: string): number | undefined {
  const text = String(label || '').trim();
  const hit = LABEL_SCALE_MODIFIERS.find((item) => text.startsWith(item.prefix));
  return hit ? hit.scale : undefined;
}

function tintForText(text: string): string | undefined {
  for (const item of COLOR_TINTS) {
    if (item.pattern.test(text)) return item.tint;
  }
  return undefined;
}

export type ResolvedVisual = {
  category: VisualCategory;
  shape: VisualShape;
  tint?: string;
  placeholder?: boolean;
  /** 命中的词（用于指标与降级原因，不参与渲染） */
  matched?: string;
};

const SHAPE_SET = new Set<string>(VISUAL_SHAPES);
const CATEGORY_SET = new Set<string>(VISUAL_CATEGORIES);

function normalizeTerm(input: unknown): string {
  return String(input ?? '').trim().toLowerCase();
}

/** 词表里最长的命中词：中文单字会撞进长词（「水」⊂「水蒸气」），必须取最长。 */
function longestTermMatch(term: string): { entry: VisualEntry; matched: string } | undefined {
  let best: { entry: VisualEntry; matched: string } | undefined;
  for (const entry of VISUAL_LEXICON) {
    for (const candidate of entry.terms) {
      const word = normalizeTerm(candidate);
      if (!word) continue;
      if (!term.includes(word)) continue;
      if (!best || word.length > best.matched.length) best = { entry, matched: word };
    }
  }
  return best;
}

export function isVisualShape(value: unknown): value is VisualShape {
  return SHAPE_SET.has(String(value ?? ''));
}

export function isVisualCategory(value: unknown): value is VisualCategory {
  return CATEGORY_SET.has(String(value ?? ''));
}

/**
 * 解析一个名词的形状。`category` 可由调用方优先给出（分镜端有上下文），
 * 词表只做兜底——这正是"泡泡"与"气泡"这类歧义该由数据拥有的原因。
 */
export function resolveVisual(
  term: unknown,
  options: { category?: unknown; shape?: unknown; tint?: string } = {},
): ResolvedVisual {
  const text = normalizeTerm(term);
  const match = longestTermMatch(text);
  const colorTint = tintForText(text);
  const declaredCategory = isVisualCategory(options.category) ? options.category : undefined;
  const declaredShape = isVisualShape(options.shape) ? options.shape : undefined;
  if (declaredShape) {
    const category = declaredCategory || match?.entry.category || 'abstract';
    return { category, shape: declaredShape, tint: options.tint || match?.entry.tint || colorTint };
  }
  if (match) {
    return {
      category: declaredCategory || match.entry.category,
      shape: match.entry.shape,
      tint: options.tint || match.entry.tint || colorTint,
      matched: match.matched,
      ...(match.entry.placeholder ? { placeholder: true } : {}),
    };
  }
  const category = declaredCategory || 'abstract';
  return { category, shape: CATEGORY_DEFAULT_SHAPE[category], tint: options.tint || colorTint };
}

/** 语料测试与字面量扫描用的词表快照。 */
export function lexiconTerms(): string[] {
  return VISUAL_LEXICON.flatMap((entry) => entry.terms);
}