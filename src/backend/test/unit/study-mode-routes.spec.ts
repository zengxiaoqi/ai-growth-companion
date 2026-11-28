import { resolveStudyMode, STUDY_MODE_ROUTES } from '../../src/modules/learning/video/study-mode-routes';

const snail = (overrides: Partial<Parameters<typeof resolveStudyMode>[0]> = {}) =>
  resolveStudyMode({
    subjectId: 'snail',
    source: '这是蜗牛壳上的螺旋花纹',
    emphasis: 'explain',
    structuredSubjects: ['蜗牛', '壳口'],
    ...overrides,
  });

describe('study mode routes', () => {
  it('does nothing for subjects without a dedicated stage', () => {
    expect(snail({ subjectId: 'rabbit' })).toBeUndefined();
  });

  it('returns undefined when the scene never mentions the subject semantics', () => {
    expect(snail({ source: '小蜗牛在草地上慢慢走' })).toBeUndefined();
  });

  it('lets the hatch override bypass the shell-word threshold', () => {
    expect(snail({ source: '小蜗牛从卵里孵出来', structuredSubjects: [] })).toBe('hatch');
  });

  it('keeps rehearsal scenes on the original renderer', () => {
    expect(snail({ source: '总结一下：壳口边缘会长出新的一圈', emphasis: 'summary' })).toBeUndefined();
    expect(snail({ source: '总结一下：壳口边缘会长出新的一圈', emphasis: 'PRACTICE' })).toBeUndefined();
  });

  it('refuses to take over when the frame carries an unrelated structured subject', () => {
    expect(snail({ structuredSubjects: ['蜗牛', '牵牛花'] })).toBeUndefined();
    expect(snail({ structuredSubjects: ['皮球'] })).toBeUndefined();
  });

  it('refuses to take over when the narration names an external comparison object', () => {
    expect(snail({ source: '蜗牛壳的螺旋和羊角很像', structuredSubjects: ['蜗牛'] })).toBeUndefined();
  });

  it('resolves modes in table order', () => {
    expect(snail({ source: '壳上的螺旋是左旋还是右旋' })).toBe('chirality');
    expect(snail({ source: '用放大镜看壳上的彩色条纹', structuredSubjects: ['蜗牛', '放大镜'] })).toBe('magnifier');
    expect(snail({ source: '壳口边缘会长出新的一圈', structuredSubjects: ['蜗牛'] })).toBe('growth');
    expect(snail({ source: '壳的花纹和年轮不一样', structuredSubjects: ['蜗牛'] })).toBe('tree-rings');
    expect(snail({ source: '数一数壳上的圈', structuredSubjects: ['蜗牛'] })).toBe('count');
  });

  it('prefers spiral over growth when both words appear, and growth as the last resort', () => {
    expect(snail({ source: '慢慢长大留下的螺旋线', structuredSubjects: ['蜗牛'] })).toBe('spiral');
    expect(snail({ source: '壳也在慢慢长大', structuredSubjects: ['蜗牛'] })).toBe('growth');
  });

  it('keeps every route rule shaped like data, not code', () => {
    for (const route of STUDY_MODE_ROUTES) {
      expect(Array.isArray(route.subjectIds)).toBe(true);
      expect(route.requires).toBeInstanceOf(RegExp);
      expect(route.stageSubjects).toBeInstanceOf(RegExp);
      for (const rule of [...route.overrides, ...route.modes]) {
        expect(rule.pattern).toBeInstanceOf(RegExp);
      }
    }
  });
});