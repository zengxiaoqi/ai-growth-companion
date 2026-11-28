import {
  CAUTION_LEAD_SEC,
  SCENE_PLAN_CONTRACT_TYPES,
  clauseFrameSpans,
  compileLessonPlans,
  compileScenePlan,
  summarizeScenePlans,
  type ScenePlanInput,
} from '../../src/modules/learning/video/scene-plan';
import { primitiveForPhrase, primitivesInText } from '../../src/modules/learning/video/transform-primitives';
import { resolveVisual } from '../../src/modules/learning/video/visual-lexicon';

const FPS = 30;
const CTX = { fps: FPS, ageGroup: '5-6' };

const node = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  label,
  subject: label,
  role: 'object',
  ...extra,
});

const scene = (overrides: Partial<ScenePlanInput> & Record<string, unknown>): ScenePlanInput =>
  ({
    id: 'scene-1',
    narration: '种子睡在土里。小树慢慢长大。最后长成大树。',
    durationFrames: 300,
    ...overrides,
  }) as ScenePlanInput;

describe('compileScenePlan', () => {
  it('turns a growth graph into a process stage with a declared grow action', () => {
    const plan = compileScenePlan(
      scene({
        sceneGraph: {
          relation: 'growth',
          nodes: [node('n1', '种子'), node('n2', '小树', { swell: 'grow' }), node('n3', '大树')],
        },
        beats: [
          { sentenceIndex: 0, focus: 'n1', reveal: ['n1'], motion: 'stagger' },
          { sentenceIndex: 1, focus: 'n2', reveal: ['n2'], motion: 'swell' },
          { sentenceIndex: 2, focus: 'n3', reveal: ['n3'], motion: 'focus-ring' },
        ],
      }),
      CTX,
    );

    expect(plan.mode).toBe('process');
    expect(plan.layout).toBe('process:axis');
    expect(plan.actions).toHaveLength(1);
    expect(plan.actions[0]).toMatchObject({ nodeId: 'n2', primitive: 'grow' });
    // 动作窗跟随被讲那一拍，而不是整幕
    expect(plan.actions[0].frameSpan).toEqual(plan.beats[1].frameSpan);
    expect(plan.degradations).toEqual([]);
    expect(plan.entities.every((entity) => entity.shape === 'plant')).toBe(true);
  });

  it('maps the closed relation set onto distinct layouts', () => {
    const layouts = {
      cycle: [node('n1', '水'), node('n2', '水蒸气'), node('n3', '云')],
      compare: [node('n1', '气球'), node('n2', '石头')],
      split: [node('n1', '大树'), node('n2', '树根'), node('n3', '树干'), node('n4', '树叶')],
      group: [node('n1', '水果'), node('n2', '苹果'), node('n3', '香蕉')],
    } as const;
    const result = Object.fromEntries(
      Object.entries(layouts).map(([relation, nodes]) => [
        relation,
        compileScenePlan(scene({ sceneGraph: { relation, nodes } }), CTX),
      ]),
    );
    expect(result.cycle.mode).toBe('cycle');
    expect(result.cycle.layout).toBe('cycle:ring');
    expect(result.compare.mode).toBe('compare');
    expect(result.compare.layout).toBe('compare:pair');
    expect(result.split.mode).toBe('flow');
    expect(result.split.layout).toBe('flow:radial');
    expect(result.group.mode).toBe('group');
    expect(result.group.layout).toBe('group:grid');
    expect(new Set(Object.values(result).map((plan) => plan.layout)).size).toBe(4);
  });

  it('only promotes a chain to a process stage when it declares a change', () => {
    const nodes = [node('n1', '泡泡', { swell: 'grow' }), node('n2', '大泡泡')];
    const withSwell = compileScenePlan(
      scene({ sceneGraph: { relation: 'chain', nodes }, beats: [{ sentenceIndex: 0, focus: 'n1', motion: 'swell' }] }),
      CTX,
    );
    expect(withSwell.layout).toBe('process:chain');
    const withPlainNodes = [node('n1', '泡泡'), node('n2', '大泡泡')];
    const withoutSwell = compileScenePlan(scene({ sceneGraph: { relation: 'chain', nodes: withPlainNodes } }), CTX);
    expect(withoutSwell.layout).toBe('flow:chain');
    expect(withoutSwell.actions).toEqual([]);
  });

  it('honors verb labels as data and records legacy derivation separately', () => {
    const byLabel = compileScenePlan(
      scene({
        narration: '先把橡皮筋拉长。再让它缩回。',
        durationFrames: 240,
        sceneGraph: {
          relation: 'chain',
          nodes: [node('n1', '拉长', { subject: '橡皮筋' }), node('n2', '缩回', { subject: '橡皮筋' })],
        },
      }),
      CTX,
    );
    expect(byLabel.actions.map((action) => action.primitive)).toEqual(['stretch', 'shrink']);
    expect(byLabel.degradations).toEqual([]);

    const legacy = compileScenePlan(
      scene({
        narration: '泡泡被吹大。',
        durationFrames: 120,
        sceneGraph: { relation: 'chain', nodes: [node('n1', '泡泡'), node('n2', '大泡泡')] },
      }),
      CTX,
    );
    expect(legacy.actions.map((action) => action.primitive)).toEqual(['grow']);
    expect(legacy.degradations).toContain('legacy-verb:grow:泡泡');
  });

  it('derives one caution per rule from the same clause spans the QA anchor uses', () => {
    const narration = '泡泡不能吞。泡泡太大就会破。';
    const durationFrames = 300;
    const plan = compileScenePlan(scene({ narration, durationFrames }), CTX);
    const spans = clauseFrameSpans(narration, durationFrames);
    expect(spans.map((span) => span.text)).toEqual(['泡泡不能吞', '泡泡太大就会破']);
    expect(plan.cautions.map((cue) => cue.kind)).toEqual(['safety', 'risk']);
    expect(plan.cautions[0]).toMatchObject({ text: '泡泡不能吞', frameSpan: [spans[0].start, spans[0].end] });
    expect(plan.cautions[1].frameSpan[0]).toBe(spans[1].start - FPS * CAUTION_LEAD_SEC);
    expect(plan.cautions[1].frameSpan[0]).toBeLessThan(spans[1].start);
  });

  it('prefers declared cautions over the legacy narration pass', () => {
    const plan = compileScenePlan(
      scene({
        narration: '泡泡不能吞。泡泡太大就会破。',
        cautions: [{ kind: 'risk', text: '会破' }],
      }),
      CTX,
    );
    expect(plan.cautions).toHaveLength(1);
    expect(plan.cautions[0].kind).toBe('risk');
  });

  it('degrades explicitly instead of rendering half a graph', () => {
    const invalid = compileScenePlan(scene({ sceneGraph: { relation: 'bogus' } }), CTX);
    expect(invalid.mode).toBe('show');
    expect(invalid.layout).toBe('show:hero');
    expect(invalid.entities).toEqual([]);
    expect(invalid.degradations).toContain('graph:invalid');

    const missing = compileScenePlan(scene({}), CTX);
    expect(missing.degradations).toContain('graph:missing');
  });

  it('keeps summary rows out of the stage entity list', () => {
    const plan = compileScenePlan(
      scene({
        sceneGraph: { relation: 'compare', nodes: [node('n1', '大'), node('n2', '小')] },
        summaryPoints: [{ title: '大和小' }, { title: '比较' }],
      }),
      CTX,
    );
    expect(plan.entities.filter((entity) => entity.role === 'summary').map((entity) => entity.nodeId))
      .toEqual(['summary-0', 'summary-1']);
  });

  it('derives summary cards from graph entities so they keep real shapes', () => {
    const plan = compileScenePlan(
      scene({
        narration: '它有漂亮的颜色，甜甜的味道。记得吃完丢进垃圾桶哦！',
        sceneGraph: {
          relation: 'group',
          nodes: [node('n1', '泡泡糖'), node('n2', '彩色泡泡糖', { label: '颜色', role: 'abstract' }), node('n3', '泡泡')],
        },
      }),
      CTX,
    );
    const summaries = plan.entities.filter((entity) => entity.role === 'summary');
    expect(summaries.map((entity) => entity.label))
      .toEqual(['泡泡糖', '彩色泡泡糖', '泡泡', '甜甜的味道', '记得吃完丢进垃圾桶哦']);
    // 形状来自图谱实体，而不是渲染期按标题重猜出的 label-card
    expect(summaries[0].shape).toBe('block');
    // 抽象节点（颜色）画的是彩虹弧，但卡名是「彩色泡泡糖」——画糖块才和标题对得上
    expect(plan.entities.find((entity) => entity.nodeId === 'n2')?.shape).toBe('color-band');
    expect(summaries[1].shape).toBe('block');
    expect(summaries[1].sourceId).toBe('n2');
    expect(summaries[1].detail).toContain('颜色');
    // 安全分句按词表解析成垃圾图标，不是首字文本卡
    expect(summaries[4].shape).toBe('bin');
  });

  it('prefers declared summary points and inherits the source entity visual', () => {
    const plan = compileScenePlan(
      scene({
        sceneGraph: { relation: 'group', nodes: [node('n1', '泡泡'), node('n2', '草莓'), node('n3', '苹果')] },
        summaryPoints: [{ title: '泡泡' }, { title: '草莓真甜' }],
      }),
      CTX,
    );
    const summaries = plan.entities.filter((entity) => entity.role === 'summary');
    expect(summaries.map((entity) => entity.sourceId)).toEqual(['n1', 'n2']);
    expect(summaries[1].shape).toBe('fruit-round');
  });

  it('takes the size modifier from narration for both label and scale', () => {
    const plan = compileScenePlan(
      scene({
        narration: '嚼一嚼还能吹出大泡泡。',
        sceneGraph: {
          relation: 'group',
          nodes: [node('n1', '泡泡糖'), node('n2', '泡泡'), node('n3', '味道')],
        },
      }),
      CTX,
    );
    const bubble = plan.entities.find((entity) => entity.nodeId === 'n2');
    expect(bubble?.label).toBe('大泡泡');
    expect(bubble?.scale).toBe(1.35);
    expect(plan.entities.find((entity) => entity.nodeId === 'n1')?.scale).toBeUndefined();
    // 入场帧按序错开，第一件主体在开场就位
    const enters = plan.entities.filter((entity) => entity.enter !== undefined).map((entity) => entity.enter as number);
    expect(Math.min(...enters)).toBeLessThanOrEqual(8);
  });

  it('moves focus off a category node to the member the sentence names', () => {
    const plan = compileScenePlan(
      scene({
        narration: '小朋友，这是泡泡糖。嚼一嚼还能吹出大泡泡。',
        sceneGraph: {
          relation: 'split',
          nodes: [
            node('n1', '泡泡糖'),
            node('n2', '颜色', { label: '颜色', subject: '彩色泡泡糖' }),
            node('n3', '泡泡', { subject: '草莓味泡泡糖' }),
          ],
        },
        beats: [
          { sentenceIndex: 0, focus: 'n1', reveal: ['n1'], motion: 'stagger' },
          { sentenceIndex: 1, focus: 'n1', reveal: ['n2', 'n3'], motion: 'focus-ring' },
        ],
      }),
      CTX,
    );
    expect(plan.beats[0].focus).toBe('n1');
    expect(plan.beats[1].focus).toBe('n3');
  });

  it('enters the stage no later than the clause that names it', () => {
    const plan = compileScenePlan(
      scene({
        narration: '泡泡糖是粉色的。它甜甜的。',
        sceneGraph: { relation: 'group', nodes: [node('n1', '盒子'), node('n2', '泡泡糖'), node('n3', '甜味')] },
      }),
      CTX,
    );
    expect(plan.entities.find((entity) => entity.nodeId === 'n2')?.enter).toBe(0);
  });

  it('adds the topic subject to a flow scene whose graph left it out', () => {
    const plan = compileScenePlan(
      scene({
        topic: '神奇的泡泡糖',
        narration: '泡泡糖为什么甜甜的？因为里面加了糖和果汁。嚼的时候，甜味就慢慢跑出来。',
        durationFrames: 327,
        sceneGraph: {
          relation: 'split',
          nodes: [node('n1', '糖'), node('n2', '果汁'), node('n3', '甜味', { role: 'abstract' })],
        },
        beats: [
          { sentenceIndex: 0, focus: 'n1', reveal: ['n1'], motion: 'focus-ring' },
          { sentenceIndex: 1, focus: 'n1', reveal: ['n1', 'n2'], motion: 'stagger' },
          { sentenceIndex: 1, focus: 'n2', reveal: ['n1', 'n2'], motion: 'focus-ring' },
          { sentenceIndex: 2, focus: 'n3', reveal: ['n3'], motion: 'trace-on' },
        ],
      }),
      CTX,
    );
    const stage = plan.entities.filter((entity) => entity.role !== 'summary');
    expect(plan.mode).toBe('flow');
    expect(stage[0]).toMatchObject({ nodeId: 'subject-carrier', label: '泡泡糖', shape: 'block', enter: 0 });
    expect(plan.beats[0].focus).toBe('subject-carrier');
    expect(plan.beats[0].reveal).toContain('subject-carrier');
    expect(plan.degradations).toContain('subject:carrier-added');
    // 「糖和果汁」那句点了别的实体，焦点不能被主题抢走
    expect(plan.beats[1].focus).toBe('n1');
  });

  it('never injects the subject carrier into compare or process stages', () => {
    const compare = compileScenePlan(
      scene({
        topic: '神奇的泡泡糖',
        narration: '拉一拉泡泡糖，它变长了。松手，它又缩回去。',
        sceneGraph: {
          relation: 'compare',
          nodes: [node('n1', '拉长', { subject: '泡泡糖' }), node('n2', '缩回', { subject: '泡泡糖' })],
        },
      }),
      CTX,
    );
    expect(compare.mode).toBe('compare');
    expect(compare.entities.some((entity) => entity.nodeId === 'subject-carrier')).toBe(false);
    expect(compare.degradations).not.toContain('subject:carrier-added');
    // 动作卡是状态的「样子」：「拉长」更长更细、「缩回」更短更粗，不靠动画进度区分
    expect(compare.entities.find((entity) => entity.label === '拉长')?.trend).toBe('expand');
    expect(compare.entities.find((entity) => entity.label === '缩回')?.trend).toBe('contract');

    const process = compileScenePlan(
      scene({
        topic: '神奇的泡泡糖',
        narration: '泡泡糖越吹越大。最后吹成一个大泡泡。',
        sceneGraph: {
          relation: 'growth',
          nodes: [node('n1', '小糖', { swell: 'grow' }), node('n2', '中泡泡'), node('n3', '大泡泡')],
        },
      }),
      CTX,
    );
    expect(process.mode).toBe('process');
    expect(process.entities.some((entity) => entity.nodeId === 'subject-carrier')).toBe(false);
  });

  it('does not duplicate a subject the graph already renders', () => {
    const plan = compileScenePlan(
      scene({
        topic: '神奇的泡泡糖',
        narration: '泡泡糖有漂亮的颜色，也有好闻的味道。',
        sceneGraph: { relation: 'group', nodes: [node('n1', '泡泡糖'), node('n2', '颜色'), node('n3', '味道')] },
      }),
      CTX,
    );
    const subjects = plan.entities.filter(
      (entity) => entity.label === '泡泡糖' && entity.role !== 'summary',
    );
    expect(subjects).toHaveLength(1);
    expect(plan.entities.some((entity) => entity.nodeId === 'subject-carrier')).toBe(false);
  });

  it('rotates focus through every member a single sentence names', () => {
    const plan = compileScenePlan(
      scene({
        narration: '粉红色是草莓味，黄色是柠檬味。',
        sceneGraph: {
          relation: 'group',
          nodes: [node('n1', '粉红色'), node('n2', '黄色'), node('n3', '蓝色')],
        },
        beats: [{ sentenceIndex: 0, focus: 'n1', reveal: ['n1', 'n2', 'n3'], motion: 'stagger' }],
        durationFrames: 300,
      }),
      CTX,
    );
    const focuses = plan.beats.map((beat) => beat.focus);
    expect(focuses).toEqual(['n1', 'n2']);
    // 子拍只切分时间窗，不重排画面实体
    expect(plan.beats[0].frameSpan[0]).toBe(0);
    expect(plan.beats[1].frameSpan[1]).toBe(300);
  });

  it('keeps the action shape for action-only nodes and tags copula properties', () => {
    const plan = compileScenePlan(
      scene({
        topic: '泡泡糖',
        narration: '粉红色是草莓味。轻轻一拉，泡泡糖就拉长啦。',
        sceneGraph: {
          relation: 'chain',
          nodes: [node('n1', '粉红色'), node('n2', '拉长', { subject: '泡泡糖' })],
        },
      }),
      CTX,
    );
    const pink = plan.entities.find((entity) => entity.nodeId === 'n1');
    expect(pink?.detail).toBe('草莓味');
    const stretch = plan.entities.find((entity) => entity.nodeId === 'n2');
    expect(stretch?.placeholder).toBe(true);
    // 保留动作形状（可变形条 + 双向箭头），换成主题的静态形状就没有"拉"的画面了
    expect(stretch?.shape).toBe('elastic');
    // 但动作形要带着主体：糖块 + 箭头，儿童才知道什么在被拉长
    expect(stretch?.subjectShape).toBe('block');
    expect(plan.actions.some((action) => action.nodeId === 'n2' && action.primitive === 'stretch')).toBe(true);
  });

  it('does not rotate focus onto a topic word mentioned inside an action clause', () => {
    const plan = compileScenePlan(
      scene({
        topic: '泡泡糖',
        narration: '吹泡泡要先把泡泡糖嚼软。再用舌头把它压成小圆片。',
        sceneGraph: {
          relation: 'chain',
          nodes: [
            node('n1', '嚼软', { subject: '泡泡糖' }),
            node('n2', '小圆片', { subject: '泡泡糖片' }),
            node('n3', '大泡泡', { subject: '泡泡' }),
          ],
        },
        beats: [
          { sentenceIndex: 0, focus: 'n3', motion: 'focus-ring' },
          { sentenceIndex: 1, focus: 'n2', motion: 'focus-ring' },
        ],
        durationFrames: 240,
      }),
      CTX,
    );
    // 「吹泡泡」里的「泡泡」不是这一步的主体：第一句只点名「嚼软」，不拆子拍
    expect(plan.beats.filter((beat) => beat.sentenceIndex === 0)).toHaveLength(1);
    expect(plan.beats[0].focus).toBe('n1');
  });

  it('paints summary cards from their own name when the source is an abstract concept', () => {
    const plan = compileScenePlan(
      scene({
        topic: '泡泡糖',
        narration: '它有漂亮的颜色，还能拉长的弹性。',
        sceneGraph: {
          relation: 'group',
          nodes: [
            node('n1', '泡泡糖'),
            node('n2', '颜色', { role: 'abstract', subject: '彩色泡泡糖' }),
            node('n3', '弹性', { role: 'abstract', subject: '拉长的泡泡糖' }),
          ],
        },
        summaryPoints: [{ title: '彩色泡泡糖' }, { title: '拉长的泡泡糖' }],
      }),
      CTX,
    );
    const summaries = plan.entities.filter((entity) => entity.role === 'summary');
    expect(summaries[0].shape).toBe('block');
    expect(summaries[1].shape).toBe('elastic');
    expect(summaries[1].subjectShape).toBe('block');
  });

  it('is deterministic for identical input', () => {
    const input = scene({
      sceneGraph: { relation: 'growth', nodes: [node('n1', '种子'), node('n2', '大树', { swell: 'grow' })] },
    });
    expect(JSON.stringify(compileScenePlan(input, CTX))).toBe(JSON.stringify(compileScenePlan(input, CTX)));
  });
});

