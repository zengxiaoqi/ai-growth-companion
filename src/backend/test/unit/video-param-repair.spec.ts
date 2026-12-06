import { VideoParamRepairService } from '../../src/modules/learning/video-param-repair.service';
import type { VisualQaVerdict } from '../../src/modules/learning/visual-qa.service';
import type { SceneGraph } from '../../src/modules/learning/video/scene-graph';

/**
 * 参数修复是 QA gate 的唯一自动修改面，必须比创作路径更保守：
 * 只接 blocker/major 且 fixTarget=dsl 的非结构性问题；LLM 产物逐项校验；
 * 任何失败都收敛为 null（保留原片），绝不把脏参数带进重渲。
 */

const GRAPH: SceneGraph = {
  relation: 'cycle',
  nodes: [
    { id: 'n1', label: '水', subject: '小水滴', role: 'object' },
    { id: 'n2', label: '水蒸气', subject: '水蒸气', role: 'abstract', sign: 'rise' },
    { id: 'n3', label: '云', subject: '云朵', role: 'object' },
  ],
};

const NARRATION = '小水滴被太阳晒热了。它变成水蒸气往上跑。云又变回小水滴落下来。';

function makeScene(beats?: any[]) {
  return {
    title: '水循环',
    narration: NARRATION,
    durationSec: 9,
    sceneGraph: GRAPH as unknown as Record<string, unknown>,
    beats: beats ?? [
      { sentenceIndex: 0, focus: 'n1', motion: 'focus-ring' },
      { sentenceIndex: 1, focus: 'n2', motion: 'swell' },
      { sentenceIndex: 2, focus: 'n3', motion: 'orbit' },
    ],
  };
}

function verdictWith(issues: VisualQaVerdict['issues']): VisualQaVerdict {
  return {
    score: 55,
    passed: false,
    model: 'test-vision',
    framesReviewed: 6,
    perScene: [],
    issues,
  };
}

const BLOCKER = {
  sceneId: 'scene-1',
  issue: '水蒸气没有成为焦点',
  severity: 'blocker' as const,
  fixTarget: 'dsl' as const,
  fixHint: '给水蒸气加 focus-ring',
};

function makeService(generateStreaming: jest.Mock) {
  return new VideoParamRepairService({ generateStreaming } as any);
}

