import { arbitrateNativeTemplate, STORY_SCENE_TEMPLATE_ID, YIELDED_TEMPLATE_ID } from './native-template-arbiter';
import { builtinPropIdFor } from './stage-pure/art-manifest';

describe('story-scene 可画性仲裁', () => {
  const template = STORY_SCENE_TEMPLATE_ID;

  it('内置道具可画时保留模板并补参数', () => {
    const result = arbitrateNativeTemplate({
      template,
      templateParams: {},
      cast: [],
      propLabels: ['积木', '滑梯', '绘本', '苹果'],
    });
    expect(result.decision).not.toBe('yield');
    expect(result.template).toBe(template);
    expect(result.templateParams?.items).toEqual(['积木', '滑梯', '绘本']);
  });

  it('items 落在词表外时让位，而不是画无字灰圆', () => {
    const result = arbitrateNativeTemplate({
      template,
      templateParams: {},
      cast: [],
      propLabels: ['宇宙飞船'],
    });
    expect(result.decision).toBe('yield');
    expect(result.template).toBe(YIELDED_TEMPLATE_ID);
    expect(result.reason).toContain('宇宙飞船');
  });

  it('主角不可画时让位', () => {
    const result = arbitrateNativeTemplate({
      template,
      templateParams: {},
      cast: [{ id: 'xiaoyu', label: '小雨' }],
      propLabels: ['苹果'],
    });
    expect(result.decision).toBe('yield');
    expect(result.reason).toContain('小雨');
  });

  it('旁白没有动物主角时，普通人名由通用小朋友形象承载，不整幕让位', () => {
    const result = arbitrateNativeTemplate({
      template,
      templateParams: { characters: ['小明'], items: ['苹果'] },
      cast: [],
    });
    expect(result.decision).not.toBe('yield');
    expect(result.template).toBe(template);
  });

  it('核心动作是舞台动作时让位，即使推导舞台没有覆盖全部主角', () => {
    const result = arbitrateNativeTemplate({
      template,
      templateParams: {},
      cast: [
        { id: 'monkey', label: '小猴' },
        { id: 'rabbit', label: '小兔' },
      ],
      derivedStageCast: [{ id: 'rabbit', label: '小兔' }],
      hasActionPerformance: true,
      coreActionVerb: 'slide',
    });
    expect(result.decision).toBe('yield');
    expect(result.reason).toContain('slide');
  });
});

describe('内置道具名字解析', () => {
  it('常见中文叫法映射到真实道具 id', () => {
    expect(builtinPropIdFor('积木')).toBe('block');
    expect(builtinPropIdFor('滑梯')).toBe('slide');
    expect(builtinPropIdFor('绘本')).toBe('book');
    expect(builtinPropIdFor('苹果')).toBe('apple');
    expect(builtinPropIdFor('彩色积木')).toBe('block');
  });

  it('未知名词返回 null', () => {
    expect(builtinPropIdFor('宇宙飞船')).toBeNull();
  });
});
