import {
  auditSceneContract,
  declaredSemanticsOf,
  normalizeSceneContract,
  quoteBindsNumber,
  quoteRange,
  stripPunctuation,
} from '../../src/modules/learning/video/scene-contract';
import { normalizeDeclaredPropsWithProblems } from '../../src/modules/learning/video/prop-contract';
import { countLayout } from '../../src/modules/learning/video/stage-pure/count-layout';
import {
  capabilityOf,
  hasSemantics,
  missingCapabilities,
} from '../../src/modules/learning/video/stage-pure/contract-capabilities';
import { applyTimeOfDay } from '../../src/modules/learning/video/stage-pure/time-of-day';
import { resolveTheme } from '../../src/modules/learning/video/stage-pure/themes';

const codes = (problems: Array<{ code: string }>) => problems.map((p) => p.code);

describe('scene contract 归一化', () => {
  it('setting 只接受 day/dusk/night，非法值记问题并丢弃', () => {
    const ok = normalizeSceneContract({ setting: { timeOfDay: 'dusk' } });
    expect(ok.setting).toEqual({ timeOfDay: 'dusk' });
    const bad = normalizeSceneContract({ setting: { timeOfDay: 'evening' } });
    expect(bad.setting).toBeUndefined();
    expect(codes(bad.problems)).toContain('setting-invalid');
    expect(codes(bad.problems)).toContain('setting-missing');
  });

  it('setting 声明 venue 时保留，非法场地记问题但不丢时段', () => {
    const ok = normalizeSceneContract({ setting: { timeOfDay: 'day', venue: 'meadow' } });
    expect(ok.setting).toEqual({ timeOfDay: 'day', venue: 'meadow' });
    expect(codes(ok.problems)).not.toContain('setting-invalid-venue');

    const bad = normalizeSceneContract({ setting: { timeOfDay: 'day', venue: 'garden' } });
    expect(bad.setting).toEqual({ timeOfDay: 'day' });
    expect(codes(bad.problems)).toContain('setting-invalid-venue');
    expect(codes(bad.problems)).not.toContain('setting-missing');
  });

  it('props 保留 count/parts/quote/anchor/affords，未知值被记录', () => {
    const { props, problems } = normalizeDeclaredPropsWithProblems([
      { name: '苹果树', affords: 'canopy' },
      { name: '苹果', place: 'on', anchor: '苹果树', count: 5, quote: '五个苹果' },
      { name: '书包', parts: 3, affords: 'hole' },
    ]);
    expect(props.find((p) => p.id === '苹果树')?.affords).toBe('canopy');
    expect(props.find((p) => p.id === '苹果')).toMatchObject({
      place: 'on',
      anchor: '苹果树',
      count: 5,
      quote: '五个苹果',
    });
    expect(codes(problems)).toContain('affords-unknown');
  });

  it('track 的 cells/path/highlight 越界索引被丢弃', () => {
    const contract = normalizeSceneContract({
      setting: { timeOfDay: 'day' },
      track: { cells: ['1', '2', '3'], path: [0, 1, 5], highlight: [2], quote: '123' },
    });
    expect(contract.track).toMatchObject({ cells: ['1', '2', '3'], path: [0, 1], highlight: [2] });
  });

  describe('state 形状', () => {
    it('state 写成字符串 + 兄弟字段时仍然生效（模型实际写法）', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '苹果', state: 'split', pieces: 4, quote: '四份' },
        { name: '绘本', state: 'open', shows: '小鸭子' },
      ]);
      expect(props.find((p) => p.id === '苹果')?.state).toEqual({ kind: 'split', pieces: 4 });
      expect(props.find((p) => p.id === '绘本')?.state).toEqual({ kind: 'open', shows: '小鸭子' });
      expect(codes(problems)).not.toContain('split-pieces-invalid');
      expect(codes(problems)).not.toContain('open-shows-missing');

      const full = normalizeDeclaredPropsWithProblems([
        { name: '书包', state: 'full', contents: '积木' },
      ]);
      expect(full.props[0].state).toEqual({ kind: 'full', contents: '积木' });
    });

    it('平铺的 count 是数量，不会被当成 split 的切块数', () => {
      const { props } = normalizeDeclaredPropsWithProblems([
        { name: '苹果', state: 'split', count: 5, quote: '五个' },
      ]);
      expect(props[0].state).toBeUndefined();
      expect(props[0].count).toBe(5);
    });

    it('嵌套写法里 state.count 仍按 pieces 读', () => {
      const { props } = normalizeDeclaredPropsWithProblems([
        { name: '苹果', state: { kind: 'split', count: 4 }, quote: '四份' },
      ]);
      expect(props[0].state).toEqual({ kind: 'split', pieces: 4 });
    });
  });

  describe('§4.7 组合规则', () => {
    it('split + count 互斥：保留 split、丢弃 count 并记问题', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '苹果', state: { kind: 'split', pieces: 4 }, count: 3, quote: '四个' },
      ]);
      expect(props[0].state).toEqual({ kind: 'split', pieces: 4 });
      expect(props[0].count).toBeUndefined();
      expect(codes(problems)).toContain('split-count-conflict');
    });

    it('holder + anchor：anchor 优先，holder 丢弃', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '桌子' },
        { name: '苹果', holder: '小熊', place: 'on', anchor: '桌子' },
      ]);
      const apple = props.find((p) => p.id === '苹果')!;
      expect(apple.holder).toBeUndefined();
      expect(apple.anchor).toBe('桌子');
      expect(codes(problems)).toContain('holder-anchor-conflict');
    });

    it('worn 不与 anchor/state 组合', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '帽子', place: 'worn', state: { kind: 'open', shows: '兔子' } },
      ]);
      expect(props[0].place).toBe('worn');
      expect(props[0].state).toBeUndefined();
      expect(codes(problems)).toContain('worn-conflict');
    });

    it('自引用、未知锚点、嵌套、循环都被拒绝', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '苹果', place: 'on', anchor: '苹果' },
        { name: '皮球', place: 'on', anchor: '桌子' },
        { name: '桌子', place: 'on', anchor: '地板' },
        { name: '椅子', place: 'on', anchor: '桌子' },
        { name: '书', place: 'on', anchor: '椅子' },
      ]);
      const byId = new Map(props.map((p) => [p.id, p]));
      expect(byId.get('苹果')?.anchor).toBeUndefined();
      expect(byId.get('皮球')?.anchor).toBeUndefined();
      expect(byId.get('椅子')?.anchor).toBeUndefined();
      expect(byId.get('书')?.anchor).toBeUndefined();
      expect(codes(problems)).toEqual(
        expect.arrayContaining(['anchor-self', 'anchor-unknown', 'anchor-nested']),
      );
    });

    it('@sky 是场景级承载方，不要求存在同名道具', () => {
      const { props, problems } = normalizeDeclaredPropsWithProblems([
        { name: '风筝', place: 'on', anchor: '@sky' },
      ]);
      expect(props[0].anchor).toBe('@sky');
      expect(codes(problems)).not.toContain('anchor-unknown');
    });
  });
});

