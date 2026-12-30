import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AgentRemotionService } from '../../src/modules/learning/agent-remotion.service';
import * as authorContract from '../../src/modules/learning/video/author-contract';
import { compileScenePlan } from '../../src/modules/learning/video/scene-plan';
import { RENDERED_QA_VERSION } from '../../src/modules/learning/visual-qa.service';
import { VideoBudget } from '../../src/modules/learning/video-reliability';

jest.mock('../../src/modules/learning/video/author-contract', () => {
  const actual = jest.requireActual('../../src/modules/learning/video/author-contract');
  return { ...actual, validateAuthorTaskDir: jest.fn() };
});

const validateMock = authorContract.validateAuthorTaskDir as jest.Mock;

function authoredSource(label = 'rainbow'): string {
  return `import React from "react";
import { useCurrentFrame } from "remotion";
import type { AuthorLessonProps } from "./contract";
import { SceneChrome } from "./scene-chrome";
export const GeneratedLesson = ({ scenes }: AuthorLessonProps) => {
  const frame = useCurrentFrame();
  return <svg width={1920} height={1080}>{scenes.map((scene) => <g key={scene.id}>
    <circle cx={960} cy={500} r={220} fill={scene.accentColor} opacity={0.5 + frame / 10000} />
    <text x={960} y={510} textAnchor="middle">{${JSON.stringify(label)}}</text>
    <SceneChrome
      title={scene.title}
      caption={scene.onScreenText}
      accent={scene.accentColor}
      progress={frame / scene.durationFrames}
    />
  </g>)}</svg>;
};
`;
}

function withPlan(narration: string, durationFrames: number) {
  return {
    narration,
    durationFrames,
    scenePlan: compileScenePlan({ id: 'scene-1', narration, durationFrames }, { fps: 30, ageGroup: '5-6' }),
  };
}

function makeService(remotionDir: string, runLoop: jest.Mock) {
  const executor = { runLoop } as any;
  let renderRound = 0;
  const toolRegistry = {
    getToolDefinitions: jest.fn(() => [
      { type: 'function', function: { name: 'writeFile' } },
      { type: 'function', function: { name: 'patchFile' } },
      { type: 'function', function: { name: 'renderStills' } },
      { type: 'function', function: { name: 'visualQa' } },
    ]),
    execute: jest.fn(async (name: string, args: Record<string, any>) => {
      if (name !== 'renderStills') return { data: { error: 'unexpected tool' } };
      renderRound += 1;
      const source = await fs.readFile(path.join(String(args.taskDir), 'GeneratedLesson.tsx'), 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(String(args.taskDir), 'props.json'), 'utf-8'));
      const stills = await publishStills(String(args.taskDir), source, props, renderRound, {}, args.frames);
      return { data: { frames: stills.frames, manifestPath: stills.manifestPath } };
    }),
  } as any;
  const llmClient = { isConfigured: true, authorModel: 'test-author' } as any;
  const remotionRender = {
    remotionProjectDir: remotionDir,
    tryGenerateNarrationAudio: jest.fn(async (..._args: any[]) => ({
      buffer: Buffer.from('fake-mp3'),
      durationFrames: 200,
      wordBoundaries: [],
    })),
    renderPreparedComposition: jest.fn(async () => {}),
  } as any;
  const videoGenerationAgent = {
    buildDynamicSceneProps: jest.fn(async () => [
      {
        id: 'scene-1',
        title: '彩虹是什么',
        narration: '雨过天晴，天上会出现彩虹。',
        onScreenText: '彩虹',
        visualDescription: '天空中的彩虹',
        durationFrames: 180,
        accentColor: '#FF6B6B',
        figure: { shapes: [{ type: 'arc' }] },
        visualAssets: {
          characterAssetSrc: 'assets/rainbow.png',
          backgroundAssetSrc: 'assets/sky.png',
          overlayAssetSrc: ['assets/sun.png'],
        },
        graphIcons: { n1: 'icons/cloud.png' },
      },
    ]),
  } as any;
  const service = new AgentRemotionService(
    executor,
    toolRegistry,
    llmClient,
    remotionRender,
    videoGenerationAgent,
  );
  return { service, remotionRender, videoGenerationAgent, toolRegistry };
}

const TASK = {
  id: 42,
  cacheKey: 'ck',
  attemptToken: 'attempt-a',
  startedAt: new Date(),
} as any;
const PAYLOAD = {
  topic: '彩虹',
  domain: 'art',
  ageGroup: '3-4',
  __storyboard: {
    title: '彩虹的样子',
    topic: '彩虹',
    visualTheme: { accentColor: '#3E63DD', backgroundColor: '#FFF8E8' },
    scenes: [{ title: '彩虹是什么', beats: [{ sentenceIndex: 0, motion: 'pop' }] }],
  },
};
const SCIENCE_PAYLOAD = { ...PAYLOAD, domain: 'science' };

function taskDirFrom(userMessage: string): string {
  const dir = userMessage.match(/taskDir: (.+)/)?.[1]?.trim();
  if (!dir) throw new Error('taskDir missing from author prompt');
  return dir;
}

async function emitTool(
  onTool: (event: any) => Promise<void>,
  toolName: string,
  args: Record<string, any>,
  result: unknown,
): Promise<void> {
  await onTool({ toolName, args, result: typeof result === 'string' ? result : JSON.stringify(result) });
}

async function publishStills(
  taskDir: string,
  source: string,
  props: unknown,
  round: number,
  hashOverrides: { sourceHash?: string; propsHash?: string } = {},
  frameNumbers: number[] = [38, 115, 191],
) {
  const sourceHash = hashOverrides.sourceHash || createHash('sha1').update(source).digest('hex');
  const propsHash = hashOverrides.propsHash || createHash('sha1').update(JSON.stringify(props)).digest('hex');
  const renderId = `round${round}-${randomUUID()}`;
  const attemptDir = path.join(taskDir, 'stills', 'candidates', `candidate-${sourceHash}`, renderId);
  await fs.mkdir(attemptDir, { recursive: true });
  const frames: string[] = [];
  for (const frame of frameNumbers) {
    const framePath = path.join(attemptDir, `f${frame}.png`);
    await fs.writeFile(framePath, Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ));
    frames.push(framePath);
  }
  const manifest = {
    version: 1,
    renderId,
    candidateId: `candidate-${sourceHash.slice(0, 10)}`,
    sourceHash,
    propsHash,
    round,
    frameNumbers,
    frames,
    createdAt: new Date().toISOString(),
  };
  const manifestPath = path.join(attemptDir, 'manifest.json');
  const tempPath = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(manifest, null, 2), 'utf-8');
  await fs.rename(tempPath, manifestPath);
  return { ...manifest, manifestPath: path.relative(taskDir, manifestPath) };
}

function mockScienceStarterValidation(toolRegistry: any, verdict: Record<string, unknown>) {
  let round = 0;
  toolRegistry.execute.mockImplementation(async (name: string, args: Record<string, any>) => {
    if (name === 'renderStills') {
      round += 1;
      const taskDir = String(args.taskDir);
      const source = await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf-8'));
      const stills = await publishStills(taskDir, source, props, round, {}, args.frames);
      return { data: { frames: stills.frames, manifestPath: stills.manifestPath } };
    }
    if (name === 'visualQa') return { data: verdict };
    return { data: { error: 'unexpected tool' } };
  });
}

