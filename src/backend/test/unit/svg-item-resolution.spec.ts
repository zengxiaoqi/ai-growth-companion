import { resolveSvgItem } from '../../../video-remotion/src/utils/animation-helpers';

describe('SVG item resolution', () => {
  it.each([
    ['花', 'flower'],
    ['花朵', 'flower'],
    ['房子', 'house'],
    ['大树', 'tree'],
    ['小鱼', 'fish'],
    ['小猫', 'cat'],
    ['太阳', 'sun'],
    ['蝴蝶', 'butterfly'],
    ['彩虹', 'rainbow'],
    ['篮子', 'basket'],
    ['苹果', 'apple'],
    ['兔子', 'rabbit'],
  ])('resolves the Chinese art subject %s to %s', (name, shape) => {
    expect(resolveSvgItem(name)).toMatchObject({ shape });
    expect(resolveSvgItem(name).label).not.toBe('');
  });

  it.each([
    ['basket', 'basket'],
    ['apple', 'apple'],
    ['rabbit', 'rabbit'],
  ])('resolves the English story prop %s to %s', (name, shape) => {
    expect(resolveSvgItem(name)).toMatchObject({ shape });
  });

  it('keeps unknown non-ASCII subjects on the generic fallback', () => {
    expect(resolveSvgItem('未知物品').shape).toBe('generic');
  });
});
