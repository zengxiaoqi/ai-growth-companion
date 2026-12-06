/**
 * 分镜生成的「旁白 ↔ 画面节点」闭环测试。
 *
 * 钉住两件事，都是实测逼出来的：
 * 1) 首轮有节点没被旁白念到，必须带话术重试（否则模型不知道自己错了）；
 * 2) 重试是"整份重掷"而不是定点修补——实测有样本从缺 2 个变成缺 6 个，
 *    所以必须留缺口最少的那份，不能让更差的覆盖更好的。
 */

import { GenerateVideoContentTool } from '../../src/agent-framework/tools/impl/generate-video-content';
import type { VideoStoryboard } from '../../src/agent-framework/tools/impl/generate-video-content';
import { TERMINAL_VERBS } from '../../src/modules/learning/video/scene-interaction';

type SceneSpec = { narration: string; nodes: string[] };

/** 造一份合法分镜 JSON（≥3 场景，chain 图每屏 2-3 个节点） */
function storyboardJson(tag: string, scenes: SceneSpec[], relation = 'chain'): string {
  return JSON.stringify({
    title: '测试课',
    visualTheme: {},
    scenes: scenes.map((s, i) => ({
      id: `scene-${i + 1}`,
      title: `${tag}${i + 1}`,
      narration: s.narration,
      sceneGraph: {
        relation,
        nodes: s.nodes.map((label, j) => ({
          id: `n${j + 1}`,
          label,
          subject: label,
          role: 'object',
        })),
      },
    })),
  });
}