describe('compileLessonPlans', () => {
  it('never repeats a group grid back-to-back', () => {
    const group = (id: string) =>
      scene({
        id,
        sceneGraph: { relation: 'group', nodes: [node('n1', '水果'), node('n2', '苹果'), node('n3', '香蕉')] },
      });
    const plans = compileLessonPlans([group('scene-1'), group('scene-2'), group('scene-3')], CTX);
    expect(plans.map((plan) => plan.layout)).toEqual(['group:grid', 'group:spotlight', 'group:grid']);
    expect(plans[1].degradations).toContain('layout:group-repeat');
  });

  it('summarizes the deterministic regression metrics', () => {
    const plans = compileLessonPlans(
      [
        scene({
          id: 'scene-1',
          narration: '泡泡不能吞。',
          sceneGraph: { relation: 'chain', nodes: [node('n1', '泡泡', { swell: 'grow' }), node('n2', '大泡泡')] },
          beats: [{ sentenceIndex: 0, focus: 'n1', motion: 'swell' }],
        }),
        scene({ id: 'scene-2', narration: '泡泡被吹大。', sceneGraph: { relation: 'chain', nodes: [node('n1', '泡泡'), node('n2', '大泡泡')] } }),
      ] as ScenePlanInput[],
      CTX,
    );
    const metrics = summarizeScenePlans(plans);
    expect(metrics.scenes).toBe(2);
    expect(metrics.modeCounts.process).toBe(2);
    expect(metrics.actionScenes).toBe(2);
    expect(metrics.declaredActionScenes).toBe(1);
    expect(metrics.legacyActionScenes).toBe(1);
    expect(metrics.cautionScenes).toBe(1);
    expect(metrics.layoutCount).toBe(1);
  });
});