describe('§5 数量绑定', () => {
  it('quote 去标点后必须是旁白的子串，并返回原文区间', () => {
    expect(quoteRange('五只小鸭，游过来。', '五只小鸭')).toEqual({ start: 0, end: 4 });
    expect(stripPunctuation('五只小鸭，游过来。')).toBe('五只小鸭游过来');
  });

  it('正向：恰好一个基数等于声明值才通过', () => {
    const ok = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '小鸭', count: 5, quote: '五只小鸭' }] },
      '五只小鸭游过来。',
    );
    expect(codes(ok.problems)).not.toContain('count-mismatch');

    const mismatch = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '小鸭', count: 6, quote: '五只小鸭' }] },
      '五只小鸭游过来。',
    );
    expect(codes(mismatch.problems)).toContain('count-mismatch');

    const twoNumbers = auditSceneContract(
      {
        setting: { timeOfDay: 'day' },
        props: [{ name: '苹果', count: 5, quote: '5个苹果和8只鸭子' }],
      },
      '5个苹果和8只鸭子。',
    );
    expect(codes(twoNumbers.problems)).toContain('count-mismatch');
  });

  it('缺 quote、quote 不在旁白里都是问题', () => {
    const missing = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '小鸭', count: 5 }] },
      '五只小鸭。',
    );
    expect(codes(missing.problems)).toContain('missing-quote');

    const unquoted = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '小鸭', count: 5, quote: '五只小鸡' }] },
      '五只小鸭。',
    );
    expect(codes(unquoted.problems)).toContain('quote-not-in-narration');
  });

  it('显式 count=1 也要 quote；缺省 count 不参与绑定', () => {
    const explicitOne = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '苹果', count: 1 }] },
      '拿一个苹果。',
    );
    expect(codes(explicitOne.problems)).toContain('missing-quote');

    const implicit = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '苹果' }] },
      '拿一个苹果。',
    );
    expect(codes(implicit.problems)).not.toContain('missing-quote');
  });

  it('反向：旁白里的数量必须被某个 quote 覆盖', () => {
    const r = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '苹果', count: 5, quote: '5个苹果' }] },
      '5个苹果和8只鸭子。',
    );
    expect(r.problems.some((p) => p.code === 'unbound-number' && p.detail.includes('8'))).toBe(true);
  });

  it('数列/算式/序数/不定冠词一 不要求逐个绑定', () => {
    const sequence = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '我们一起数：3、2、1。',
    );
    expect(codes(sequence.problems)).not.toContain('unbound-number');

    const expression = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '3 + 2 = 5。',
    );
    expect(codes(expression.problems)).not.toContain('unbound-number');

    const ordinal = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '先看第三只。',
    );
    expect(codes(ordinal.problems)).not.toContain('unbound-number');

    const indefinite = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '一只小鸟飞过来。',
    );
    expect(codes(indefinite.problems)).not.toContain('unbound-number');
  });

  it('数列作为数量来源时必须整串落在 quote 里', () => {
    const quoted = auditSceneContract(
      {
        setting: { timeOfDay: 'day' },
        track: { cells: ['1', '2', '3'], path: [0, 1, 2], quote: '1、2、3' },
      },
      '跟着数：1、2、3。',
    );
    expect(codes(quoted.problems)).not.toContain('sequence-unquoted');

    const unquoted = auditSceneContract(
      {
        setting: { timeOfDay: 'day' },
        track: { cells: ['1', '2', '3'], path: [0, 1, 2], quote: '1、2' },
      },
      '跟着数：1、2、3。',
    );
    expect(codes(unquoted.problems)).toContain('sequence-unquoted');
  });

  it('parts 与 split pieces 走同一条绑定检查', () => {
    const parts = auditSceneContract(
      { setting: { timeOfDay: 'day' }, props: [{ name: '小手', parts: 5, quote: '五根手指' }] },
      '一只手有五根手指。',
    );
    expect(codes(parts.problems)).not.toContain('count-mismatch');

    const pieces = auditSceneContract(
      {
        setting: { timeOfDay: 'day' },
        props: [{ name: '苹果', state: { kind: 'split', pieces: 4 }, quote: '四份' }],
      },
      '把苹果切成四份。',
    );
    expect(codes(pieces.problems)).not.toContain('count-mismatch');
  });

  it('数量类模板参数 targetCount 同样要 quote', () => {
    const r = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '数一数五颗星星。',
      'math.counting-objects',
      { targetCount: 5 },
    );
    expect(codes(r.problems)).toContain('missing-quote');
  });

  it('不消费数量的模板不把同名 count 参数当数量（版面份数不是旁白数量）', () => {
    const recap = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '我们复习一遍：积木一起搭，苹果分着吃。',
      'action.recap',
      { count: 3 },
    );
    expect(codes(recap.problems)).not.toContain('missing-quote');

    const counting = auditSceneContract(
      { setting: { timeOfDay: 'day' } },
      '数一数五颗星星。',
      'action.count',
      { count: 5 },
    );
    expect(codes(counting.problems)).toContain('missing-quote');
  });
});

