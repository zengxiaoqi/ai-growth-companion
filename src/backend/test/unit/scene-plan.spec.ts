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