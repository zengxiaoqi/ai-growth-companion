import {
  CATEGORY_DEFAULT_SHAPE,
  VISUAL_CATEGORIES,
  VISUAL_SHAPES,
  isVisualCategory,
  isVisualShape,
  lexiconTerms,
  resolveVisual,
} from '../../src/modules/learning/video/visual-lexicon';

/** 真实课程里出现过的名词（跨领域，不是同一课）。用来证明"没写过的主题也有形状"。 */
const CORPUS = [
  '苹果', '香蕉', '蓝莓', '柠檬', '西瓜', '草莓',
  '泡泡', '泡泡糖', '白糖', '果汁', '冰块', '水蒸气',
  '云朵', '太阳', '月亮', '彩虹', '影子', '声音', '风',
  '种子', '幼苗', '大树', '树根', '小猫', '蜗牛',
  '磁铁', '水杯', '皮球', '垃圾桶', '眼睛', '舌头',
];

describe('resolveVisual', () => {
  it('gives every corpus noun a closed-set shape instead of an empty placeholder', () => {
    const resolved = CORPUS.map((term) => ({ term, visual: resolveVisual(term) }));
    for (const { term, visual } of resolved) {
      expect(isVisualShape(visual.shape)).toBe(true);
      expect(isVisualCategory(visual.category)).toBe(true);
      expect(visual.shape).not.toBe('');
      expect(term).toBeTruthy();
    }
    const labeled = resolved.filter(({ visual }) => visual.shape === 'label-card');
    // 这 31 个名词全部命中形状族；只要有一个落到文字卡，就说明词典该补数据
    expect(labeled).toEqual([]);
    expect(new Set(resolved.map(({ visual }) => visual.shape)).size).toBeGreaterThanOrEqual(12);
  });

  it('prefers the longest term so single characters do not hijack longer nouns', () => {
    expect(resolveVisual('水蒸气')).toMatchObject({ shape: 'cloud' });
    expect(resolveVisual('小水珠')).toMatchObject({ shape: 'liquid-drop' });
    expect(resolveVisual('蓝莓')).toMatchObject({ shape: 'berry-cluster' });
    expect(resolveVisual('泡泡糖')).toMatchObject({ shape: 'block' });
  });

  it('treats color as tint on a modifier, and as a band when the color is the subject', () => {
    expect(resolveVisual('粉色泡泡糖')).toMatchObject({ shape: 'block', tint: '#F783AC' });
    expect(resolveVisual('粉色')).toMatchObject({ shape: 'color-band', tint: '#F783AC' });
    expect(resolveVisual('彩虹')).toMatchObject({ shape: 'color-band' });
    expect(resolveVisual('彩虹').tint).toBeUndefined();
  });

  it('honors a declared shape or category from upstream over the lexicon', () => {
    expect(resolveVisual('云朵', { shape: 'bubble' })).toMatchObject({ shape: 'bubble' });
    expect(resolveVisual('布丁', { category: 'food' })).toMatchObject({ shape: CATEGORY_DEFAULT_SHAPE.food });
    expect(resolveVisual('布丁', { shape: 'not-a-shape' })).toMatchObject({ shape: 'label-card' });
  });

  it('keeps the fallback chain complete for every category', () => {
    for (const category of VISUAL_CATEGORIES) {
      const visual = resolveVisual('完全没见过的名词', { category });
      expect(visual.shape).toBe(CATEGORY_DEFAULT_SHAPE[category]);
      expect(VISUAL_SHAPES).toContain(visual.shape);
    }
  });

  it('keeps the lexicon free of scene ids and per-lesson routing', () => {
    const terms = lexiconTerms();
    expect(terms.length).toBeGreaterThan(60);
    expect(terms.filter((term) => /^scene-\d+$/.test(term))).toEqual([]);
    expect(terms.filter((term) => term.includes('/'))).toEqual([]);
  });
});