describe('声明语义', () => {
  it('只收录会改变渲染的维度：day 和缺省 count=1 不算', () => {
    const contract = normalizeSceneContract({
      setting: { timeOfDay: 'day' },
      props: [
        { name: '苹果', count: 1 },
        { name: '小鸭', count: 5 },
        { name: '星星', parts: 5 },
      ],
    });
    expect(declaredSemanticsOf(contract)).toEqual({ count: true, parts: true });
  });

  it('night 与 place on/in、track 会被登记', () => {
    const contract = normalizeSceneContract({
      setting: { timeOfDay: 'night' },
      props: [
        { name: '桌子', affords: 'surface' },
        { name: '苹果', place: 'on', anchor: '桌子' },
      ],
      track: { cells: ['1', '2', '3'], quote: '123' },
    });
    expect(declaredSemanticsOf(contract)).toMatchObject({
      setting: 'night',
      place: ['on'],
      track: true,
    });
  });
});

describe('M1 布局与时段', () => {
  it('countLayout：≤5 单行，>5 两行且上行多一个，槽位居中', () => {
    expect(countLayout(1)).toMatchObject({ cols: 1, rows: 1 });
    expect(countLayout(5)).toMatchObject({ cols: 5, rows: 1 });
    const ten = countLayout(10);
    expect(ten).toMatchObject({ cols: 5, rows: 2 });
    const five = countLayout(5).slots;
    expect(five.map((s) => s.x)).toEqual([0.1, 0.3, 0.5, 0.7, 0.9]);
    expect(ten.slots.slice(0, 5).map((s) => s.x)).toEqual([0.1, 0.3, 0.5, 0.7, 0.9]);
    expect(ten.slots[5].x).toBeCloseTo(0.1, 6);
  });

  it('applyTimeOfDay：day 原样返回，night 换月光并把 ink 调亮', () => {
    const theme = resolveTheme('meadow');
    expect(applyTimeOfDay(theme, 'day')).toBe(theme);
    expect(applyTimeOfDay(theme, undefined)).toBe(theme);
    const night = applyTimeOfDay(theme, 'night');
    expect(night.sky.kind).toBe('moon-stars');
    expect(night.ink).not.toBe(theme.ink);
    expect(applyTimeOfDay(theme, 'dusk').sky.kind).toBe('sunset');
  });
});
describe('演员群像契约', () => {
  const narration = '森林里来了三只小兔，它们一起跳。';
  const ensembleScene = {
    setting: { timeOfDay: 'day' },
    performance: {
      actors: [{ id: 'rabbit', label: '小兔', role: 'helper', count: 3, quote: '三只小兔' }],
      actions: [{ verb: 'walk' }],
    },
  };

  it('合法群像进入契约语义，供能力仲裁使用', () => {
    const contract = normalizeSceneContract(ensembleScene);
    expect(contract.ensemble).toBe(true);
    expect(declaredSemanticsOf(contract)).toMatchObject({ ensemble: true });
  });

  it('非群像动词不声明 ensemble', () => {
    const contract = normalizeSceneContract({
      ...ensembleScene,
      performance: { ...ensembleScene.performance, actions: [{ verb: 'handover' }] },
    });
    expect(contract.ensemble).toBeUndefined();
  });

  it('quoteBindsNumber：quote 必须是旁白片段且恰好绑定该数量', () => {
    expect(quoteBindsNumber(narration, '三只小兔', 3)).toBe(true);
    expect(quoteBindsNumber(narration, '三只小兔', 2)).toBe(false);
    expect(quoteBindsNumber(narration, '森林里', 3)).toBe(false);
  });

  it('合法群像的旁白数字不会被判成 unbound-number', () => {
    const audit = auditSceneContract(ensembleScene, narration);
    expect(codes(audit.problems)).not.toContain('unbound-number');
  });

  it('quote 与数量对不上时记 count-mismatch', () => {
    const mismatched = {
      ...ensembleScene,
      performance: {
        actors: [{ id: 'rabbit', label: '小兔', role: 'helper', count: 2, quote: '三只小兔' }],
        actions: [{ verb: 'walk' }],
      },
    };
    const audit = auditSceneContract(mismatched, narration);
    expect(codes(audit.problems)).toContain('count-mismatch');
  });

  it('群像只由能画多个身体的舞台兑现，其它原生模板必须让位', () => {
    const semantics = declaredSemanticsOf(normalizeSceneContract(ensembleScene));
    expect(hasSemantics(semantics)).toBe(true);
    expect(capabilityOf('dynamic.story-scene')?.consumes.ensemble).toBe(true);
    expect(missingCapabilities(capabilityOf('dynamic.story-scene'), semantics)).toEqual([]);
    expect(missingCapabilities(capabilityOf('science.day-night-cycle'), semantics)).toContain(
      'ensemble',
    );
  });
});