function candidateLoop(options: {
  labels?: string[];
  scores?: number[];
  issues?: any[][];
  waitForAbortAfterCandidate?: boolean;
  skipQa?: boolean;
} = {}): jest.Mock {
  return jest.fn(async (...args: any[]) => {
    const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
    const onTool = args[5];
    const labels = options.labels || ['rainbow'];
    const scores = options.scores || [90];
    for (let i = 0; i < labels.length; i += 1) {
      const source = authoredSource(labels[i]);
      await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), source, 'utf-8');
      await emitTool(onTool, i === 0 ? 'writeFile' : 'patchFile', {}, { success: true });
      if (!options.skipQa) {
        const issues = options.issues?.[i] || (
          scores[i] >= 70 ? [] : [{ severity: 'minor', issue: 'focus weak' }]
        );
        await emitTool(onTool, 'visualQa', {}, {
          score: scores[i],
          passed: scores[i] >= 70 && !issues.some((issue: any) => issue.severity === 'blocker'),
          issues,
        });
      }
    }
    if (options.waitForAbortAfterCandidate) {
      await new Promise((_resolve, reject) => {
        args[4].abortSignal.addEventListener('abort', () => reject(args[4].abortSignal.reason), { once: true });
      });
    }
    return { response: 'I could not finish', toolCalls: [] };
  });
}

