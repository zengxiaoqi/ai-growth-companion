import {
  arbitrateNativeTemplate,
  collectSceneCast,
  YIELDED_TEMPLATE_ID,
} from '../../src/modules/learning/video/native-template-arbiter';

/**
 * 用例取自 2026-11-29 复测（任务 52/53）里被 QA 判 blocker 的幕：
 * "旁白主体必须在画面里"。
 */
describe('arbitrateNativeTemplate', () => {
  const bear = { id: 'bear', label: '小熊' };
  const rabbit = { id: 'rabbit', label: '小兔' };
  const dog = { id: 'dog', label: '小狗' };

  describe('language.story-scene', () => {
    it('params 为空时用本幕主角和道具补齐，不再落到"小男孩+树+房子"', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: {},
        cast: [bear, rabbit],
        propLabels: ['饼干'],
      });
      expect(r.decision).toBe('filled');
      expect(r.templateParams?.characters).toEqual(['小熊', '小兔']);
      expect(r.templateParams?.items).toEqual(['饼干']);
    });

    it('本幕已有推导出的角色舞台（2D 全身等）时让位，全身骨架好过小图标', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: {},
        cast: [bear],
        hasDerivedStage: true,
      });
      expect(r.decision).toBe('yield');
    });

    it('没有任何角色和物品时让位，而不是画默认值', () => {
      const r = arbitrateNativeTemplate({ template: 'language.story-scene', templateParams: {}, cast: [] });
      expect(r.decision).toBe('yield');
      expect(r.template).toBe(YIELDED_TEMPLATE_ID);
    });

    it('角色写成英文 id 时认得出是同一个主角，不重复追加', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: { characters: ['rabbit', 'bear'], items: ['花'] },
        cast: [rabbit],
      });
      expect(r.decision).toBe('keep');
      expect(r.templateParams?.characters).toEqual(['rabbit', 'bear']);
    });

    it('分镜选了角色但漏了旁白主角时补进去', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: { characters: ['小猫'], items: ['花'] },
        cast: [dog],
      });
      expect(r.decision).toBe('filled');
      expect(r.templateParams?.characters).toEqual(['小猫', '小狗']);
    });
  });

  describe('action.*', () => {
    it('steps 只有动词、旁白讲小狗小熊小兔：补主角条', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['排好队', '轮流玩', '说谢谢', '一起笑'] },
        cast: [dog, bear, rabbit],
      });
      expect(r.decision).toBe('filled');
      expect(r.templateParams?.cast.map((m: any) => m.name)).toEqual(['小狗', '小熊', '小兔']);
      expect(r.templateParams?.cast.every((m: any) => !!m.emoji)).toBe(true);
    });

    it('count 胡萝卜、旁白讲小兔：小兔进主角条（实测里小兔没出现）', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.count',
        templateParams: { subjects: [{ name: '胡萝卜', emoji: '🥕' }], count: 5, unit: '根' },
        cast: [rabbit],
      });
      expect(r.decision).toBe('filled');
      expect(r.templateParams?.cast).toEqual([{ name: '小兔', emoji: '🐰' }]);
    });

    it('主角已经是画面主体时保持不变', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.show',
        templateParams: { subjects: [{ name: '小熊', emoji: '🐻' }], features: ['圆耳朵'] },
        cast: [bear],
      });
      expect(r.decision).toBe('keep');
      expect(r.templateParams?.cast).toEqual([]);
    });

    it('compare 两张纯文字卡（"一个人玩/一起玩"）让位给推导演出', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.compare',
        templateParams: { subjects: ['一个人玩', '一起玩'] },
        cast: [bear, rabbit],
      });
      expect(r.decision).toBe('yield');
      expect(r.reason).toMatch(/emoji/);
    });

    it('主角画不出来（查不到 emoji）时让位', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['洗手', '吃饭'] },
        cast: [{ id: 'mystery', label: '咕噜噜' }],
      });
      expect(r.decision).toBe('yield');
    });
  });

  it('白板、水循环这类承载知识的模板不受影响', () => {
    const r = arbitrateNativeTemplate({
      template: 'science.water-cycle',
      templateParams: {},
      cast: [bear],
    });
    expect(r.decision).toBe('keep');
    expect(r.template).toBe('science.water-cycle');
  });

  it('collectSceneCast 按 id 去重、保持出现顺序、丢弃不完整的条目', () => {
    expect(
      collectSceneCast([[bear, { id: '', label: 'x' }], [rabbit, { id: 'bear', label: '熊熊' }], undefined]),
    ).toEqual([bear, rabbit]);
  });
});