describe('contract and table exports', () => {
  it('publishes a closed motion union and the plan types into contract.ts', () => {
    expect(SCENE_PLAN_CONTRACT_TYPES).toContain('export type MotionPreset = "focus-ring"');
    expect(SCENE_PLAN_CONTRACT_TYPES).toContain('export type TransformPrimitive = "grow"');
    expect(SCENE_PLAN_CONTRACT_TYPES).not.toContain('motion: string');
    expect(SCENE_PLAN_CONTRACT_TYPES).toContain('motion: MotionPreset');
    expect(SCENE_PLAN_CONTRACT_TYPES).toContain('export type ScenePlan = {');
    expect(SCENE_PLAN_CONTRACT_TYPES).toContain('subjectShape?: string');
  });

  it('keeps verb matching ordered and free of lesson names', () => {
    expect(primitiveForPhrase('把面团压扁')).toBe('compress');
    expect(primitiveForPhrase('冰淇淋化掉了')).toBe('melt');
    expect(primitiveForPhrase('胀破的气球')).toBe('break');
    expect(primitiveForPhrase('今天天气很好')).toBeUndefined();
    expect(primitivesInText('先融化，再倒进杯子里')).toEqual(['melt', 'pour']);
    expect(primitiveForPhrase('泡泡糖')).toBeUndefined();
  });

  it('resolves vocabulary through data, never through topic branches', () => {
    expect(resolveVisual('粉色泡泡糖')).toMatchObject({ shape: 'block', tint: '#F783AC' });
    expect(resolveVisual('布丁', { category: 'food' })).toMatchObject({ shape: 'fruit-round' });
    expect(resolveVisual('神秘能量')).toMatchObject({ shape: 'label-card' });
    expect(resolveVisual('小水珠')).toMatchObject({ shape: 'liquid-drop' });
  });
});