describe('VideoParamRepairService / 旁白对齐', () => {
  const makeShareScene = () => ({
    title: '分享积木',
    narration: '小熊在草地上拍皮球，旁边有两只小兔。',
    setting: { timeOfDay: 'day' as const, venue: 'meadow' },
    props: [
      { name: '皮球', place: 'hand' },
      { name: '小兔', count: 2, quote: '两只小兔' },
    ],
    performance: {
      actions: [{ verb: 'hold', actors: [{ id: 'bear', label: '小熊' }], propId: '皮球' }],
    },
    durationSec: 6,
  });

  const NARRATION_ISSUE = {
    sceneId: 'scene-1',
    issue: '旁白说"小熊在草地上拍皮球"，但画面里没有拍球动作，图文不符',
    severity: 'blocker' as const,
    fixTarget: 'dsl' as const,
    fixHint: '让旁白只讲画面能演出的内容',
  };

  it('图文不符会触发一次修复，旁白只改写质检点名的场景', async () => {
    const generateJson = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({
          scenes: [{ index: 0, narration: '小熊在草地上抱着皮球，旁边有两只小兔。' }],
        }),
      );
    const result = await makeService(generateJson).repair(
      { scenes: [makeShareScene()] },
      verdictWith([NARRATION_ISSUE]),
      '5-6',
    );
    expect(generateJson).toHaveBeenCalledTimes(1);
    expect(result!.scenes[0].narration).toBe('小熊在草地上抱着皮球，旁边有两只小兔。');
  });

  it('没被质检点名的场景，旁白补丁被忽略（不调旁白逻辑造成误伤）', async () => {
    const generateJson = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [
          { index: 0, narration: '小熊在草地上抱着皮球，旁边有两只小兔。' },
          { index: 1, narration: '这一句不该被采纳。' },
        ],
      }),
    );
    const result = await makeService(generateJson).repair(
      { scenes: [makeShareScene(), { ...makeShareScene(), title: '第二幕' }] },
      verdictWith([NARRATION_ISSUE]),
      '5-6',
    );
    expect(result!.scenes[1].narration).toBe('小熊在草地上拍皮球，旁边有两只小兔。');
  });

  it('改写弄丢 quote 原文片段时拒绝（画面按声明、旁白按新词就是再次错位）', async () => {
    const generateJson = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({
          scenes: [{ index: 0, narration: '小熊在草地上抱着皮球，小兔在旁边看着。' }],
        }),
      );
    const result = await makeService(generateJson).repair(
      { scenes: [makeShareScene()] },
      verdictWith([NARRATION_ISSUE]),
      '5-6',
    );
    expect(result).toBeNull();
  });

  it('改写引入新的契约问题（未绑定的数字）时拒绝', async () => {
    const generateJson = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [{ index: 0, narration: '小熊在草地上拍3次皮球，旁边有两只小兔。' }],
      }),
    );
    const result = await makeService(generateJson).repair(
      { scenes: [makeShareScene()] },
      verdictWith([NARRATION_ISSUE]),
      '5-6',
    );
    expect(result).toBeNull();
  });

  it('把别的场景的动作搬进本幕（拍球写进总结幕）时拒绝', async () => {
    const summaryScene = {
      title: '分享真快乐',
      narration: '把玩具分享给朋友，快乐变得更多。',
      setting: { timeOfDay: 'day' as const, venue: 'classroom' },
      props: [{ name: '玩具', place: 'hand' }],
      performance: {
        actors: [{ id: 'bear', label: '小熊' }],
        actions: [{ verb: 'hold', propId: '玩具' }],
      },
      durationSec: 6,
    };
    const generateJson = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({
          scenes: [
            { index: 0, narration: '小熊拍着皮球，皮球一跳一跳真好玩。' },
          ],
        }),
      );
    const result = await makeService(generateJson).repair(
      { scenes: [summaryScene] },
      verdictWith([{ ...NARRATION_ISSUE, issue: '旁白说"小熊拍着皮球"，但画面里没有拍球动作，图文不符' }]),
      '5-6',
    );
    expect(result).toBeNull();
  });

  it('旁白说拿着积木、但本幕道具不承载时拒绝（手里是空的）', async () => {
    const scene = {
      title: '一个人玩',
      narration: '小熊走过来，在角落里坐下。',
      setting: { timeOfDay: 'day' as const, venue: 'classroom' },
      props: [{ name: '积木', place: 'floor' }],
      performance: {
        actors: [{ id: 'bear', label: '小熊' }],
        actions: [{ verb: 'walk' }, { verb: 'sit', propId: '积木' }],
      },
      durationSec: 6,
    };
    const generateJson = jest
      .fn()
      .mockResolvedValue(
        JSON.stringify({ scenes: [{ index: 0, narration: '小熊拿着积木站在中间。' }] }),
      );
    const result = await makeService(generateJson).repair(
      { scenes: [scene] },
      verdictWith([{ ...NARRATION_ISSUE, issue: '旁白和画面里的角色动作不一致，图文不符' }]),
      '5-6',
    );
    expect(result).toBeNull();
  });

  const VENUE_ISSUE = {
    sceneId: 'scene-1',
    issue: '旁白说"在草地上"，但画面是室内房间，场景与旁白不符',
    severity: 'blocker' as const,
    fixTarget: 'asset' as const,
    fixHint: '把场景换成草地，或修改旁白',
  };

  it('venue 补丁落在 v2 setting 上；night 不是场地，拒绝', async () => {
    const toClassroom = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, venue: 'classroom' }] }));
    const accepted = await makeService(toClassroom).repair(
      { scenes: [makeShareScene()] },
      verdictWith([VENUE_ISSUE]),
      '5-6',
    );
    expect(accepted!.scenes[0].setting).toEqual({ timeOfDay: 'day', venue: 'classroom' });

    const toNight = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, venue: 'night' }] }));
    const rejected = await makeService(toNight).repair(
      { scenes: [makeShareScene()] },
      verdictWith([VENUE_ISSUE]),
      '5-6',
    );
    expect(rejected).toBeNull();
  });

  it('只有动作不符、没有场景不符时，venue 补丁被忽略', async () => {
    const generateJson = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, venue: 'forest' }] }));
    const result = await makeService(generateJson).repair(
      { scenes: [makeShareScene()] },
      verdictWith([NARRATION_ISSUE]),
      '5-6',
    );
    expect(result).toBeNull();
  });

  it('没有 v2 setting 的场景不凭空造场地', async () => {
    const scene = { ...makeShareScene() } as any;
    delete scene.setting;
    const generateJson = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, venue: 'meadow' }] }));
    const result = await makeService(generateJson).repair(
      { scenes: [scene] },
      verdictWith([VENUE_ISSUE]),
      '5-6',
    );
    expect(result).toBeNull();
  });
});