describe('AgentRemotionService', () => {
  let remotionDir: string;
  const savedHostTools = process.env.AI_HOST_TOOLS_ENABLED;

  beforeEach(async () => {
    remotionDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-remotion-'));
    delete process.env.VIDEO_AGENT_REMOTION;
    delete process.env.AI_HOST_TOOLS_ENABLED;
    validateMock.mockReset();
    validateMock.mockResolvedValue({ ok: true, errors: [] });
  });

  afterEach(async () => {
    jest.useRealTimers();
    if (savedHostTools === undefined) delete process.env.AI_HOST_TOOLS_ENABLED;
    else process.env.AI_HOST_TOOLS_ENABLED = savedHostTools;
    await fs.rm(remotionDir, { recursive: true, force: true });
  });

  it('preplaces a valid science starter before invoking the author', async () => {
    const { service } = makeService(remotionDir, jest.fn());
    const props = {
      title: '彩虹', topic: '彩虹', domain: 'science', ageGroup: '3-4', fps: 30,
      durationFrames: 180, accentColor: '#3E63DD', backgroundColor: '#FFF8E8', scenes: [],
    };

    await (service as any).placeContract(remotionDir, 'TestLesson', props);

    const source = await fs.readFile(path.join(remotionDir, 'GeneratedLesson.tsx'), 'utf-8');
    expect(source).toBe(authorContract.AUTHOR_GENERATED_LESSON_TSX);
    expect(authorContract.validateAuthorSource(source, props)).toEqual([]);
  });

  it('accepts the deterministic science starter without invoking the author', async () => {
    const runLoop = jest.fn();
    const { service, toolRegistry, remotionRender } = makeService(remotionDir, runLoop);
    mockScienceStarterValidation(toolRegistry, { score: 92, passed: true, issues: [] });

    const result = await service.renderToVideo(TASK, SCIENCE_PAYLOAD, '/tmp/out.mp4');

    expect(runLoop).not.toHaveBeenCalled();
    expect(toolRegistry.execute.mock.calls.map(([name]) => name)).toEqual(['renderStills', 'visualQa']);
    expect(toolRegistry.execute.mock.calls[0][1].frames).toEqual([38, 41, 115, 156, 191]);
    expect(result.stillsRounds).toBe(1);
    expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(1);
    const source = await fs.readFile(path.join(result.candidateEvidence.taskDir, 'GeneratedLesson.tsx'), 'utf-8');
    expect(source).toBe(authorContract.AUTHOR_GENERATED_LESSON_TSX);
  });

  it('rejects truncated still evidence before accepting the science starter', async () => {
    const { service, toolRegistry } = makeService(remotionDir, jest.fn());
    toolRegistry.execute.mockImplementation(async (_name: string, args: any) => {
      const source = await fs.readFile(path.join(args.taskDir, 'GeneratedLesson.tsx'), 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(args.taskDir, 'props.json'), 'utf-8'));
      const manifest = await publishStills(args.taskDir, source, props, 1, {}, args.frames.slice(0, 2));
      return { data: { frames: manifest.frames, manifestPath: manifest.manifestPath } };
    });

    await expect(service.renderToVideo(TASK, SCIENCE_PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'qa_failed',
      message: expect.stringContaining('invalid still evidence'),
    });
    expect(toolRegistry.execute).toHaveBeenCalledTimes(1);
  });

  it('uses restricted patch repair only when the science starter has major issues', async () => {
    const runLoop = jest.fn(async (...args: any[]) => {
      const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
      expect(args[2].map((tool: any) => tool.function.name)).not.toContain('writeFile');
      expect(String(args[1]?.[0]?.content)).toContain('只能先用 patchFile');
      await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), authoredSource('fixed-science'), 'utf-8');
      await emitTool(args[5], 'patchFile', {}, { success: true });
      await emitTool(args[5], 'visualQa', {}, { score: 95, passed: true, issues: [] });
      return { response: ' repaired ', toolCalls: [] };
    });
    const { service, toolRegistry } = makeService(remotionDir, runLoop);
    mockScienceStarterValidation(toolRegistry, {
      score: 74,
      passed: true,
      issues: [{ severity: 'major', issue: 'focus is weak' }],
    });

    const result = await service.renderToVideo(TASK, SCIENCE_PAYLOAD, '/tmp/out.mp4');

    expect(runLoop).toHaveBeenCalledTimes(1);
    expect(toolRegistry.execute.mock.calls.map(([name]) => name)).toEqual(['renderStills', 'visualQa', 'renderStills']);
    expect(result.stillsRounds).toBe(2);
    const source = await fs.readFile(path.join(result.candidateEvidence.taskDir, 'GeneratedLesson.tsx'), 'utf-8');
    expect(source).toContain('fixed-science');
  });

  it('releases the preparation budget before entering the author loop', async () => {
    let preparationDisposed = false;
    const candidateRun = candidateLoop();
    const runLoop = jest.fn(async (...args: any[]) => {
      expect(preparationDisposed).toBe(true);
      return candidateRun(...args);
    });
    const { service } = makeService(remotionDir, runLoop);
    jest.spyOn(service as any, 'createPreparationSignal').mockReturnValue({
      signal: new AbortController().signal,
      budgetMs: 1,
      dispose: () => { preparationDisposed = true; },
    });

    await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
    expect(runLoop).toHaveBeenCalledTimes(1);
  });

  it('prepares TTS/assets and renders a valid candidate without finalize JSON', async () => {
    const runLoop = candidateLoop();
    const { service, remotionRender } = makeService(remotionDir, runLoop);

    const result = await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
    expect(result.stillsRounds).toBe(1);
    expect(result.sceneTimeline).toEqual([
      {
        title: '彩虹是什么',
        narration: '雨过天晴，天上会出现彩虹。',
        onScreenText: '彩虹',
        durationSec: 230 / 30,
        beatSamplesSec: [115 / 30],
      },
    ]);
    expect(result.candidateEvidence.candidateId).toMatch(/^candidate-[a-f0-9]{10}$/);
    expect(result.candidateEvidence.scenePlan.scenes).toBe(1);
    expect(result.candidateEvidence.scenePlan.layouts).toHaveLength(1);
    const renderedSource = await fs.readFile(
      path.join(result.candidateEvidence.taskDir, 'GeneratedLesson.tsx'),
      'utf-8',
    );
    expect(authorContract.validateAuthorSource(renderedSource)).toEqual([]);

    const ctx = runLoop.mock.calls[0][4];
    expect(ctx.metadata.authoring).toBe(true);
    expect(ctx.ageGroup).toBe('3-4');
    expect(runLoop.mock.calls[0][6]).toBe(32000);

    const taskRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
    const dirs = await fs.readdir(taskRoot);
    expect(dirs).toHaveLength(1);
    const dir = path.join(taskRoot, dirs[0]);
    const props = JSON.parse(await fs.readFile(path.join(dir, 'props.json'), 'utf-8'));
    expect(props.durationFrames).toBe(230);
    expect(props.accentColor).toBe('#3E63DD');
    expect(props.scenes[0].narrationSrc).toMatch(/^\.generated\/remotion-tasks\/.+\/narration-1-[a-f0-9]{12}\.mp3$/);
    expect(props.scenes[0].beats).toEqual([{ sentenceIndex: 0, motion: 'pop' }]);
    expect(props.scenes[0].characterSrc).toBe('assets/rainbow.png');
    expect(props.scenes[0].overlaySrcs).toEqual(['assets/sun.png']);
    expect(props.scenes[0].graphIcons).toEqual({ n1: 'icons/cloud.png' });

    const publicBase = path.basename(path.dirname(props.scenes[0].narrationSrc));
    const publicDir = path.join(remotionDir, 'public', '.generated', 'remotion-tasks', publicBase);
    expect((await fs.readdir(publicDir)).some((file) => file.startsWith('narration-1-'))).toBe(true);
    expect(await fs.readFile(path.join(dir, 'contract.ts'), 'utf-8')).toContain('AuthorLessonProps');
    expect(await fs.readFile(path.join(dir, 'science-stage.tsx'), 'utf-8')).toContain('export const SummaryStage');
    expect(await fs.readFile(path.join(dir, 'Root.tsx'), 'utf-8')).toContain('AgentLesson42');
    expect(await fs.readFile(path.join(dir, 'index.ts'), 'utf-8')).toContain('registerRoot');
    expect(remotionRender.renderPreparedComposition).toHaveBeenCalledWith(
      dir,
      'AgentLesson42',
      '/tmp/out.mp4',
      undefined,
      expect.any(AbortSignal),
    );
  });

  it('automatically renders stills after a write and injects the validation result', async () => {
    const runLoop = jest.fn(async (...args: any[]) => {
      const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
      const onTool = args[5];
      const beforeModelCall = args[7];
      const guard = args[8];
      const source = authoredSource('auto-validated');
      const writeArgs = { path: path.join(taskDir, 'GeneratedLesson.tsx'), content: source };
      expect(guard('writeFile', writeArgs)).toBeNull();
      await fs.writeFile(writeArgs.path, source);
      await emitTool(onTool, 'writeFile', writeArgs, { path: writeArgs.path, size: source.length });
      const messages = await beforeModelCall([{ role: 'user', content: 'continue' }]);
      expect(messages.at(-1)?.content).toContain('[author-auto-validation]');
      expect(messages.at(-1)?.content).toContain('候选已保存，请立即调用 visualQa');
      await emitTool(onTool, 'visualQa', {}, {
        score: 92,
        passed: true,
        issues: [],
      });
      return { response: 'done', toolCalls: [] };
    });
    const { service, toolRegistry } = makeService(remotionDir, runLoop);
    toolRegistry.execute.mockImplementation(async (_name: string, args: any) => {
      const source = await fs.readFile(path.join(args.taskDir, 'GeneratedLesson.tsx'), 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(args.taskDir, 'props.json'), 'utf-8'));
      const manifest = await publishStills(args.taskDir, source, props, 1, {}, args.frames);
      return { data: { frames: manifest.frames, manifestPath: manifest.manifestPath } };
    });

    const result = await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');

    expect(toolRegistry.execute).toHaveBeenCalledTimes(1);
    expect(toolRegistry.execute).toHaveBeenCalledWith(
      'renderStills',
      expect.objectContaining({ compositionId: 'AgentLesson42', frames: [38, 115, 191] }),
      expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
    );
    expect(result.candidateEvidence.candidateId).toMatch(/^candidate-[a-f0-9]{10}$/);
  });

  it('samples late safety and burst-risk clauses during automatic author QA', () => {
    const { service } = makeService(remotionDir, jest.fn());
    const sample = (service as any).representativeStillOffset.bind(service);
    // 抽帧锚点与画面提示条同源：没有 plan.cautions 的场景取中段
    expect(sample({ narration: '第一句。第二句。第三句。', durationFrames: 300 })).toBe(150);
    const candy = withPlan('泡泡糖为什么甜甜的？因为里面加了糖和果汁。嚼的时候，甜味就慢慢跑出来，可是不能吞进肚子里哦！', 327);
    expect(candy.scenePlan.cautions).toHaveLength(1);
    expect(sample(candy)).toBeGreaterThan(245);
    const burst = withPlan('先嚼软。再压平。轻轻吹气。吹成一个大泡泡，太大就会破哦！', 339);
    expect(burst.scenePlan.cautions).toHaveLength(1);
    expect(sample(burst)).toBeGreaterThan(254);
  });

  it('includes every final-QA scene sample plus semantic risk cues in author QA', () => {
    const { service } = makeService(remotionDir, jest.fn());
    const sample = (service as any).representativeFrameNumbers.bind(service);
    const frames = sample({
      scenes: [
        { narration: '颜色。味道。泡泡。', durationFrames: 300 },
        withPlan('先嚼软。不能吞进肚子里哦！', 327),
      ],
    });
    expect(frames).toEqual(expect.arrayContaining([50, 150, 250, 354, 463, 572]));
    expect(frames.filter((frame: number) => frame >= 300 && frame < 627).length).toBeGreaterThanOrEqual(3);
    expect(frames).toHaveLength(7);
  });

  it('samples every science summary clause in addition to final-QA timepoints', () => {
    const { service } = makeService(remotionDir, jest.fn());
    const sample = (service as any).representativeFrameNumbers.bind(service);
    const frames = sample({
      domain: 'science',
      scenes: [{
        narration: '主题介绍。颜色。味道。弹性。泡泡。安全提醒。',
        durationFrames: 600,
      }],
    });
    expect(frames).toEqual([75, 100, 187, 262, 300, 337, 412, 500, 525]);
  });

  it('samples the focus of every plan beat so QA cannot miss a highlighted subject', () => {
    const { service } = makeService(remotionDir, jest.fn());
    const sample = (service as any).representativeFrameNumbers.bind(service);
    const scene = {
      narration: '泡泡糖有很多漂亮的颜色。粉红色是草莓味，黄色是柠檬味，蓝色是蓝莓味。颜色不一样，味道也不一样哦！',
      durationFrames: 358,
      scenePlan: compileScenePlan({
        id: 'scene-1',
        narration: '泡泡糖有很多漂亮的颜色。粉红色是草莓味，黄色是柠檬味，蓝色是蓝莓味。颜色不一样，味道也不一样哦！',
        durationFrames: 358,
        sceneGraph: {
          relation: 'group',
          nodes: [
            { id: 'n1', label: '泡泡糖' },
            { id: 'n2', label: '粉红色', subject: '粉红色泡泡糖' },
            { id: 'n3', label: '黄色', subject: '黄色泡泡糖' },
            { id: 'n4', label: '蓝色', subject: '蓝色泡泡糖' },
          ],
        },
      }, { fps: 30, ageGroup: '5-6' }),
    };
    const focuses = scene.scenePlan.beats.map((beat: any) => beat.focus).filter(Boolean);
    expect(new Set(focuses)).toEqual(new Set(['n1', 'n2', 'n3', 'n4']));
    const frames = sample({ scenes: [scene] });
    expect(frames).toHaveLength(4);
    expect(frames).toEqual([...frames].sort((a: number, b: number) => a - b));
  });

  it('reserves enough author budget for real vision QA without exceeding the remainder', () => {
    const { service } = makeService(remotionDir, jest.fn());
    const qaBudget = (service as any).visualQaBudgetMs.bind(service);
    expect(qaBudget(10 * 60 * 1000)).toBe(210_000);
    expect(qaBudget(3 * 60 * 1000)).toBe(120_000);
    expect(qaBudget(60_000)).toBe(60_000);
  });

  it('requires QA before rewriting and limits visual repairs to one patch', async () => {
    const runLoop = candidateLoop({ skipQa: true });
    const { service } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      code: 'authoring_timeout_with_candidate',
    });
    const guard = runLoop.mock.calls[0][8];

    expect(guard('writeFile', { content: '   ' })).toMatch(/visualQa/);
    expect(guard('writeFile', { content: 'rewrite' })).toMatch(/visualQa/);
    expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
    await emitTool(runLoop.mock.calls[0][5], 'visualQa', {}, {
      score: 55,
      passed: false,
      issues: [{ severity: 'major', issue: 'focus weak' }],
    });
    expect(guard('visualQa', {})).toBeNull();
    expect(guard('writeFile', { content: 'visual rewrite' })).toMatch(/patchFile/);
    expect(guard('patchFile', { patches: [] })).toMatch(/空/);
    expect(guard('patchFile', { patches: [{ old: 'a', new: 'b' }] })).toBeNull();
    expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
    guard('visualQa', {});
    expect(guard('patchFile', { patches: [{ old: 'a', new: 'b' }] })).toMatch(/上限/);
    expect(guard('readFile', { path: 'a' })).toBeNull();
  });

  it('limits compile repairs to two before a valid candidate exists', async () => {
    const runLoop = jest.fn(async (..._args: any[]) => ({ response: 'stopped', toolCalls: [] }));
    const { service } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      code: 'authoring_no_valid_candidate',
    });
    const guard = runLoop.mock.calls[0][8];

    expect(guard('writeFile', { content: 'first draft' })).toBeNull();
    expect(guard('writeFile', { content: 'premature rewrite' })).toMatch(/renderStills/);
    expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
    guard('visualQa', {});
    expect(guard('writeFile', { content: 'compile repair 1' })).toBeNull();
    expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
    guard('visualQa', {});
    expect(guard('writeFile', { content: 'compile repair 2' })).toBeNull();
    expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
    guard('visualQa', {});
    expect(guard('writeFile', { content: 'compile repair 3' })).toMatch(/2 次上限/);
  });

  it('compresses large writes and injects only the current file into history', async () => {
    const fileContent = `${authoredSource()}\n${'// padding\n'.repeat(200)}`;
    const runLoop = jest.fn(async (...args: any[]) => {
      const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
      const source = fileContent;
      await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), source, 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf-8'));
      const stills = await publishStills(taskDir, source, props, 1);
      await emitTool(args[5], 'renderStills', {}, {
        frames: stills.frames,
        manifestPath: stills.manifestPath,
      });
      return { response: '', toolCalls: [] };
    });
    const { service } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      code: 'authoring_timeout_with_candidate',
    });
    const transform = runLoop.mock.calls[0][7];
    const bigArgs = JSON.stringify({ path: 'GeneratedLesson.tsx', content: fileContent });
    const history: any[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'props…' },
      { role: 'assistant', content: null, toolCalls: [{ id: 'c1', function: { name: 'writeFile', arguments: bigArgs } }] },
      { role: 'tool', toolCallId: 'c1', content: '{"ok":true}' },
      { role: 'user', content: '[author-file-state] old' },
    ];
    const out = await transform(history);
    const injections = out.filter((message: any) => String(message.content).startsWith('[author-file-state]'));
    expect(injections).toHaveLength(1);
    expect(injections[0].content).toContain(fileContent);
    expect(out[out.length - 1].role).toBe('user');
    const call = out.find((message: any) => message.role === 'assistant')!.toolCalls[0];
    expect(JSON.parse(call.function.arguments).content).toBeUndefined();
    expect(call.function.arguments.length).toBeLessThan(3000);

    const small = JSON.stringify({ path: 'a.txt', content: 'hi' });
    const unchanged = await transform([
      { role: 'assistant', content: null, toolCalls: [{ id: 'c2', function: { name: 'patchFile', arguments: small } }] },
    ]);
    expect(unchanged[0].toolCalls[0].function.arguments).toBe(small);
  });

  it('classifies author call failures without a candidate as typed authoring failures', async () => {
    const runLoop = jest.fn().mockRejectedValue(new Error('Connection error.'));
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_failed',
      retryable: true,
      message: expect.stringContaining('Connection error.'),
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
  });

  it('classifies author tool setup failures as typed authoring failures', async () => {
    const { service, remotionRender, toolRegistry } = makeService(remotionDir, jest.fn());
    toolRegistry.getToolDefinitions.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined (reading 'name')");
    });
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_failed',
      retryable: true,
      message: expect.stringContaining("reading 'name'"),
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
  });

  it('returns a typed failure and cleans the workspace when no candidate exists', async () => {
    const runLoop = jest.fn(async () => ({ response: 'I could not finish', toolCalls: [] }));
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_no_valid_candidate',
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(remotionDir, '.generated', 'remotion-tasks'))).toEqual([]);
    expect(await fs.readdir(path.join(remotionDir, 'public', '.generated', 'remotion-tasks'))).toHaveLength(1);
  });

  it('rejects a candidate that violates the post-loop contract', async () => {
    validateMock.mockResolvedValue({ ok: false, errors: ['forbidden in authored code: fetch()'] });
    const runLoop = candidateLoop();
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toThrow(/no contract-valid candidate/);
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: 'missing subject',
      issue: '主体缺失，画面只有背景装饰',
      fixHint: '补上彩虹主体',
    },
    {
      kind: 'missing character',
      issue: 'required character is missing',
      fixHint: 'add the rabbit character',
    },
    {
      kind: 'incompatible template',
      issue: '模板不兼容，当前模板无法表达彩虹',
      fixHint: '改用支持弧线的模板',
    },
    {
      kind: 'English incompatible template',
      issue: 'incompatible template for the narrated concept',
      fixHint: 'replace the template',
    },
    {
      kind: 'severe narration mismatch',
      issue: '图文严重不符，旁白讲彩虹但画面是火车',
      fixHint: '重写画面使其匹配旁白',
    },
    {
      kind: 'English narration mismatch',
      issue: 'severe narration mismatch: the video shows a train',
      fixHint: 'draw the narrated rainbow',
    },
  ])('fails before full render on a structural $kind blocker and keeps the checkpoint', async (fixture) => {
    const runLoop = candidateLoop({
      scores: [45],
      issues: [[{
        sceneId: 'scene-1',
        issue: fixture.issue,
        severity: 'blocker',
        fixTarget: 'code',
        fixHint: fixture.fixHint,
      }]],
    });
    const { service, remotionRender } = makeService(remotionDir, runLoop);

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_no_valid_candidate',
      retryable: false,
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
    const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
    const dirs = await fs.readdir(tasksRoot);
    expect(dirs).toHaveLength(1);
    const checkpoint = JSON.parse(
      await fs.readFile(path.join(tasksRoot, dirs[0], 'author-meta.json'), 'utf-8'),
    );
    expect(checkpoint.best.verdict.issues[0].issue).toBe(fixture.issue);
  });

  it('still renders a non-structural blocker for final QA', async () => {
    const runLoop = candidateLoop({
      issues: [[{
        sceneId: 'scene-1',
        issue: 'subtitle unreadable',
        severity: 'blocker',
        fixTarget: 'code',
        fixHint: 'increase subtitle contrast',
      }]],
    });
    const { service, remotionRender } = makeService(remotionDir, runLoop);

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).resolves.toMatchObject({
      stillsRounds: 1,
    });
    expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(1);
  });

  it('rejects a minimum-score candidate with unresolved major visual issues', async () => {
    const runLoop = candidateLoop({
      scores: [78],
      issues: [[
        { sceneId: 'scene-1', issue: '焦点不明显', severity: 'major' },
        { sceneId: 'scene-1', issue: '图标不具体', severity: 'major' },
      ]],
    });
    const { service, remotionRender } = makeService(remotionDir, runLoop);

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_no_valid_candidate',
      retryable: false,
      message: expect.stringContaining('still has 2 major visual issues'),
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
    const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
    const checkpoint = JSON.parse(
      await fs.readFile(path.join(tasksRoot, (await fs.readdir(tasksRoot))[0], 'author-meta.json'), 'utf-8'),
    );
    expect(checkpoint.best.passed).toBe(true);
    expect(checkpoint.best.majors).toBe(2);
  });

  it('does not let a passed checkpoint bypass unresolved major visual issues', async () => {
    const first = candidateLoop({
      scores: [78],
      issues: [[{ sceneId: 'scene-1', issue: '焦点不明显', severity: 'major' }]],
    });
    const initial = makeService(remotionDir, first);
    await expect(initial.service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      code: 'authoring_no_valid_candidate',
    });

    const resumedLoop = jest.fn(async () => ({ response: 'stopped', toolCalls: [] }));
    const resumed = makeService(remotionDir, resumedLoop);
    await expect(resumed.service.renderToVideo(
      { ...TASK, attemptToken: 'attempt-b' },
      PAYLOAD,
      '/tmp/resumed.mp4',
    )).rejects.toMatchObject({
      code: 'authoring_no_valid_candidate',
      message: expect.stringContaining('still has 1 major visual issue'),
    });
    expect(resumedLoop).toHaveBeenCalledTimes(2);
    expect(resumed.remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
  });

  it('drives one repair round when the author walks away with major issues', async () => {
    let calls = 0;
    const runLoop = jest.fn(async (...args: any[]) => {
      const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
      const onTool = args[5];
      calls += 1;
      if (calls === 1) {
        await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), authoredSource('needs-fix'), 'utf-8');
        await emitTool(onTool, 'writeFile', {}, { success: true });
        await emitTool(onTool, 'visualQa', {}, {
          score: 85,
          passed: true,
          issues: [{ sceneId: 'scene-4', issue: '两态无法区分', severity: 'major', fixTarget: 'asset', fixHint: '拉开尺寸差' }],
        });
      } else {
        expect(String(args[1]?.[0]?.content)).toContain('只能先用 patchFile');
        await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), authoredSource('fixed-after-drive'), 'utf-8');
        await emitTool(onTool, 'patchFile', {}, { success: true });
        await emitTool(onTool, 'visualQa', {}, { score: 93, passed: true, issues: [] });
      }
      return { response: 'done', toolCalls: [] };
    });
    const { service, remotionRender } = makeService(remotionDir, runLoop);

    const result = await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');

    expect(runLoop).toHaveBeenCalledTimes(2);
    expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(1);
    const source = await fs.readFile(
      path.join(result.candidateEvidence.taskDir, 'candidates', result.candidateEvidence.candidateId, 'GeneratedLesson.tsx'),
      'utf-8',
    );
    expect(source).toContain('fixed-after-drive');
  });

  it.each([
    new Error(
      'authored Remotion TS check failed with 1 unfixable errors:\nGeneratedLesson.tsx(4,2): TS2322: invalid scene type',
    ),
    new TypeError('scene.character.render is not a function\n at GeneratedLesson.tsx:42:10'),
  ])('makes authored TS/runtime render failures terminal: %s', async (renderError) => {
    const runLoop = candidateLoop();
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    remotionRender.renderPreparedComposition.mockRejectedValueOnce(renderError);

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'render_failed',
      retryable: false,
      message: expect.stringContaining('authored code failed'),
    });
    const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
    expect(await fs.readdir(tasksRoot)).toHaveLength(1);
  });

  it('leaves infrastructure render failures retryable for engine fallback', async () => {
    const runLoop = candidateLoop();
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    const infrastructureError = new Error('browserExecutable does not exist');
    remotionRender.renderPreparedComposition.mockRejectedValueOnce(infrastructureError);

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toBe(infrastructureError);
    const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
    expect(await fs.readdir(tasksRoot)).toHaveLength(1);
  });

  it('is unavailable when VIDEO_AGENT_REMOTION=off', () => {
    process.env.VIDEO_AGENT_REMOTION = 'off';
    expect(makeService(remotionDir, jest.fn()).service.isAvailable).toBe(false);
  });

  it('requires explicit host-tool opt-in as well as the experimental engine flag', () => {
    process.env.VIDEO_AGENT_REMOTION = 'on';
    const { service } = makeService(remotionDir, jest.fn());
    expect(service.isAvailable).toBe(false);
    process.env.AI_HOST_TOOLS_ENABLED = 'true';
    expect(service.isAvailable).toBe(true);
  });

  it.each(['sourceHash', 'propsHash'] as const)('does not save a candidate when manifest %s mismatches authored files', async (field) => {
    const runLoop = candidateLoop();
    const { service, remotionRender, toolRegistry } = makeService(remotionDir, runLoop);
    toolRegistry.execute.mockImplementation(async (name: string, args: any) => {
      const source = await fs.readFile(path.join(args.taskDir, 'GeneratedLesson.tsx'), 'utf-8');
      const props = JSON.parse(await fs.readFile(path.join(args.taskDir, 'props.json'), 'utf-8'));
      const manifest = await publishStills(args.taskDir, source, props, 1, { [field]: '0'.repeat(40) }, args.frames);
      return { data: { frames: manifest.frames, manifestPath: manifest.manifestPath } };
    });

    await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'authoring_no_valid_candidate',
    });
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(remotionDir, '.generated', 'remotion-tasks'))).toEqual([]);
  });

  it('uses local-only asset preparation and returns budget_exhausted when it exceeds 15% of the author budget', async () => {
    jest.useFakeTimers();
    const runLoop = jest.fn();
    const { service, videoGenerationAgent } = makeService(remotionDir, runLoop);
    let markStarted!: (signal: AbortSignal) => void;
    const started = new Promise<AbortSignal>((resolve) => { markStarted = resolve; });
    videoGenerationAgent.buildDynamicSceneProps.mockImplementation((_storyboard, _payload, signal: AbortSignal) => {
      markStarted(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });

    const rendering = service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
    const preparationSignal = await started;
    const failure = expect(rendering).rejects.toMatchObject({
      name: 'VideoStageError',
      code: 'budget_exhausted',
    });
    expect(videoGenerationAgent.buildDynamicSceneProps).toHaveBeenCalledWith(
      PAYLOAD.__storyboard,
      PAYLOAD,
      expect.any(AbortSignal),
      { assetPolicy: 'local' },
    );
    await jest.advanceTimersByTimeAsync(Math.floor((service as any).authorTimeoutMs * 0.15) + 1);
    await failure;
    expect(preparationSignal.aborted).toBe(true);
    expect(runLoop).not.toHaveBeenCalled();
  });

  it('rejects an already-aborted signal before returning cached props', async () => {
    const runLoop = candidateLoop();
    const { service, videoGenerationAgent } = makeService(remotionDir, runLoop);
    const publicTaskDir = path.join(remotionDir, 'public', '.generated', 'remotion-tasks', 'cached-task');
    const publicTaskRel = '.generated/remotion-tasks/cached-task';
    await fs.mkdir(publicTaskDir, { recursive: true });
    await (service as any).buildProps(TASK, PAYLOAD, PAYLOAD.__storyboard, publicTaskDir, publicTaskRel);
    expect(videoGenerationAgent.buildDynamicSceneProps).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    controller.abort();
    await expect((service as any).buildProps(
      TASK,
      PAYLOAD,
      PAYLOAD.__storyboard,
      publicTaskDir,
      publicTaskRel,
      controller.signal,
    )).rejects.toMatchObject({ name: 'VideoTaskDeadlineError' });
    expect(videoGenerationAgent.buildDynamicSceneProps).toHaveBeenCalledTimes(1);
  });

  it('rejects payloads without a storyboard', async () => {
    await expect(makeService(remotionDir, jest.fn()).service.renderToVideo(TASK, { topic: '彩虹' }, '/tmp/out.mp4'))
      .rejects.toMatchObject({ code: 'preflight_failed', retryable: false });
  });

  it('refuses to start when the final output reserve is unavailable', async () => {
    const task = { ...TASK, startedAt: new Date(Date.now() - 22 * 60 * 1000) };
    const runLoop = candidateLoop();
    const { service, remotionRender } = makeService(remotionDir, runLoop);
    await expect(service.renderToVideo(task, PAYLOAD, '/tmp/out.mp4')).rejects.toMatchObject({ code: 'budget_exhausted' });
    expect(runLoop).not.toHaveBeenCalled();
    expect(remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
  });

  describe('candidate checkpoint', () => {
    it.each(['missing', 'cross-candidate'] as const)('rejects a checkpoint with %s frames and re-authors', async (kind) => {
      const runLoop = candidateLoop();
      const { service } = makeService(remotionDir, runLoop);
      const first = await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
      const { taskDir } = first.candidateEvidence;
      const metaPath = path.join(taskDir, 'author-meta.json');
      const props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf-8'));
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8'));
      if (kind === 'missing') {
        await fs.rm(meta.best.frames[0]);
      } else {
        const other = await publishStills(taskDir, authoredSource('other-candidate'), props, 2);
        meta.best.frames = [other.frames[0]];
        await fs.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
      }

      await expect((service as any).readAuthorCheckpoint(
        metaPath,
        createHash('sha1').update(JSON.stringify(props)).digest('hex'),
        taskDir,
      )).resolves.toBeNull();
      await expect(service.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/retry.mp4',
      )).resolves.toMatchObject({ stillsRounds: 2 });
      expect(runLoop).toHaveBeenCalledTimes(2);
    });

    it('refreshes non-representative frames before resuming interrupted visual QA', async () => {
      const firstLoop = candidateLoop({ skipQa: true });
      const firstService = makeService(remotionDir, firstLoop);
      await expect(firstService.service.renderToVideo(TASK, PAYLOAD, '/tmp/interrupted.mp4')).rejects.toMatchObject({
        name: 'VideoStageError',
        code: 'authoring_timeout_with_candidate',
        retryable: false,
      });
      expect(firstService.remotionRender.renderPreparedComposition).not.toHaveBeenCalled();
      const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
      const [workspace] = await fs.readdir(tasksRoot);
      const taskDir = path.join(tasksRoot, workspace);
      const before = JSON.parse(await fs.readFile(path.join(taskDir, 'author-meta.json'), 'utf-8'));
      expect(before.best.passed).toBeNull();
      expect(before.best.verdict).toBeUndefined();
      const legacyFrame = path.join(taskDir, 'stills', 'round9-f12.png');
      await fs.copyFile(before.best.frames[0], legacyFrame);
      before.best.frames = [legacyFrame];
      await fs.writeFile(path.join(taskDir, 'author-meta.json'), JSON.stringify(before, null, 2), 'utf-8');

      const resumeLoop = jest.fn();
      const resumed = makeService(remotionDir, resumeLoop);
      let refreshedFrames: string[] = [];
      resumed.toolRegistry.execute.mockImplementation(async (name: string, args: any) => {
        if (name === 'renderStills') {
          const source = await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8');
          const props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf-8'));
          const manifest = await publishStills(taskDir, source, props, 2, {}, args.frames);
          refreshedFrames = manifest.frames;
          return { data: { frames: manifest.frames, manifestPath: manifest.manifestPath } };
        }
        return {
          success: true,
          data: { score: 91, passed: true, framesReviewed: refreshedFrames.length, perScene: [], issues: [] },
        };
      });
      const result = await resumed.service.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/resumed.mp4',
      );

      expect(resumeLoop).not.toHaveBeenCalled();
      expect(resumed.toolRegistry.execute).toHaveBeenCalledTimes(2);
      expect(resumed.toolRegistry.execute.mock.calls[0][0]).toBe('renderStills');
      expect(resumed.toolRegistry.execute.mock.calls[0][1].frames).toEqual([38, 115, 191]);
      const [toolName, qaArgs] = resumed.toolRegistry.execute.mock.calls[1];
      expect(toolName).toBe('visualQa');
      expect(qaArgs.scenes.flatMap((scene: any) => scene.frames)).toEqual(refreshedFrames);
      expect(resumed.videoGenerationAgent.buildDynamicSceneProps).not.toHaveBeenCalled();
      expect(resumed.remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(1);
      expect(result.candidateEvidence.taskDir).toBe(taskDir);
      expect(result.candidateEvidence.candidateId).toBe(before.best.id);
      const after = JSON.parse(await fs.readFile(path.join(taskDir, 'author-meta.json'), 'utf-8'));
      expect(after.best.passed).toBe(true);
      expect(after.best.verdict.score).toBe(91);
    });

    it('reuses the same workspace across different attempt tokens', async () => {
      const runLoop = candidateLoop();
      const { service, remotionRender, videoGenerationAgent } = makeService(remotionDir, runLoop);
      const first = await service.renderToVideo(TASK, PAYLOAD, '/tmp/first.mp4');
      const second = await service.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/second.mp4',
      );
      expect(runLoop).toHaveBeenCalledTimes(1);
      expect(videoGenerationAgent.buildDynamicSceneProps).toHaveBeenCalledTimes(1);
      expect(first.candidateEvidence.taskDir).toBe(second.candidateEvidence.taskDir);
      expect(first.candidateEvidence.candidateId).toBe(second.candidateEvidence.candidateId);
      expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(2);
    });

    it('re-authors when props changed since the checkpoint', async () => {
      const runLoop = candidateLoop();
      const { service } = makeService(remotionDir, runLoop);
      await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
      const changed = {
        ...PAYLOAD,
        __storyboard: {
          ...PAYLOAD.__storyboard,
          scenes: [{ ...PAYLOAD.__storyboard.scenes[0], beats: [{ sentenceIndex: 0, motion: 'slide' }] }],
        },
      };
      await service.renderToVideo(TASK, changed, '/tmp/out.mp4');
      expect(runLoop).toHaveBeenCalledTimes(2);
    });

    it('recovers checkpoint props on a later attempt even if the upstream payload drifted', async () => {
    const runLoop = candidateLoop();
    const { service, videoGenerationAgent, remotionRender } = makeService(remotionDir, runLoop);
    const first = await service.renderToVideo(TASK, PAYLOAD, '/tmp/first.mp4');
    const drifted = {
      ...PAYLOAD,
      topic: '新的主题',
      __storyboard: { ...PAYLOAD.__storyboard, scenes: [{ title: '新分镜', beats: [] }] },
    };
    const second = await service.renderToVideo(
      { ...TASK, attemptCount: 2, attemptToken: 'attempt-b' },
      drifted,
      '/tmp/second.mp4',
    );

    expect(runLoop).toHaveBeenCalledTimes(1);
    expect(videoGenerationAgent.buildDynamicSceneProps).toHaveBeenCalledTimes(1);
    expect(second.candidateEvidence.taskDir).toBe(first.candidateEvidence.taskDir);
    expect(second.candidateEvidence.propsHash).toBe(first.candidateEvidence.propsHash);
    expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(2);
  });

  it('keeps the checkpoint when rendering fails and resumes without re-authoring', async () => {
      const runLoop = candidateLoop();
      const { service, remotionRender } = makeService(remotionDir, runLoop);
      remotionRender.renderPreparedComposition.mockRejectedValueOnce(new Error('render blew up'));
      await expect(service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).rejects.toThrow('render blew up');
      const tasksRoot = path.join(remotionDir, '.generated', 'remotion-tasks');
      expect(await fs.readdir(tasksRoot)).toHaveLength(1);
      await service.renderToVideo({ ...TASK, attemptToken: 'attempt-b' }, PAYLOAD, '/tmp/out.mp4');
      expect(runLoop).toHaveBeenCalledTimes(1);
      expect(remotionRender.renderPreparedComposition).toHaveBeenCalledTimes(2);
    });

    it('never replaces a passing candidate with a lower-scoring repair', async () => {
      const runLoop = candidateLoop({ labels: ['strong', 'weak'], scores: [90, 60] });
      const { service } = makeService(remotionDir, runLoop);
      const result = await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
      const meta = JSON.parse(await fs.readFile(path.join(result.candidateEvidence.taskDir, 'author-meta.json'), 'utf-8'));
      expect(meta.candidates).toHaveLength(2);
      expect(meta.best.score).toBe(90);
      expect(meta.best.passed).toBe(true);
      expect(await fs.readFile(path.join(result.candidateEvidence.taskDir, 'GeneratedLesson.tsx'), 'utf-8')).toContain('strong');
      expect(runLoop.mock.calls[0][8]('writeFile', { content: 'rewrite' })).toMatch(/1 次上限/);
    });

    it('does not allow further edits after a passing candidate', async () => {
      const runLoop = candidateLoop({ scores: [90] });
      const { service } = makeService(remotionDir, runLoop);
      await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
      expect(runLoop.mock.calls[0][8]('writeFile', { content: 'rewrite' })).toMatch(/无需继续修复/);
    });

    it('allows only one patch after failed author QA', async () => {
      const runLoop = candidateLoop({ scores: [55] });
      const { service } = makeService(remotionDir, runLoop);
      await service.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4');
      const guard = runLoop.mock.calls[0][8];
      expect(guard('patchFile', { patch: 'first fix' })).toBeNull();
      expect(guard('renderStills', {})).toMatch(/自动 renderStills/);
      guard('visualQa', {});
      expect(guard('patchFile', { patch: 'second fix' })).toMatch(/1 次上限/);
    });

    it('retries a failed author QA from the best baseline with one patch', async () => {
      const firstLoop = candidateLoop({ scores: [55] });
      const firstService = makeService(remotionDir, firstLoop).service;
      const first = await firstService.renderToVideo(TASK, PAYLOAD, '/tmp/first.mp4');
      await firstService.recordFinalVerdict(first.candidateEvidence, {
        score: 50,
        passed: false,
        model: 'vision',
        framesReviewed: 2,
        perScene: [],
        issues: [{ sceneId: 's', issue: 'subtitle unreadable', severity: 'blocker', fixTarget: 'code', fixHint: 'fix' }],
      });
      const failedMeta = JSON.parse(await fs.readFile(path.join(first.candidateEvidence.taskDir, 'author-meta.json'), 'utf-8'));
      expect(failedMeta.best.verdict.score).toBe(55);
      expect(failedMeta.best.finalVerdict.score).toBe(50);
      expect(failedMeta.best.passed).toBe(false);

      const retryCore = candidateLoop({ labels: ['fixed'], scores: [92] });
      const retryLoop = jest.fn(async (...args: any[]) => {
        const taskDir = taskDirFrom(String(args[1]?.[0]?.content || ''));
        expect(await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8')).toContain('rainbow');
        return retryCore(...args);
      });
      const retryService = makeService(remotionDir, retryLoop).service;
      const retried = await retryService.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/retry.mp4',
      );
      expect(retryLoop).toHaveBeenCalledTimes(1);
      expect(String(retryLoop.mock.calls[0][1][0].content)).toContain('subtitle unreadable');
      expect(retryLoop.mock.calls[0][2].map((tool: any) => tool.function.name)).toEqual([
        'patchFile',
        'renderStills',
        'visualQa',
      ]);
      expect(retryLoop.mock.calls[0][8]('writeFile', { content: 'rewrite' })).toMatch(/patchFile/);
      expect(retried.candidateEvidence.taskDir).toBe(first.candidateEvidence.taskDir);
      expect(retried.candidateEvidence.candidateId).not.toBe(first.candidateEvidence.candidateId);
      expect(await fs.readFile(path.join(retried.candidateEvidence.taskDir, 'GeneratedLesson.tsx'), 'utf-8')).toContain('fixed');
    });

    it('ignores a final QA verdict produced under an older sampling policy', async () => {
      const firstLoop = candidateLoop({ scores: [92] });
      const firstService = makeService(remotionDir, firstLoop).service;
      const first = await firstService.renderToVideo(TASK, PAYLOAD, '/tmp/first.mp4');
      await firstService.recordFinalVerdict(first.candidateEvidence, {
        score: 40,
        passed: false,
        model: 'vision',
        framesReviewed: 2,
        perScene: [],
        issues: [{ sceneId: 's', issue: 'focus missing', severity: 'major', fixTarget: 'dsl', fixHint: 'fix' }],
      });
      const metaPath = path.join(first.candidateEvidence.taskDir, 'author-meta.json');
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8'));
      expect(meta.best.finalQaVersion).toBe(RENDERED_QA_VERSION);
      meta.best.finalQaVersion = RENDERED_QA_VERSION - 1;
      await fs.writeFile(metaPath, JSON.stringify(meta));

      const retryLoop = jest.fn();
      const retryService = makeService(remotionDir, retryLoop).service;
      const retried = await retryService.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/retry.mp4',
      );
      expect(retryLoop).not.toHaveBeenCalled();
      expect(retried.candidateEvidence.candidateId).toBe(first.candidateEvidence.candidateId);
    });

    it('reports final QA major count when the author gate blocks on a current verdict', async () => {
      const firstLoop = candidateLoop({ scores: [92] });
      const firstService = makeService(remotionDir, firstLoop).service;
      const first = await firstService.renderToVideo(TASK, PAYLOAD, '/tmp/first.mp4');
      await firstService.recordFinalVerdict(first.candidateEvidence, {
        score: 40,
        passed: false,
        model: 'vision',
        framesReviewed: 2,
        perScene: [],
        issues: [
          { sceneId: 's1', issue: 'focus missing', severity: 'major', fixTarget: 'dsl', fixHint: 'fix' },
          { sceneId: 's2', issue: 'subject off-screen', severity: 'major', fixTarget: 'dsl', fixHint: 'fix' },
        ],
      });

      const retryService = makeService(remotionDir, jest.fn(async () => ({ response: '', toolCalls: [] }))).service;
      await expect(
        retryService.renderToVideo({ ...TASK, attemptToken: 'attempt-b' }, PAYLOAD, '/tmp/retry.mp4'),
      ).rejects.toThrow(/still has 2 major visual issues/);
    });

    it('rejects a concurrent owner but reclaims an expired lease', async () => {
      const runLoop = candidateLoop();
      const first = makeService(remotionDir, runLoop).service;
      const evidence = (await first.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).candidateEvidence;
      const leasePath = path.join(evidence.taskDir, 'author-lease.json');
      await fs.writeFile(leasePath, JSON.stringify({ owner: 'other', pid: 999, updatedAt: new Date().toISOString() }));
      const blocked = makeService(remotionDir, candidateLoop()).service;
      await expect(blocked.renderToVideo({ ...TASK, attemptToken: 'attempt-b' }, PAYLOAD, '/tmp/out.mp4'))
        .rejects.toMatchObject({ code: 'render_failed' });

      await fs.writeFile(leasePath, JSON.stringify({ owner: 'other', pid: 999, updatedAt: new Date(Date.now() - 120000).toISOString() }));
      await expect(blocked.renderToVideo({ ...TASK, attemptToken: 'attempt-c' }, PAYLOAD, '/tmp/out.mp4'))
        .resolves.toMatchObject({ stillsRounds: 1 });
    });

    it('reclaims a fresh lease left by an exited process', async () => {
      const runLoop = candidateLoop();
      const first = makeService(remotionDir, runLoop).service;
      const evidence = (await first.renderToVideo(TASK, PAYLOAD, '/tmp/out.mp4')).candidateEvidence;
      const leasePath = path.join(evidence.taskDir, 'author-lease.json');
      await fs.writeFile(leasePath, JSON.stringify({
        owner: 'crashed-owner',
        pid: 2_147_483_647,
        hostname: os.hostname(),
        updatedAt: new Date().toISOString(),
      }));

      const recovered = makeService(remotionDir, candidateLoop()).service;
      await expect(recovered.renderToVideo(
        { ...TASK, attemptToken: 'attempt-b' },
        PAYLOAD,
        '/tmp/recovered.mp4',
      )).resolves.toMatchObject({ stillsRounds: 1 });
      expect(runLoop).toHaveBeenCalledTimes(1);
    });

    it('returns the saved candidate when the author loop budget expires', async () => {
      const taskDir = path.join(remotionDir, 'author-task');
      await fs.mkdir(taskDir, { recursive: true });
      const runLoop = candidateLoop({ waitForAbortAfterCandidate: true });
      const { service } = makeService(remotionDir, runLoop);
      const props = { scenes: [{ title: '彩虹', narration: '彩虹', beats: [], durationFrames: 180 }] } as any;
      await fs.writeFile(path.join(taskDir, 'props.json'), JSON.stringify(props), 'utf-8');
      await expect((service as any).runAuthorLoop(TASK, props, taskDir, 'Lesson', new VideoBudget(500)))
        .resolves.toEqual({ stillsRounds: 1 });
      const meta = JSON.parse(await fs.readFile(path.join(taskDir, 'author-meta.json'), 'utf-8'));
      expect(meta.best.passed).toBe(true);
      expect(runLoop).toHaveBeenCalledTimes(1);
    });

    it('fails with authoring_no_valid_candidate when the author budget expires without a candidate', async () => {
      const taskDir = path.join(remotionDir, 'author-task');
      await fs.mkdir(taskDir, { recursive: true });
      const runLoop = jest.fn(async (...args: any[]) => new Promise((_resolve, reject) => {
        args[4].abortSignal.addEventListener('abort', () => reject(args[4].abortSignal.reason), { once: true });
      }));
      const { service } = makeService(remotionDir, runLoop);
      const props = { scenes: [{ title: '彩虹', narration: '彩虹', beats: [], durationFrames: 180 }] } as any;
      await fs.writeFile(path.join(taskDir, 'props.json'), JSON.stringify(props), 'utf-8');
      await expect((service as any).runAuthorLoop(TASK, props, taskDir, 'Lesson', new VideoBudget(500)))
        .rejects.toMatchObject({ name: 'VideoStageError', code: 'authoring_no_valid_candidate' });
      await expect(fs.access(path.join(taskDir, 'author-meta.json'))).rejects.toThrow();
    });
  });
});