/** 三屏都干净：每个节点都被念到 */
const CLEAN: SceneSpec[] = [
  { narration: '青草被兔子吃掉。', nodes: ['青草', '兔子'] },
  { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
  { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
];

/** 一屏有节点没被念到（「白云」旁白里没有） */
const ONE_MISS: SceneSpec[] = [
  { narration: '水汽飞到天上。', nodes: ['水汽', '白云'] },
  { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
  { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
];

/** 三屏全都缺（旁白只剩一个词） */
const MANY_MISS: SceneSpec[] = [
  { narration: '水汽飞到天上。', nodes: ['水汽', '白云'] },
  { narration: '兔子被狐狸盯上。', nodes: ['兔子', '乌云'] },
  { narration: '它们排成一条链子。', nodes: ['兔子', '闪电'] },
];

function makeTool(responses: string[]) {
  let calls = 0;
  // 工具现在走 generateStreaming（流式累积），两条路共用一个 mock：
  // 断言看的是"发了几次请求、每次的 prompt"，与底层是流式还是整包无关。
  const generate = jest.fn(async () => responses[Math.min(calls++, responses.length - 1)]);
  const llm = {
    authorModel: 'fake',
    generate,
    generateStreaming: generate,
  };
  const tool = new GenerateVideoContentTool(llm as any);
  return { tool, llm };
}

describe('generateVideoContent · 画面节点必须被旁白念到', () => {
  it('首轮就干净时只调一次模型，不重试', async () => {
    const { tool, llm } = makeTool([storyboardJson('A', CLEAN), storyboardJson('B', MANY_MISS)]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(1);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('A1');
  });

  it('首轮有缺口会带话术重试，第二轮干净的胜出', async () => {
    const { tool, llm } = makeTool([storyboardJson('A', ONE_MISS), storyboardJson('B', CLEAN)]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
    // 第二轮提示词里必须带上第一轮的具体缺失，否则模型只会原样再交一遍
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('Previous issues');
    expect(secondPrompt).toContain('白云');
  });

  it('重试掷得更差时保留首轮，不让更差的覆盖更好的', async () => {
    const { tool, llm } = makeTool([storyboardJson('A', ONE_MISS), storyboardJson('B', MANY_MISS)]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(3); // 用尽重试次数
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('A1');
  });

  it('两份都是"1 个场景有问题"时，留缺节点更少的那份', async () => {
    // 留优曾经按"有问题的场景数"比：两份都只有 1 个场景出问题就判平，
    // 于是保留先到的那份——哪怕它一屏缺 3 个节点、后一份只缺 1 个。
    // 按节点数比才分得出高低。
    const missThree: SceneSpec[] = [
      { narration: '水汽飞到天上。', nodes: ['水汽', '白云', '彩虹', '闪电'] },
      { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
      { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
    ];
    const missOne: SceneSpec[] = [
      { narration: '水汽飞到天上。', nodes: ['水汽', '白云'] },
      { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
      { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
    ];
    const { tool } = makeTool([
      storyboardJson('A', missThree),
      storyboardJson('B', missOne),
      storyboardJson('C', missOne),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
  });
});

/**
 * 一屏塞太多概念：覆盖率审计对这一档是失明的。
 *
 * group 一屏 9 个节点（三组颜色 × 三个水果）时，每个名字都被念到了——覆盖率 100%，
 * 首轮就能"通过"。但旁白只能是「苹果和草莓是红色的，香蕉和柠檬是黄色的，葡萄和蓝莓
 * 是紫色的」，六个名字挤在一屏里，孩子抓不住任何一个，卡片也来不及逐个点亮。
 * 所以密度必须单独进重试条件，否则这类分镜永远是首轮即放行。
 */
describe('generateVideoContent · 一屏不要塞太多概念', () => {
  /** 6 个节点全被念到：覆盖没问题，只是挤 */
  const CROWDED: SceneSpec[] = [
    {
      narration: '苹果、草莓、香蕉、柠檬、葡萄和蓝莓都是水果。',
      nodes: ['水果', '苹果', '草莓', '香蕉', '柠檬', '葡萄'],
    },
    { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
    { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
  ];

  it('覆盖满分但一屏 6 个节点，仍要重试', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', CROWDED, 'group'),
      storyboardJson('B', CLEAN),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
  });

  it('回喂话术要说"拆成两屏"，不能只说"节点太多"', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', CROWDED, 'group'),
      storyboardJson('B', CLEAN),
    ]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('拆成两屏');
    expect(secondPrompt).toContain('不要靠删节点');
  });

  it('5 个节点（类别 + 4 个成员）是上限，不触发重试', async () => {
    const ok: SceneSpec[] = [
      {
        narration: '苹果、香蕉、葡萄和草莓都是水果。',
        nodes: ['水果', '苹果', '香蕉', '葡萄', '草莓'],
      },
      { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
      { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
    ];
    const { tool, llm } = makeTool([storyboardJson('A', ok, 'group')]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(1);
  });
});

describe('generateVideoContent · 蜗牛科学事实门禁', () => {
  it('高风险分镜必须重试，并把蜗牛壳事实约束写进后续提示词', async () => {
    const safe: SceneSpec[] = [
      { narration: '蜗牛壳在壳口边缘逐渐形成，新的壳从壳口长出来。', nodes: ['壳口', '新的壳'] },
      { narration: '蜗牛壳上的花纹各不相同，不能用来判断年龄。', nodes: ['花纹', '年龄'] },
      { narration: '蜗牛壳能提供一定保护，但小鸟仍可能啄它。', nodes: ['蜗牛壳', '小鸟'] },
    ];
    const { tool, llm } = makeTool([
      storyboardJson('错误', [
        { narration: '蜗牛长一岁多一圈，花纹越多说明越老。', nodes: ['蜗牛', '花纹'] },
        ...safe.slice(1),
      ]),
      storyboardJson('正确', safe),
    ]);

    const result = await tool.execute(
      { topic: '蜗牛壳上的花纹', domain: 'science' } as any,
      {} as any,
    );

    expect(result.success).toBe(true);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('正确1');
    const firstPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[0][0]);
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect(firstPrompt).toContain('蜗牛壳不是年轮');
    expect(firstPrompt).toContain('壳口边缘逐渐形成');
    expect(secondPrompt).toContain('science fact gate failed');
  });
});

/**
 * 场景契约的覆盖审计只在 v2 模式下接入重试环路（§9、§10 M4）。
 *
 * 不开 v2 时 setting/props/track 下游根本没人读，把它们算成"缺口"只会
 * 白白烧掉重试预算；所以这里既钉住"v2 缺时段会重试并回喂问题码"，
 * 也钉住"未开 v2 时同样的分镜不重试"。
 */
describe('generateVideoContent · 契约覆盖反馈', () => {
  const originalPropGen = process.env.PROP_GEN;
  const originalV2 = process.env.SCENE_CONTRACT_V2;
  const originalGap = process.env.SUBJECT_GAP_REPAIR;
  // 本组只关心契约话术回喂；主体缺口回修会多发 1 次抽取调用，另有专门用例覆盖
  beforeEach(() => {
    process.env.SUBJECT_GAP_REPAIR = 'off';
  });
  afterEach(() => {
    if (originalGap === undefined) delete process.env.SUBJECT_GAP_REPAIR;
    else process.env.SUBJECT_GAP_REPAIR = originalGap;
    if (originalPropGen === undefined) delete process.env.PROP_GEN;
    else process.env.PROP_GEN = originalPropGen;
    if (originalV2 === undefined) delete process.env.SCENE_CONTRACT_V2;
    else process.env.SCENE_CONTRACT_V2 = originalV2;
  });

  const contractJson = (tag: string, withSetting: boolean) =>
    JSON.stringify({
      title: '测试课',
      visualTheme: {},
      scenes: CLEAN.map((s, i) => ({
        id: `scene-${i + 1}`,
        title: `${tag}${i + 1}`,
        narration: s.narration,
        ...(withSetting ? { setting: { timeOfDay: 'day' } } : {}),
        sceneGraph: {
          relation: 'chain',
          nodes: s.nodes.map((label, j) => ({
            id: `n${j + 1}`,
            label,
            subject: label,
            role: 'object',
          })),
        },
      })),
    });

  it('v2 缺时段会重试，第二轮回喂里带出 setting-missing', async () => {
    process.env.PROP_GEN = 'on';
    process.env.SCENE_CONTRACT_V2 = 'on';
    const { tool, llm } = makeTool([
      contractJson('A', false),
      contractJson('B', true),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('setting-missing');
    expect(secondPrompt).toContain('Previous issues');
  });

  it('三维动作配了二维道具会作为问题回喂重试，第二轮合规的胜出', async () => {
    const withPerf = (tag: string, propId: string) =>
      JSON.stringify({
        title: '测试课',
        visualTheme: {},
        scenes: CLEAN.map((s, i) => ({
          id: `scene-${i + 1}`,
          title: `${tag}${i + 1}`,
          narration: s.narration,
          sceneGraph: {
            relation: 'chain',
            nodes: s.nodes.map((label, j) => ({ id: `n${j + 1}`, label, subject: label, role: 'object' })),
          },
          ...(i === 0
            ? {
                performance: {
                  actors: [{ id: 'rabbit', label: '兔子', role: 'helper' }],
                  actions: [{ verb: 'slide', propId }],
                },
              }
            : {}),
        })),
      });
    const { tool, llm } = makeTool([withPerf('A', '青草'), withPerf('B', 'slide')]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('stage-prop-mismatch');
  });

  it('一幕里独占动词前还有别的动作：作为 performance-dropped 回喂，第二轮合规的胜出', async () => {
    const withPerf = (tag: string, actions: unknown[]) =>
      JSON.stringify({
        title: '测试课',
        visualTheme: {},
        scenes: CLEAN.map((s, i) => ({
          id: `scene-${i + 1}`,
          title: `${tag}${i + 1}`,
          narration: s.narration,
          sceneGraph: {
            relation: 'chain',
            nodes: s.nodes.map((label, j) => ({ id: `n${j + 1}`, label, subject: label, role: 'object' })),
          },
          ...(i === 0
            ? { performance: { actors: [{ id: 'rabbit', label: '兔子', role: 'helper' }], actions } }
            : {}),
        })),
      });
    const { tool, llm } = makeTool([
      withPerf('A', [{ verb: 'walk' }, { verb: 'slide', propId: 'slide' }]),
      withPerf('B', [{ verb: 'slide', propId: 'slide' }]),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
    const secondPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('performance-dropped');
    expect(secondPrompt).toContain('walk');
  });

  it('提示词里的动作规则来自能力表：独占动词与终态动词都被点名', async () => {
    const { tool, llm } = makeTool([storyboardJson('A', CLEAN)]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    const prompt = String((llm.generateStreaming as jest.Mock).mock.calls[0][0]);
    expect(prompt).toContain('handover / lift-together / slide / dribble must be the ONLY action');
    // 终态动词清单来自 scene-interaction 的能力表，不在提示词里手抄一份
    expect(prompt).toContain(`${TERMINAL_VERBS.join(' / ')} must be the LAST action`);
    expect(prompt).not.toContain('climb / slide / dribble must be the LAST action');
  });

  it('模板因契约语义兑现不了被丢弃：只回喂、不计分', async () => {
    delete process.env.PROP_GEN;
    delete process.env.SCENE_CONTRACT_V2;
    const raw = (tag: string, specs: SceneSpec[]) =>
      JSON.stringify({
        title: '测试课',
        visualTheme: {},
        scenes: specs.map((s, i) => ({
          id: `scene-${i + 1}`,
          title: `${tag}${i + 1}`,
          narration: s.narration,
          sceneGraph: {
            relation: 'chain',
            nodes: s.nodes.map((label, j) => ({ id: `n${j + 1}`, label, subject: label, role: 'object' })),
          },
          ...(i === 1
            ? {
                props: [{ name: '兔子', state: { kind: 'split', pieces: 2 } }],
                animationTemplate: { id: 'math.whiteboard-explain', params: {} },
              }
            : {}),
        })),
      });
    // 只有模板被丢：不重试，模板不出现在结果里
    const only = makeTool([raw('A', CLEAN)]);
    const kept = await only.tool.execute({ topic: '测试' } as any, {} as any);
    expect(only.llm.generateStreaming).toHaveBeenCalledTimes(1);
    expect((kept.data as VideoStoryboard).scenes[1].animationTemplate).toBeUndefined();

    // 因别的问题重试时，回喂里带上被丢的模板与原因
    const mixed = makeTool([raw('A', ONE_MISS), raw('B', CLEAN)]);
    await mixed.tool.execute({ topic: '测试' } as any, {} as any);
    expect(mixed.llm.generateStreaming).toHaveBeenCalledTimes(2);
    const secondPrompt = String((mixed.llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(secondPrompt).toContain('template-dropped: math.whiteboard-explain (semantics-unconsumed)');
  });

  it('模板清单标注每个模板兑现的契约语义', async () => {
    const { tool, llm } = makeTool([storyboardJson('A', CLEAN)]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    const prompt = String((llm.generateStreaming as jest.Mock).mock.calls[0][0]);
    expect(prompt).toMatch(/math\.whiteboard-explain:[^\n]*\[不兑现 count\/parts\/state\/place\]/);
    expect(prompt).toMatch(/math\.counting-objects:[^\n]*\[兑现 count\]/);
  });

  it('未开 v2 时同样的分镜不因契约字段重试', async () => {
    delete process.env.PROP_GEN;
    delete process.env.SCENE_CONTRACT_V2;
    const { tool, llm } = makeTool([contractJson('A', false)]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(1);
  });
});

/**
 * 道具声明必须穿过分镜工具的 sanitize 白名单。
 *
 * 提示词说"先声明、再引用"没有用：LLM 输出里的 props 如果在这里被抹掉，
 * 后面的 normalizeDeclaredProps / prop-resolver / carry 全部拿不到输入，
 * 成片里角色空着手，而且没有任何一条日志会报错。
 */
describe('generateVideoContent · props 白名单', () => {
  it('LLM 写出的 props 原样进入 storyboard，非法项与超量项被挡掉', async () => {
    const raw = JSON.stringify({
      title: '道具课',
      visualTheme: {},
      scenes: CLEAN.map((s, i) => ({
        id: `scene-${i + 1}`,
        title: `A${i + 1}`,
        narration: s.narration,
        sceneGraph: {
          relation: 'chain',
          nodes: s.nodes.map((label, j) => ({
            id: `n${j + 1}`,
            label,
            subject: label,
            role: 'object',
          })),
        },
        ...(i === 0
          ? {
              props: [
                { name: '洒水壶', place: 'hand', heightRatio: 0.22 },
                'not-an-object',
                { name: '水桶', place: 'floor' },
                { name: '第四个', place: 'floor' },
                { name: '第五个', place: 'floor' },
              ],
            }
          : {}),
      })),
    });
    const { tool } = makeTool([raw]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);
    const scenes = (result.data as VideoStoryboard).scenes;
    // 4 个对象里只留前 3 个（与 prop-contract 的 MAX_PROPS_PER_SCENE 一致），
    // 字符串项在形状过滤时就被丢掉。
    expect(scenes[0].props).toEqual([
      { name: '洒水壶', place: 'hand', heightRatio: 0.22 },
      { name: '水桶', place: 'floor' },
      { name: '第四个', place: 'floor' },
    ]);
    expect(scenes[1].props).toBeUndefined();
  });
});

/**
 * 旁白主体缺口回修：旁白点名了、分镜没声明的主体，分镜定稿后补一次。
 * 调用顺序固定为：生成 → 抽取旁白主体 → 补全（只有存在缺口才发）。
 */
describe('generateVideoContent · 旁白主体缺口回修', () => {
  const saved = {
    propGen: process.env.PROP_GEN,
    v2: process.env.SCENE_CONTRACT_V2,
    gap: process.env.SUBJECT_GAP_REPAIR,
  };
  beforeEach(() => {
    process.env.PROP_GEN = 'on';
    delete process.env.SCENE_CONTRACT_V2;
    delete process.env.SUBJECT_GAP_REPAIR;
  });
  afterEach(() => {
    for (const [key, value] of [
      ['PROP_GEN', saved.propGen],
      ['SCENE_CONTRACT_V2', saved.v2],
      ['SUBJECT_GAP_REPAIR', saved.gap],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const GAP_SCENES: SceneSpec[] = [
    { narration: '兔子拿着胡萝卜和篮子。', nodes: ['兔子', '胡萝卜'] },
    { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
    { narration: '兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
  ];
  const extraction = (subjects: string[][]) =>
    JSON.stringify({ scenes: subjects.map((list, index) => ({ index, subjects: list })) });
  /** 抽取投两票（SUBJECT_EXTRACTION_VOTES=2）：两次给同样的结果才形成共识 */
  const twice = (response: string) => [response, response];

  it('旁白点名却没声明的主体，补全后进入 props，且旁白不变', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ...twice(extraction([['兔子', '胡萝卜', '篮子'], ['兔子', '狐狸'], ['兔子', '狐狸']])),
      JSON.stringify({ scenes: [{ index: 0, props: [{ name: '篮子', place: 'floor' }] }] }),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(4);
    const scene = (result.data as VideoStoryboard).scenes[0];
    expect(scene.props).toEqual([{ name: '篮子', place: 'floor' }]);
    expect(scene.narration).toBe('兔子拿着胡萝卜和篮子。');
    // 补全提示词必须带上具体缺口，且只覆盖有缺口的幕
    const repairPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[3][0]);
    expect(repairPrompt).toContain('篮子');
    expect(repairPrompt).not.toContain('狐狸');
  });

  it('两次抽取不一致的主体不算缺口（单次误报不改分镜）', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      extraction([['兔子', '胡萝卜', '篮子'], [], []]),
      extraction([['兔子', '胡萝卜'], [], []]),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(3);
    expect((result.data as VideoStoryboard).scenes[0].props).toBeUndefined();
  });

  it('任一票抽取失败且重试仍失败（非 JSON）即视为没有共识，不发补全', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      extraction([['兔子', '胡萝卜', '篮子'], [], []]),
      'not json',
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    // 生成 1 + 两票 2 + 失败那票重试 1；没有补全请求
    expect(llm.generateStreaming).toHaveBeenCalledTimes(4);
    expect((result.data as VideoStoryboard).scenes[0].props).toBeUndefined();
  });

  it('一票返回空串（思考型模型撞上 token 上限）时重试一次，恢复后照常补全', async () => {
    const ext = extraction([['兔子', '胡萝卜', '篮子'], [], []]);
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ext,
      '',
      ext,
      JSON.stringify({ scenes: [{ index: 0, props: [{ name: '篮子', place: 'floor' }] }] }),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(5);
    expect((result.data as VideoStoryboard).scenes[0].props).toEqual([{ name: '篮子', place: 'floor' }]);
  });

  it('没有缺口时不发补全请求', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ...twice(extraction([['兔子', '胡萝卜'], ['兔子', '狐狸'], ['兔子', '狐狸']])),
    ]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(3);
  });

  it('模型抽取的主体不在旁白里（改写/编造）一律不算缺口', async () => {
    const { tool, llm } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ...twice(extraction([['兔子', '大萝卜筐'], [], []])),
    ]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(3);
  });

  it('补全没有减少缺口时保留原分镜，不抛错', async () => {
    const { tool } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ...twice(extraction([['兔子', '胡萝卜', '篮子'], [], []])),
      JSON.stringify({ scenes: [{ index: 0, props: [{ name: '帽子', place: 'floor' }] }] }),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);
    expect((result.data as VideoStoryboard).scenes[0].props).toBeUndefined();
  });

  it('补全请求失败（返回非 JSON）时保留原分镜', async () => {
    const { tool } = makeTool([
      storyboardJson('A', GAP_SCENES),
      ...twice(extraction([['兔子', '胡萝卜', '篮子'], [], []])),
      'not json',
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);
    expect((result.data as VideoStoryboard).scenes[0].props).toBeUndefined();
  });

  it('没有 performance 的幕：角色连同动作一起补；动作不在动词白名单时不补角色', async () => {
    const scenes: SceneSpec[] = [
      { narration: '兔子拿着胡萝卜。', nodes: ['兔子', '胡萝卜'] },
      { narration: '兔子被狐狸盯上。', nodes: ['兔子', '狐狸'] },
      { narration: '小熊看见兔子和狐狸排成一条链子。', nodes: ['兔子', '狐狸'] },
    ];
    const valid = makeTool([
      storyboardJson('A', scenes),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      JSON.stringify({
        scenes: [
          { index: 2, actors: [{ id: 'bear', label: '小熊', role: 'helper' }], actions: [{ verb: 'cheer' }] },
        ],
      }),
    ]);
    const ok = (await valid.tool.execute({ topic: '测试' } as any, {} as any)).data as VideoStoryboard;
    expect((ok.scenes[2].performance as any)?.actors?.[0]?.label).toBe('小熊');

    const invalid = makeTool([
      storyboardJson('A', scenes),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      JSON.stringify({
        scenes: [
          { index: 2, actors: [{ id: 'bear', label: '小熊', role: 'helper' }], actions: [{ verb: 'teleport' }] },
        ],
      }),
    ]);
    const kept = (await invalid.tool.execute({ topic: '测试' } as any, {} as any)).data as VideoStoryboard;
    expect(kept.scenes[2].performance).toBeUndefined();

    // 实测样本：回修把"切苹果、吃苹果"写成 slide 配苹果。三维/终态动作需要专门布景，回修一律不收
    const stage = makeTool([
      storyboardJson('A', scenes),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      extraction([[], [], ['小熊', '兔子', '狐狸']]),
      JSON.stringify({
        scenes: [
          {
            index: 2,
            props: [{ name: '胡萝卜', place: 'floor' }],
            actors: [{ id: 'bear', label: '小熊', role: 'helper' }],
            actions: [{ verb: 'slide', propId: '胡萝卜' }, { verb: 'cheer' }],
          },
        ],
      }),
    ]);
    const staged = (await stage.tool.execute({ topic: '测试' } as any, {} as any)).data as VideoStoryboard;
    expect(staged.scenes[2].performance).toBeUndefined();
  });

  it('道具契约关闭时不发任何回修请求（下游不读 props）', async () => {
    delete process.env.PROP_GEN;
    const { tool, llm } = makeTool([storyboardJson('A', GAP_SCENES)]);
    await tool.execute({ topic: '测试' } as any, {} as any);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(1);
  });
});

/** 生成期诊断随分镜带出：被丢的模板、回修后仍缺的主体 */
describe('generateVideoContent · generationNotes', () => {
  const saved = { propGen: process.env.PROP_GEN, v2: process.env.SCENE_CONTRACT_V2, gap: process.env.SUBJECT_GAP_REPAIR };
  afterEach(() => {
    for (const [key, value] of [
      ['PROP_GEN', saved.propGen],
      ['SCENE_CONTRACT_V2', saved.v2],
      ['SUBJECT_GAP_REPAIR', saved.gap],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('模板被丢与未解决的主体缺口写进 generationNotes；干净的幕不带这个字段', async () => {
    process.env.PROP_GEN = 'on';
    delete process.env.SCENE_CONTRACT_V2;
    delete process.env.SUBJECT_GAP_REPAIR;
    const specs: SceneSpec[] = [
      { narration: '兔子拿着胡萝卜和篮子。', nodes: ['兔子', '胡萝卜'] },
      CLEAN[1],
      CLEAN[2],
    ];
    const raw = JSON.stringify({
      title: '测试课',
      visualTheme: {},
      scenes: specs.map((s, i) => ({
        id: `scene-${i + 1}`,
        title: `A${i + 1}`,
        narration: s.narration,
        sceneGraph: {
          relation: 'chain',
          nodes: s.nodes.map((label, j) => ({ id: `n${j + 1}`, label, subject: label, role: 'object' })),
        },
        ...(i === 1
          ? {
              props: [{ name: '兔子', state: { kind: 'split', pieces: 2 } }],
              animationTemplate: { id: 'math.whiteboard-explain', params: {} },
            }
          : {}),
      })),
    });
    const extraction = JSON.stringify({ scenes: [{ index: 0, subjects: ['兔子', '胡萝卜', '篮子'] }] });
    // 两票都认定"篮子"，补全返回坏 JSON → 缺口留到定稿
    const { tool } = makeTool([raw, extraction, extraction, 'not json']);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    const scenes = (result.data as VideoStoryboard).scenes;
    expect(scenes[0].generationNotes).toEqual({ subjectGaps: ['篮子'] });
    expect(scenes[1].generationNotes?.templateDropped?.[0]).toMatch(/^math\.whiteboard-explain \(semantics-unconsumed\)/);
    expect(scenes[2].generationNotes).toBeUndefined();
  });
});

/**
 * 修不好的画板必须在生成期摘掉，而不是留给预检把整片判死。
 *
 * 预检只该拦"整幕没有任何可画结构"；一张修不好的 figure 不该连累同幕的
 * sceneGraph / 演出 / 道具。这里走完整的工具链路：生成 → 修图轮失败 → 摘除，
 * 并确认摘除被记进 generationNotes（成片缺图时可归因）。
 */
describe('generateVideoContent · 修不好的画板在生成期摘掉', () => {
  const saved = { propGen: process.env.PROP_GEN, v2: process.env.SCENE_CONTRACT_V2 };
  beforeEach(() => {
    delete process.env.PROP_GEN;
    delete process.env.SCENE_CONTRACT_V2;
  });
  afterEach(() => {
    for (const [key, value] of [
      ['PROP_GEN', saved.propGen],
      ['SCENE_CONTRACT_V2', saved.v2],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  /** 首屏带一张几何不合格的画板（主体只占画布 0.x%），其余沿用干净分镜 */
  const withInvalidFigure = (tag: string) => {
    const base = JSON.parse(storyboardJson(tag, CLEAN));
    base.scenes[0].figure = {
      shapes: [{ kind: 'circle', cx: 800, cy: 320, r: 40, fill: '#FFB020', reveal: 0 }],
      labels: [],
    };
    return JSON.stringify(base);
  };

  it('修图轮没修好：删除 figure，保留 sceneGraph，并写入 generationNotes', async () => {
    // 修复轮收到的也是这份坏分镜 → 解析不出 figures → 视为没修好
    const { tool, llm } = makeTool([withInvalidFigure('A')]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    expect(result.success).toBe(true);

    const scene = (result.data as VideoStoryboard).scenes[0];
    expect(scene.figure).toBeUndefined();
    expect(scene.sceneGraph).toBeTruthy();
    expect(scene.generationNotes?.figureDropped).toEqual(['figure dropped (coverage)']);

    // 生成 1 次 + 修图 1 次
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    const repairPrompt = String((llm.generateStreaming as jest.Mock).mock.calls[1][0]);
    expect(repairPrompt).toContain('coverage');
  });

  it('修图轮修好后保留画板，不进 generationNotes', async () => {
    const good = JSON.parse(withInvalidFigure('A'));
    good.scenes[0].figure = {
      shapes: [
        { kind: 'arc', cx: 800, cy: 640, r: 490, from: 4, to: 176, stroke: '#E5484D', width: 34 },
        { kind: 'arc', cx: 800, cy: 640, r: 410, from: 4, to: 176, stroke: '#FFC53D', width: 34 },
        { kind: 'circle', cx: 800, cy: 300, r: 120, fill: '#3E63DD' },
      ],
      labels: [{ text: '彩虹', x: 800, y: 560 }],
    };
    const { tool, llm } = makeTool([
      withInvalidFigure('A'),
      JSON.stringify({ figures: [{ index: 0, figure: good.scenes[0].figure }] }),
    ]);
    const result = await tool.execute({ topic: '测试' } as any, {} as any);
    const scene = (result.data as VideoStoryboard).scenes[0];
    expect(scene.figure).toBeTruthy();
    expect(scene.generationNotes?.figureDropped).toBeUndefined();
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
  });
});

/**
 * 分镜截止时间（来自任务预算）：已有可用分镜、再开一轮会越过截止点时停止重试，
 * 并跳过旁白主体回修。没有截止时间时行为不变（上面的重试用例覆盖）。
 */
describe('generateVideoContent · 分镜截止时间', () => {
  const saved = { propGen: process.env.PROP_GEN, gap: process.env.SUBJECT_GAP_REPAIR };
  afterEach(() => {
    for (const [key, value] of [
      ['PROP_GEN', saved.propGen],
      ['SUBJECT_GAP_REPAIR', saved.gap],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('截止点已过：首轮有问题也不再重试，交出首轮，且不做回修', async () => {
    process.env.PROP_GEN = 'on';
    delete process.env.SUBJECT_GAP_REPAIR;
    const { tool, llm } = makeTool([storyboardJson('A', ONE_MISS), storyboardJson('B', CLEAN)]);
    // mock LLM 瞬时返回，用 1 秒后的截止点估不出"下一轮会超时"；用已过的截止点固定走同一分支
    const result = await tool.execute(
      { topic: '测试' } as any,
      { extra: { storyboardDeadlineAt: Date.now() - 1000 } } as any,
    );
    expect(result.success).toBe(true);
    expect(llm.generateStreaming).toHaveBeenCalledTimes(1);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('A1');
  });

  it('截止点充裕：照常重试', async () => {
    delete process.env.PROP_GEN;
    const { tool, llm } = makeTool([storyboardJson('A', ONE_MISS), storyboardJson('B', CLEAN)]);
    const result = await tool.execute(
      { topic: '测试' } as any,
      { extra: { storyboardDeadlineAt: Date.now() + 60 * 60_000 } } as any,
    );
    expect(llm.generateStreaming).toHaveBeenCalledTimes(2);
    expect((result.data as VideoStoryboard).scenes[0].title).toBe('B1');
  });
});