describe('VideoParamRepairService', () => {
  it('只有 minor、asset 或 code 类问题时不调 LLM，直接 null', async () => {
    const generateJson = jest.fn();
    const service = makeService(generateJson);
    const result = await service.repair(
      { scenes: [makeScene()] },
      verdictWith([
        { ...BLOCKER, severity: 'minor' },
        { ...BLOCKER, fixTarget: 'asset' },
        { ...BLOCKER, fixTarget: 'code' },
      ]),
      '5-6',
    );
    expect(result).toBeNull();
    expect(generateJson).not.toHaveBeenCalled();
  });

  it('主体缺失、模板错误和布局问题不可参数化，不调 LLM', async () => {
    const generateJson = jest.fn();
    const service = makeService(generateJson);
    const result = await service.repair(
      { scenes: [makeScene()] },
      verdictWith([
        { ...BLOCKER, issue: '主体缺失，画面里没有蜗牛', fixTarget: 'asset' },
        { ...BLOCKER, issue: '模板错误，选择了水循环模板', fixTarget: 'dsl' },
        { ...BLOCKER, issue: '文字溢出且遮挡主体', fixTarget: 'code' },
        { ...BLOCKER, issue: '主体完全缺席，画面里没有任何泡泡糖', fixTarget: 'dsl' },
        { ...BLOCKER, issue: '讲解主体完全未出现，只剩通用装饰图标', fixTarget: 'dsl' },
      ]),
      '5-6',
    );
    expect(result).toBeNull();
    expect(generateJson).not.toHaveBeenCalled();
  });

  it('英文结构性问题同样不可参数化，不调 LLM', async () => {
    const generateJson = jest.fn();
    const result = await makeService(generateJson).repair(
      { scenes: [makeScene()] },
      verdictWith([
        { ...BLOCKER, issue: 'Missing subject in the rendered frame', fixTarget: 'asset' },
        { ...BLOCKER, issue: 'Template mismatch for the requested topic', fixTarget: 'dsl' },
        { ...BLOCKER, issue: 'Layout overflow occludes the main subject', fixTarget: 'code' },
      ]),
      '5-6',
    );
    expect(result).toBeNull();
    expect(generateJson).not.toHaveBeenCalled();
  });

  it('合法补丁被合并：beats 过 sanitize、accent/background 覆盖生效', async () => {
    const generateJson = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [
          {
            index: 0,
            beats: [
              { sentenceIndex: 0, focus: 'n1', motion: 'focus-ring' },
              { sentenceIndex: 1, focus: 'n2', motion: 'swell' },
              { sentenceIndex: 2, focus: 'n3', motion: 'orbit' },
            ],
            accentColor: '#ff8800',
            backgroundStyle: 'neutral',
          },
        ],
      }),
    );
    const service = makeService(generateJson);
    const result = await service.repair({ scenes: [makeScene()] }, verdictWith([BLOCKER]), '5-6');
    expect(result).not.toBeNull();
    const scene = result!.scenes[0];
    expect(scene.accentColor).toBe('#ff8800');
    expect(scene.backgroundStyle).toBe('neutral');
    expect(scene.beats!.length).toBe(3);
    expect(scene.beats!.every((b) => b.sentenceIndex >= 0 && b.sentenceIndex <= 2)).toBe(true);
  });

  it('修复轮只改 beats/背景/强调色，新契约字段原样保留（§3.1 #9）', async () => {
    // 修复轮只允许动三类参数。若这里把 setting/props/track/animationTemplate
    // 重建成新对象时漏字段，契约会在"QA 不通过 → 修一轮"这条路径上被静默丢掉，
    // 修复后的重渲因此画不出主角声明的承载关系与数量。
    const generateJson = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [
          {
            index: 0,
            beats: [
              { sentenceIndex: 0, focus: 'n1', motion: 'focus-ring' },
              { sentenceIndex: 1, focus: 'n2', motion: 'swell' },
              { sentenceIndex: 2, focus: 'n3', motion: 'orbit' },
            ],
          },
        ],
      }),
    );
    const scene = {
      ...makeScene(),
      setting: { timeOfDay: 'night' },
      props: [
        { name: '绘本', affords: 'page' },
        {
          name: '小鸭',
          place: 'in',
          anchor: '绘本',
          state: { kind: 'full', contents: '小鸭' },
          count: 2,
          quote: '两只小鸭',
        },
      ],
      track: { cells: ['1', '2', '3'], quote: '一、二、三' },
      animationTemplate: {
        id: 'action.track',
        params: { cells: ['1', '2', '3'], quote: '一、二、三' },
        templateReason: '一、二、三',
      },
    } as any;
    const result = await makeService(generateJson).repair(
      { scenes: [scene] },
      verdictWith([BLOCKER]),
      '5-6',
    );
    expect(result).not.toBeNull();
    const repaired = result!.scenes[0] as any;
    expect(repaired.setting).toEqual(scene.setting);
    expect(repaired.props).toEqual(scene.props);
    expect(repaired.track).toEqual(scene.track);
    expect(repaired.animationTemplate).toEqual(scene.animationTemplate);
  });

  it('越界 index、非法颜色、非法背景一律丢弃', async () => {
    const generateJson = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [
          { index: 5, accentColor: '#123456' },
          { index: 0, accentColor: 'red', backgroundStyle: 'forest' },
        ],
      }),
    );
    const service = makeService(generateJson);
    const result = await service.repair({ scenes: [makeScene()] }, verdictWith([BLOCKER]), '5-6');
    expect(result).toBeNull();
  });

  it('环境背景不会被"修"成纯白底：plain 只当降级，neutral 照常放行', async () => {
    const scene = { ...makeScene(), backgroundStyle: 'environment' as const };

    // plain = SceneBackground 里的一块 #fff。把公园背景改成它，天空草地树全没了。
    const toPlain = jest.fn().mockResolvedValue(
      JSON.stringify({
        scenes: [
          {
            index: 0,
            beats: [
              { sentenceIndex: 0, focus: 'n1', motion: 'focus-ring' },
              { sentenceIndex: 1, focus: 'n2', motion: 'swell' },
              { sentenceIndex: 2, focus: 'n3', motion: 'orbit' },
            ],
            backgroundStyle: 'plain',
          },
        ],
      }),
    );
    const rejected = await makeService(toPlain).repair(
      { scenes: [{ ...scene }] },
      verdictWith([BLOCKER]),
      '5-6',
    );
    expect(rejected!.scenes[0].backgroundStyle).toBe('environment');

    // 同一个位置改成 neutral 是可以的：有主题柔光，不是白板
    const toNeutral = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, backgroundStyle: 'neutral' }] }));
    const accepted = await makeService(toNeutral).repair(
      { scenes: [{ ...scene }] },
      verdictWith([BLOCKER]),
      '5-6',
    );
    expect(accepted!.scenes[0].backgroundStyle).toBe('neutral');
  });

  it('LLM 没听话时兜底网补齐未点名节点的 focus-ring', async () => {
    const generateJson = jest.fn().mockResolvedValue('{}');
    const service = makeService(generateJson);
    const partial = makeScene([{ sentenceIndex: 0, focus: 'n1', motion: 'focus-ring' }]);
    const result = await service.repair({ scenes: [partial] }, verdictWith([BLOCKER]), '5-6');
    expect(result).not.toBeNull();
    const focused = new Set(result!.scenes[0].beats!.map((b) => b.focus));
    expect(focused.has('n2')).toBe(true);
    expect(focused.has('n3')).toBe(true);
  });

  it('LLM 调用失败不抛错：全覆盖场景收敛为 null', async () => {
    const generateJson = jest.fn().mockRejectedValue(new Error('gateway dropped'));
    const service = makeService(generateJson);
    const result = await service.repair({ scenes: [makeScene()] }, verdictWith([BLOCKER]), '5-6');
    expect(result).toBeNull();
  });

  it('不修改原分镜（重渲失败时原片仍可放行）', async () => {
    const generateJson = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ scenes: [{ index: 0, accentColor: '#00ff00' }] }));
    const service = makeService(generateJson);
    const original: any = makeScene();
    const originalBeats = original.beats;
    await service.repair({ scenes: [original] }, verdictWith([BLOCKER]), '5-6');
    expect(original.accentColor).toBeUndefined();
    expect(original.beats).toBe(originalBeats);
  });
});
