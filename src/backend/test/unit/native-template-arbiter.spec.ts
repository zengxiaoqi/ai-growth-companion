import {
  arbitrateNativeTemplate,
  collectSceneCast,
  textsIntersect,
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

    it('推导舞台覆盖本幕全部主角时让位，全身骨架好过小图标', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: {},
        cast: [bear, rabbit],
        derivedStageCast: [bear, rabbit],
      });
      expect(r.decision).toBe('yield');
    });

    it('推导舞台只演了部分主角时保留 story-scene 并补齐其余主角（57 场景 4：小兔缺席）', () => {
      const r = arbitrateNativeTemplate({
        template: 'language.story-scene',
        templateParams: {},
        cast: [bear, rabbit],
        derivedStageCast: [bear],
      });
      expect(r.decision).toBe('filled');
      expect(r.templateParams?.characters).toEqual(['小熊', '小兔']);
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

  describe('D 类：模板内容必须与本幕旁白/演出一致', () => {
    it('步骤文字和本幕旁白毫无交集时让位（57 场景 2：步骤卡讲排队，旁白讲递积木）', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['排队', '一个一个滑', '轮到下一个'] },
        cast: [bear, rabbit],
        sceneNarration: '小熊把积木递给小兔，两个好朋友一起搭房子。',
      });
      expect(r.decision).toBe('yield');
      expect(r.template).toBe(YIELDED_TEMPLATE_ID);
      expect(r.reason).toMatch(/narration/);
    });

    it('步骤文字与旁白有交集（含改写插字）时保留模板', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['关上水龙头', '抹肥皂', '冲干净'] },
        sceneNarration: '先关上水龙头，抹上香皂搓一搓，再用清水冲干净。',
        cast: [],
      });
      expect(r.decision).not.toBe('yield');
      expect(r.template).toBe('action.steps');
    });

    it('数量短语去量词后仍认得出旁白里的主体', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.recap',
        templateParams: { points: ['五只小鸭', '排队游'], subjects: ['五只小鸭'] },
        cast: [],
        sceneNarration: '河边的小鸭子一只一只排队游过来。',
      });
      expect(r.decision).not.toBe('yield');
    });

    it('本幕有动作演出时即使文字对得上也让位（演出优先于卡片）', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['爬上滑梯', '坐下来'] },
        cast: [bear],
        sceneNarration: '小熊爬上滑梯，坐下来滑下去。',
        hasActionPerformance: true,
      });
      expect(r.decision).toBe('yield');
      expect(r.reason).toMatch(/performance/);
    });

    it('没有旁白输入时跳过文字检查（TopicVideo 等调用方保持原行为）', () => {
      const r = arbitrateNativeTemplate({
        template: 'action.steps',
        templateParams: { steps: ['排队', '轮流玩'] },
        cast: [],
      });
      expect(r.decision).not.toBe('yield');
    });
  });

  it('textsIntersect：子串与改写插字命中，同前缀不同主体不命中', () => {
    expect(textsIntersect('五根手指', '一只手有五根手指')).toBe(true);
    expect(textsIntersect('排队', '大家排好队一个一个玩')).toBe(true);
    expect(textsIntersect('小熊', '小兔把皮球滚过来')).toBe(false);
    expect(textsIntersect('苹果', '我们一起搭积木')).toBe(false);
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
