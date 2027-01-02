import { RemotionRenderService } from '../../src/modules/learning/remotion-render.service';
import { GenerateVideoDataTool } from '../../src/modules/ai/agent/tools/generate-video-data';
import { VoiceService } from '../../src/modules/voice/voice.service';
import { promises as fs } from 'fs';
import { EventEmitter } from 'events';
import * as os from 'os';
import * as path from 'path';
import {
  autoFixErrors,
  checkGeneratedFiles,
} from '../../src/modules/learning/remotion-ts-validator';

jest.mock('../../src/modules/learning/remotion-ts-validator', () => ({
  checkStaticFiles: jest.fn().mockResolvedValue({ passed: true, errors: [], rawOutput: '' }),
  checkGeneratedFiles: jest.fn().mockResolvedValue({ passed: true, errors: [], rawOutput: '' }),
  autoFixErrors: jest.fn().mockResolvedValue({ fixed: 0, unfixed: [] }),
}));

describe('RemotionRenderService', () => {
  let service: RemotionRenderService;
  let generateVideoDataTool: { execute: jest.Mock };
  let voiceService: { textToSpeech: jest.Mock; textToSpeechWithTiming: jest.Mock };
  const originalAllowSilent = process.env.VIDEO_TTS_ALLOW_SILENT;

  afterEach(() => {
    if (originalAllowSilent === undefined) delete process.env.VIDEO_TTS_ALLOW_SILENT;
    else process.env.VIDEO_TTS_ALLOW_SILENT = originalAllowSilent;
  });

  it('refuses to render a silent slide when TTS yields no audio (default)', async () => {
    delete process.env.VIDEO_TTS_ALLOW_SILENT;
    const data = { topic: '测试', slides: [{ title: '一', narration: '这是一段旁白。' }] };
    await expect(
      (service as any).generateNarrationAudioFiles(data),
    ).rejects.toThrow(/TTS failed for slide/);
  });

  beforeEach(() => {
    // 这些用例的 TTS mock 返回空音频：显式允许静默兜底以保持原有断言口径
    process.env.VIDEO_TTS_ALLOW_SILENT = 'on';
    (checkGeneratedFiles as jest.Mock)
      .mockReset()
      .mockResolvedValue({ passed: true, errors: [], rawOutput: '' });
    generateVideoDataTool = {
      execute: jest.fn(),
    };

    voiceService = {
      textToSpeech: jest.fn().mockResolvedValue(Buffer.alloc(0)),
      // 视频链路走带时间戳的版本：词边界缺失/时长 0 时等价于"只有音频"，
      // 与旧行为一致（字幕回退按字数估算）
      textToSpeechWithTiming: jest.fn().mockResolvedValue({
        buffer: Buffer.alloc(0),
        wordBoundaries: [],
        durationMs: 0,
      }),
    };

    service = new RemotionRenderService(
      generateVideoDataTool as unknown as GenerateVideoDataTool,
      voiceService as unknown as VoiceService,
    );
  });

  function createSuccessfulProcess(): any {
    const proc: any = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.pid = 1234;
    proc.killed = false;
    proc.kill = jest.fn();
    setImmediate(() => proc.emit('close', 0, null));
    return proc;
  }

  it('prepares narration audio with bounded scene concurrency', async () => {
    const previousConcurrency = process.env.VIDEO_TTS_CONCURRENCY;
    process.env.VIDEO_TTS_CONCURRENCY = '2';
    let active = 0;
    let maxActive = 0;
    const writeFile = jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'tryGenerateNarrationAudio').mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return {
        buffer: Buffer.from('audio'),
        durationFrames: 90,
        wordBoundaries: [],
      };
    });

    try {
      const { props, cueSheet } = await (service as any).prepareGeneratedPropsWithAudio(
        43,
        {
          props: {
            durationFrames: 270,
            scenes: [
              { title: '第一幕', narration: '第一句。', durationFrames: 90 },
              { title: '第二幕', narration: '第二句。', durationFrames: 90 },
              { title: '第三幕', narration: '第三句。', durationFrames: 90 },
            ],
          },
        },
        'public/task-43',
        'uploads/task-43',
      );

      expect(maxActive).toBe(2);
      expect(props.scenes.every((scene: any) => Boolean(scene.audioSrc))).toBe(true);
      expect(cueSheet.scenes).toHaveLength(3);
      expect(writeFile).toHaveBeenCalledTimes(3);
    } finally {
      writeFile.mockRestore();
      if (previousConcurrency === undefined) delete process.env.VIDEO_TTS_CONCURRENCY;
      else process.env.VIDEO_TTS_CONCURRENCY = previousConcurrency;
    }
  });

  it('forwards the signal as the fourth VoiceService argument', async () => {
    const previousMinBytes = process.env.REMOTION_TTS_MIN_BYTES;
    process.env.REMOTION_TTS_MIN_BYTES = '1';
    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.from('audio'),
      wordBoundaries: [],
      durationMs: 100,
    });
    const controller = new AbortController();

    try {
      await expect(
        (service as any).tryGenerateNarrationAudio('第一句', '第一幕', controller.signal),
      ).resolves.not.toBeNull();
      expect(voiceService.textToSpeechWithTiming).toHaveBeenCalledWith(
        '第一句',
        undefined,
        undefined,
        controller.signal,
      );
    } finally {
      if (previousMinBytes === undefined) delete process.env.REMOTION_TTS_MIN_BYTES;
      else process.env.REMOTION_TTS_MIN_BYTES = previousMinBytes;
    }
  });

  it('aborts immediately during TTS retry backoff without a second call', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    let notifyFailed!: () => void;
    const firstFailed = new Promise<void>((resolve) => {
      notifyFailed = resolve;
    });
    voiceService.textToSpeechWithTiming.mockImplementationOnce(() => {
      notifyFailed();
      return Promise.reject(new Error('temporary TTS failure'));
    });

    try {
      const pending = (service as any).tryGenerateNarrationAudio('第一句', '第一幕', controller.signal);
      await firstFailed;
      await Promise.resolve();
      expect(jest.getTimerCount()).toBe(1);
      const rejected = expect(pending).rejects.toMatchObject({ name: 'VideoTaskDeadlineError' });
      controller.abort();
      await rejected;
      expect(jest.getTimerCount()).toBe(0);
      expect(voiceService.textToSpeechWithTiming).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('forwards the signal to TTS for every prepared scene', async () => {
    const previousMinBytes = process.env.REMOTION_TTS_MIN_BYTES;
    const previousConcurrency = process.env.VIDEO_TTS_CONCURRENCY;
    process.env.REMOTION_TTS_MIN_BYTES = '1';
    process.env.VIDEO_TTS_CONCURRENCY = '1';
    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.from('audio'),
      wordBoundaries: [],
      durationMs: 100,
    });
    const writeFile = jest.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
    const controller = new AbortController();

    try {
      await (service as any).prepareGeneratedPropsWithAudio(
        44,
        {
          props: {
            durationFrames: 180,
            scenes: [
              { title: '第一幕', narration: '第一句。', durationFrames: 90 },
              { title: '第二幕', narration: '第二句。', durationFrames: 90 },
            ],
          },
        },
        'public/task-44',
        'uploads/task-44',
        controller.signal,
      );
      expect(voiceService.textToSpeechWithTiming).toHaveBeenCalledTimes(2);
      for (const call of voiceService.textToSpeechWithTiming.mock.calls) {
        expect(call[3]).toBe(controller.signal);
      }
    } finally {
      writeFile.mockRestore();
      if (previousMinBytes === undefined) delete process.env.REMOTION_TTS_MIN_BYTES;
      else process.env.REMOTION_TTS_MIN_BYTES = previousMinBytes;
      if (previousConcurrency === undefined) delete process.env.VIDEO_TTS_CONCURRENCY;
      else process.env.VIDEO_TTS_CONCURRENCY = previousConcurrency;
    }
  });

  it('builds shell-free Remotion CLI args that preserve Windows browser paths', () => {
    const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    jest
      .spyOn(service as any, 'resolveRemotionCliPath')
      .mockReturnValue(path.join('node_modules', '@remotion', 'cli', 'dist', 'index.js'));
    const invocation = (service as any).buildRemotionCliInvocation([
      'render',
      'TopicVideo',
      'out.mp4',
      `--browser-executable=${chromePath}`,
    ]);

    expect(invocation.command).toBe(process.execPath);
    expect(invocation.args[0]).toContain(
      path.join('node_modules', '@remotion', 'cli', 'dist', 'index.js'),
    );
    expect(invocation.args).toContain(`--browser-executable=${chromePath}`);
    expect(invocation.options).not.toHaveProperty('shell');
  });

  it('uses the safe Remotion CLI helper for fixed renders', async () => {
    const spawnSpy = jest
      .spyOn(service as any, 'spawnRemotionCli')
      .mockImplementation(() => createSuccessfulProcess());
    jest.spyOn(service as any, 'resolveChromePath').mockReturnValue(null);

    await (service as any).runRemotionRender('TopicVideo', 'out.mp4', 'props.json');

    expect(spawnSpy).toHaveBeenCalledWith(
      expect.arrayContaining(['render', 'TopicVideo', 'out.mp4']),
    );
  });

  it('terminates a native render when its attempt is aborted', async () => {
    jest.useFakeTimers();
    const proc = createSuccessfulProcess();
    proc.kill = jest.fn();
    jest.spyOn(service as any, 'spawnRemotionCli').mockReturnValue(proc);
    jest.spyOn(service as any, 'resolveChromePath').mockReturnValue(null);
    const controller = new AbortController();

    try {
      const render = (service as any).runRemotionRender(
        'TopicVideo',
        'out.mp4',
        'props.json',
        undefined,
        controller.signal,
      );
      const rejected = expect(render).rejects.toThrow('cancelled after deadline');
      controller.abort();
      await rejected;
      expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
      jest.advanceTimersByTime(2000);
      expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses the safe Remotion CLI helper for dynamic renders', async () => {
    const spawnSpy = jest
      .spyOn(service as any, 'spawnRemotionCli')
      .mockImplementation(() => createSuccessfulProcess());
    jest.spyOn(service as any, 'resolveChromePath').mockReturnValue(null);

    await (service as any).runGeneratedRemotionRender(
      'entry.ts',
      'GeneratedLesson_tiger',
      'out.mp4',
      'props.json',
    );

    expect(spawnSpy).toHaveBeenCalledWith(
      expect.arrayContaining(['render', 'entry.ts', 'GeneratedLesson_tiger', 'out.mp4']),
    );
  });

  it('uses lesson watch content as TopicVideo props before generic topic fallback', async () => {
    const payload = {
      topic: '四季变化',
      title: '四季变化六步课',
      summary: '通过观察季节变化认识四季特点',
      ageGroup: '5-6',
      watchScene: {
        version: 1,
        stepType: 'watch',
        mode: 'playback',
        scenes: [
          {
            id: 'watch-scene-1',
            title: '春天来了',
            narration: '春天到了，小树发芽了。',
            onScreenText: '春天来了',
            durationSec: 10,
            visual: {
              caption: '观察春天的变化',
              items: [{ id: 'bud', label: '发芽' }],
              characters: [{ id: 'teacher', label: '老师' }],
            },
          },
        ],
      },
      visualStory: {
        scenes: [{ scene: '旧视觉故事', narration: '不会被使用' }],
      },
      videoLesson: {
        title: '四季动画课',
        shots: [{ shot: '旧镜头', narration: '不会被使用' }],
      },
    };

    const result = await service.resolveComposition(payload, payload.ageGroup);

    expect(result.compositionId).toBe('TopicVideo');
    expect(generateVideoDataTool.execute).not.toHaveBeenCalled();
    expect(result.inputProps.title).toBe('四季动画课');
    expect(result.inputProps.subtitle).toBe('通过观察季节变化认识四季特点');
    expect(result.inputProps.slides).toHaveLength(1);
    expect(result.inputProps.slides[0]).toMatchObject({
      title: '春天来了',
      narration: '春天到了，小树发芽了。',
      layout: 'list',
      items: [{ label: '发芽' }, { label: '老师' }],
    });
  });

  it('applies template-aware mapping for structured watch scenes', async () => {
    const result = await service.resolveComposition(
      {
        topic: '四季变化',
        title: '四季变化六步课',
        summary: '通过观察季节变化认识四季特点',
        ageGroup: '5-6',
        watchScene: {
          version: 1,
          stepType: 'watch',
          mode: 'playback',
          scenes: [
            {
              id: 'watch-scene-1',
              title: '春天来了',
              narration: '春天到了，小树发芽了。',
              visual: {
                templateId: 'science.seasons-cycle',
                templateParams: {
                  focusSeason: 0,
                  seasonNames: ['春', '夏', '秋', '冬'],
                },
              },
            },
          ],
        },
        visualStory: {},
        videoLesson: {},
      },
      '5-6',
    );

    expect(result.compositionId).toBe('TopicVideo');
    expect(generateVideoDataTool.execute).not.toHaveBeenCalled();
    expect(result.inputProps.slides[0]).toMatchObject({
      title: '春天来了',
      emoji: '🌸',
      subtitle: '四季轮转',
      bgColor: '#F0FFF4',
      accentColor: '#6BCB77',
      layout: 'grid',
      items: [
        { emoji: '🌸', label: '春' },
        { emoji: '☀️', label: '夏' },
        { emoji: '🍂', label: '秋' },
        { emoji: '❄️', label: '冬' },
      ],
    });
  });

  it('builds supplemental slides from lesson modules before generic topic fallback', async () => {
    const result = await service.resolveComposition(
      {
        topic: '认识动物',
        ageGroup: '5-6',
        title: '动物观察课',
        summary: '观察、练习、测一测',
        watchScene: null,
        visualStory: {},
        videoLesson: {},
        modules: {
          listening: {
            goal: '听听动物叫声',
            audioScript: [{ segment: '猫叫', narration: '小猫喵喵叫。' }],
            questions: ['谁在叫？'],
          },
          reading: {
            goal: '读读动物名称',
            text: '小猫和小狗都是动物。',
            keywords: ['小猫', '小狗'],
          },
          writing: {
            goal: '写一写小猫',
            tracingItems: ['猫'],
            practiceTasks: ['描一描”猫”字'],
          },
          game: {
            activityType: 'matching',
            activityData: {
              title: '动物配对',
              pairs: [
                { left: '猫', right: '小猫' },
                { left: '狗', right: '小狗' },
              ],
            },
          },
          quiz: {
            title: '动物小测验',
            questions: [{ question: '哪一种会喵喵叫？' }, { question: '哪一种会汪汪叫？' }],
          },
        },
      },
      '5-6',
    );

    expect(result.compositionId).toBe('TopicVideo');
    expect(generateVideoDataTool.execute).not.toHaveBeenCalled();
    expect(result.inputProps.title).toBe('动物观察课');
    // Listening is merged into watch slides (which are empty here), so only supplement slides appear
    expect(result.inputProps.slides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: '读读动物名称',
          emoji: '📚',
        }),
        expect.objectContaining({
          title: '写一写小猫',
          emoji: '✍️',
        }),
        expect.objectContaining({
          title: '动物配对',
          emoji: '🎮',
          // 卡片副标题走 ACTIVITY_TYPE_LABELS 的中文文案（matching → 配对练习），
          // 这里断言的是孩子看到的字，不是活动类型的关键字
          subtitle: '配对练习',
        }),
        expect.objectContaining({
          title: '动物小测验',
          emoji: '✅',
          subtitle: '共2道题',
        }),
      ]),
    );
  });

  it('keeps assess slide when watch and all supplemental modules coexist', async () => {
    const result = await service.resolveComposition(
      {
        topic: '认识动物',
        ageGroup: '5-6',
        title: '动物观察课',
        summary: '观察、练习、测一测',
        watchScene: {
          version: 1,
          stepType: 'watch',
          mode: 'playback',
          scenes: [
            { id: 'watch-1', title: '小猫', narration: '认识小猫。' },
            { id: 'watch-2', title: '小狗', narration: '认识小狗。' },
            { id: 'watch-3', title: '小鸟', narration: '认识小鸟。' },
            { id: 'watch-4', title: '小鱼', narration: '认识小鱼。' },
            { id: 'watch-5', title: '小兔', narration: '认识小兔。' },
          ],
        },
        visualStory: {},
        videoLesson: {},
        modules: {
          listening: {
            goal: '听听动物叫声',
            audioScript: [{ segment: '猫叫', narration: '小猫喵喵叫。' }],
          },
          reading: {
            goal: '读读动物名称',
            text: '小猫和小狗都是动物。',
            keywords: ['小猫', '小狗'],
          },
          writing: {
            goal: '写一写小猫',
            tracingItems: ['猫'],
            practiceTasks: ['描一描“猫”字'],
          },
          game: {
            activityType: 'matching',
            activityData: {
              title: '动物配对',
              pairs: [{ left: '猫', right: '小猫' }],
            },
          },
          quiz: {
            title: '动物小测验',
            questions: [{ question: '哪一种会喵喵叫？' }, { question: '哪一种会汪汪叫？' }],
          },
        },
      },
      '5-6',
    );

    expect(result.compositionId).toBe('TopicVideo');
    expect(generateVideoDataTool.execute).not.toHaveBeenCalled();
    expect(result.inputProps.slides).toHaveLength(9);
    expect(result.inputProps.slides.map((slide: any) => slide.title)).toEqual([
      '小猫',
      '小狗',
      '小鸟',
      '小鱼',
      '小兔',
      '读读动物名称',
      '写一写小猫',
      '动物配对',
      '动物小测验',
    ]);
    expect(result.inputProps.slides[8]).toMatchObject({
      title: '动物小测验',
      emoji: '✅',
      subtitle: '共2道题',
    });
  });

  it('synthesizes an underwater background and shark subject for a story scene without a declared place', async () => {
    const visualAssets = {
      resolveSceneEnvironment: jest.fn().mockResolvedValue({
        background: { staticPath: 'generated/sea.svg', provider: 'generated' },
        overlays: [],
      }),
      resolveSlideSubject: jest.fn().mockImplementation(async (label: string) => ({
        staticPath: `generated/${label}.svg`, provider: 'generated',
      })),
    };
    const svc = new RemotionRenderService(
      generateVideoDataTool as unknown as GenerateVideoDataTool,
      voiceService as unknown as VoiceService,
      visualAssets as any,
    );
    const data: any = {
      title: '鲨鱼一家', subtitle: '', introBg: '#000', outroBg: '#000',
      slides: [{
        title: '软骨骨架', bgColor: '#E8F8FF', accentColor: '#00B4D8', layout: 'hero',
        narration: '软骨比较有弹性，能让身体弯曲；鲨鱼游得灵活还和身体形状有关。',
        environment: { overlays: [] },
        animationTemplate: { id: 'language.story-scene', params: {} },
        items: [{ emoji: '🦈', label: '鲨鱼妈妈' }, { emoji: '🐟', label: '鱼' }],
        visual: { characters: [], items: ['软骨骨架'] },
      }],
    };
    await (svc as any).resolveSlideSubjects(data, { topic: '鲨鱼一家' });
    expect(visualAssets.resolveSceneEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ background: '海底' }), '鲨鱼一家', undefined, expect.anything(),
    );
    expect(data.slides[0].backgroundAssetSrc).toBe('generated/sea.svg');
    expect(Object.keys(data.slides[0].characterAssets)).toContain('鲨鱼');
  });

  it('falls back to generic topic video data when lesson watch content is unavailable', async () => {
    generateVideoDataTool.execute.mockResolvedValue({
      title: '认识动物',
      subtitle: '5-6岁启蒙课程',
      introBg: '#667EEA',
      outroBg: '#F093FB',
      slides: [
        {
          title: '小猫',
          bgColor: '#FFF5F5',
          accentColor: '#FF6B6B',
          layout: 'hero',
          narration: '这是小猫。',
        },
      ],
    });

    const result = await service.resolveComposition(
      {
        topic: '认识动物',
        ageGroup: '5-6',
        title: '',
        summary: '',
        visualStory: {},
        videoLesson: {},
      },
      '5-6',
    );

    expect(generateVideoDataTool.execute).toHaveBeenCalledWith({
      topic: '认识动物',
      ageGroup: '5-6',
    });
    expect(result).toEqual({
      compositionId: 'TopicVideo',
      inputProps: {
        title: '认识动物',
        subtitle: '5-6岁启蒙课程',
        introBg: '#667EEA',
        outroBg: '#F093FB',
        // 连续镜头模式为默认下发（VIDEO_RENDER_MODE=slides 才回退）
        renderMode: 'continuous',
        slides: [
          {
            title: '小猫',
            bgColor: '#FFF5F5',
            accentColor: '#FF6B6B',
            layout: 'hero',
            narration: '这是小猫。',
            // 通用兜底也补场景声明走连续层，草原命中本地场景图。
            backgroundAssetSrc: 'assets/lesson/backgrounds/grassland.svg',
            environment: { overlays: [], background: '草原' },
            overlayAssetSrc: [],
          },
        ],
      },
    });
  });

  it('does not attach narrationSrc when legacy TTS returns a zero-byte buffer', async () => {
    // The mock already returns Buffer.alloc(0) by default
    const result = await service.resolveComposition(
      {
        topic: '认识动物',
        ageGroup: '5-6',
        title: '动物观察课',
        summary: '',
        watchScene: {
          version: 1,
          stepType: 'watch',
          mode: 'playback',
          scenes: [{ id: 'watch-1', title: '小猫', narration: '认识小猫。' }],
        },
        visualStory: {},
        videoLesson: {},
      },
      '5-6',
    );

    // Zero-byte TTS responses are a persistent failure — the service should
    // fail fast (1 call) instead of retrying pointlessly.
    expect(voiceService.textToSpeechWithTiming).toHaveBeenCalledTimes(1);
    expect(result.inputProps.slides[0].narrationSrc).toBeUndefined();
    // duration should fall back to text-length estimate
    expect(result.inputProps.slides[0].durationFrames).toBeGreaterThan(0);
  });

  it('does not attach narrationSrc when dynamic TTS returns a zero-byte buffer', async () => {
    let renderedProps: any = null;
    jest
      .spyOn(service as any, 'runGeneratedRemotionRender')
      .mockImplementation(
        async (
          _entryPath: string,
          _compositionId: string,
          _outputPath: string,
          propsPath: string,
        ) => {
          renderedProps = JSON.parse(await fs.readFile(propsPath, 'utf-8'));
        },
      );

    await service.renderGeneratedComposition(
      { id: 77, cacheKey: 'cache-key' } as any,
      {
        compositionId: 'GeneratedLesson_tiger',
        files: [
          { path: 'index.ts', content: 'export {};' },
          { path: 'Root.tsx', content: 'export {};' },
          { path: 'GeneratedLesson.tsx', content: 'export {};' },
        ],
        props: {
          title: '认识动物老虎',
          durationFrames: 180,
          scenes: [
            {
              id: 'scene-1',
              title: '老虎条纹',
              narration: '老虎身上有黑色条纹。',
              generatedVisual: 'tiger-showFeatures-forest-stripe',
              durationFrames: 180,
            },
          ],
        },
        assets: [],
        durationFrames: 180,
        sceneAssetSummary: [
          {
            title: '老虎条纹',
            generatedVisual: 'tiger-showFeatures-forest-stripe',
          },
        ],
      },
      path.join(os.tmpdir(), 'dynamic-remotion-empty-audio.mp4'),
    );

    // Zero-byte TTS responses are a persistent failure — the service should
    // fail fast (1 call) instead of retrying pointlessly.
    expect(voiceService.textToSpeechWithTiming).toHaveBeenCalledTimes(1);
    expect(renderedProps.scenes[0].audioSrc).toBeUndefined();
  }, 60000);

  it('attaches word-level subtitle cues and lets audio decide scene duration', async () => {
    // 30000 B 走 parseMp3 的 40kbps 兜底 ≈ 6.0s 语音 → 180 帧 + 24 帧垫片 = 204 帧
    // 分镜估算只有 180 帧：拿到时间轴后应以语音为准，而不是把 24 帧空等留在句末
    const narration = '老虎身上有黑色条纹。';
    const words = Array.from(narration).filter((ch) => ch !== '。');
    const boundaries = words.map((ch, i) => ({
      text: ch,
      offset: Math.round(i * 0.15 * 1e7),
      duration: Math.round(0.15 * 1e7),
    }));

    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.alloc(30000),
      wordBoundaries: boundaries,
      durationMs: 6000,
    });

    let renderedProps: any = null;
    jest
      .spyOn(service as any, 'runGeneratedRemotionRender')
      .mockImplementation(
        async (
          _entryPath: string,
          _compositionId: string,
          _outputPath: string,
          propsPath: string,
        ) => {
          renderedProps = JSON.parse(await fs.readFile(propsPath, 'utf-8'));
        },
      );

    await service.renderGeneratedComposition(
      { id: 78, cacheKey: 'cache-key-cues' } as any,
      {
        compositionId: 'GeneratedLesson_tiger',
        files: [
          { path: 'index.ts', content: 'export {};' },
          { path: 'Root.tsx', content: 'export {};' },
          { path: 'GeneratedLesson.tsx', content: 'export {};' },
        ],
        props: {
          title: '认识动物老虎',
          durationFrames: 180,
          scenes: [
            {
              id: 'scene-1',
              title: '老虎条纹',
              narration,
              generatedVisual: 'tiger-showFeatures-forest-stripe',
              durationFrames: 180,
            },
          ],
        },
        assets: [],
        durationFrames: 180,
        sceneAssetSummary: [
          { title: '老虎条纹', generatedVisual: 'tiger-showFeatures-forest-stripe' },
        ],
      },
      path.join(os.tmpdir(), 'dynamic-remotion-cues.mp4'),
    );

    const scene = renderedProps.scenes[0];
    expect(scene.subtitlePages).toBeDefined();
    expect(scene.subtitlePages[0].tokens.join('')).toBe(narration);
    expect(scene.subtitlePages[0].starts.length).toBe(scene.subtitlePages[0].tokens.length);
    expect(scene.subtitlePages[0].starts[0]).toBeLessThanOrEqual(1);
    for (let i = 1; i < scene.subtitlePages[0].starts.length; i += 1) {
      expect(scene.subtitlePages[0].starts[i]).toBeGreaterThanOrEqual(
        scene.subtitlePages[0].starts[i - 1],
      );
    }
    expect(scene.durationFrames).toBe(204);
  }, 60000);

  it('writes action anchors for graph nodes whose label is spoken, and skips the rest', async () => {
    const narration = '老虎身上有黑色条纹。';
    const words = Array.from(narration).filter((ch) => ch !== '。');
    const boundaries = words.map((ch, i) => ({
      text: ch,
      offset: Math.round(i * 0.15 * 1e7),
      duration: Math.round(0.15 * 1e7),
    }));

    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.alloc(30000),
      wordBoundaries: boundaries,
      durationMs: 6000,
    });

    let renderedProps: any = null;
    jest
      .spyOn(service as any, 'runGeneratedRemotionRender')
      .mockImplementation(
        async (
          _entryPath: string,
          _compositionId: string,
          _outputPath: string,
          propsPath: string,
        ) => {
          renderedProps = JSON.parse(await fs.readFile(propsPath, 'utf-8'));
        },
      );

    await service.renderGeneratedComposition(
      { id: 81, cacheKey: 'cache-key-anchors' } as any,
      {
        compositionId: 'GeneratedLesson_tiger_anchor',
        files: [
          { path: 'index.ts', content: 'export {};' },
          { path: 'Root.tsx', content: 'export {};' },
          { path: 'GeneratedLesson.tsx', content: 'export {};' },
        ],
        props: {
          title: '认识动物老虎',
          durationFrames: 180,
          scenes: [
            {
              id: 'scene-1',
              title: '老虎条纹',
              narration,
              durationFrames: 180,
              // 森林是旁白里没有的词：不该拿到锚点，必须回退 storyProgress
              sceneGraph: {
                relation: 'chain',
                nodes: [
                  { id: 'n-tiger', label: '老虎', subject: '老虎' },
                  { id: 'n-forest', label: '森林', subject: '森林' },
                ],
                flows: [],
              },
            },
          ],
        },
        assets: [],
        durationFrames: 180,
        sceneAssetSummary: [
          { title: '老虎条纹', generatedVisual: 'tiger-showFeatures-forest-stripe' },
        ],
      },
      path.join(os.tmpdir(), 'dynamic-remotion-anchors.mp4'),
    );

    const scene = renderedProps.scenes[0];
    expect(scene.actionAnchors).toBeDefined();
    expect(Object.keys(scene.actionAnchors)).toEqual(['n-tiger']);
    const window = scene.actionAnchors['n-tiger'];
    expect(window.start).toBeGreaterThanOrEqual(0);
    expect(window.end).toBeLessThanOrEqual(scene.durationFrames);
    expect(window.end).toBeGreaterThan(window.start);
  }, 60000);

  it('preserves an explicitly authored whiteboard template when every Watch scene shares its params', () => {
    const templateParams = {
      sourceImage: 'assets/lesson/whiteboard/shapes-flat.png',
      canvas: { width: 1536, height: 864 },
      regions: [
        {
          id: 'circle',
          sequence: 1,
          region: { x: 220, y: 250, width: 280, height: 210 },
        },
      ],
    };
    const slides = (service as any).buildWatchSlides(
      {
        topic: '认识形状',
        watchScene: {
          scenes: [
            {
              title: '圆形',
              narration: '这是圆形。',
              visual: {
                templateId: 'language.whiteboard-story',
                templateParams,
              },
            },
            {
              title: '再看圆形',
              narration: '圆形滚来滚去。',
              visual: {
                templateId: 'language.whiteboard-story',
                templateParams,
              },
            },
          ],
        },
      },
      'language',
    );

    expect(slides).toHaveLength(2);
    for (const slide of slides) {
      expect(slide.animationTemplate).toEqual({
        id: 'language.whiteboard-story',
        params: templateParams,
      });
    }
  });

  it('prepares a whiteboard Watch scene with timed subtitles and a copied public asset', async () => {
    const narration = '圆形。正方形。三角形。';
    const words = Array.from(narration).filter((ch) => ch !== '。');
    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.alloc(30000),
      wordBoundaries: words.map((text, index) => ({
        text,
        offset: Math.round(index * 0.45 * 1e7),
        duration: Math.round(0.3 * 1e7),
      })),
      durationMs: 5400,
    });

    const result = await service.resolveComposition(
      {
        topic: '认识形状',
        title: '认识形状',
        summary: '画一画圆形、正方形和三角形',
        ageGroup: '3-4',
        watchScene: {
          version: 1,
          stepType: 'watch',
          mode: 'playback',
          scenes: [
            {
              id: 'shapes',
              title: '认识形状',
              narration,
              durationSec: 12,
              animationTemplate: 'language.whiteboard-story',
              animationParams: {
                sourceImage: 'assets/lesson/whiteboard/shapes-flat.png',
                canvas: { width: 1536, height: 864 },
                regions: [
                  {
                    id: 'circle',
                    sequence: 1,
                    subtitle: '圆形。',
                    region: { x: 220, y: 250, width: 280, height: 210 },
                  },
                  {
                    id: 'square',
                    sequence: 2,
                    subtitle: '正方形。',
                    region: { x: 660, y: 250, width: 280, height: 210 },
                  },
                  {
                    id: 'triangle',
                    sequence: 3,
                    subtitle: '三角形。',
                    region: { x: 1080, y: 250, width: 280, height: 210 },
                  },
                ],
              },
            },
          ],
        },
        visualStory: {},
        videoLesson: {},
      },
      '3-4',
    );

    const slide = result.inputProps.slides[0];
    try {
      expect(voiceService.textToSpeech).not.toHaveBeenCalled();
      // 只断言送进合成的文本：音色等可选参数由 resolveVoiceForRole 决定，不属于本用例契约
      expect(voiceService.textToSpeechWithTiming.mock.calls[0][0]).toBe(narration);
      expect(slide.subtitlePages?.length).toBeGreaterThan(0);
      expect(slide.whiteboardAsset).toMatch(/^whiteboard\/whiteboard-/);
      expect(slide.whiteboard).toMatchObject({
        sourceImage: slide.whiteboardAsset,
        timingSource: 'subtitlePages',
        canvas: { width: 1536, height: 864 },
      });
      expect(slide.whiteboard.regions).toHaveLength(3);
      const last = slide.whiteboard.regions[2];
      expect(last.startFrame + last.durationFrames).toBeLessThanOrEqual(slide.durationFrames - 15);
    } finally {
      await service.cleanupNarrationFiles(result.inputProps);
    }
  });

  it('focuses art steps by their headline without turning observation or coloring into one part', async () => {
    const result = await service.resolveComposition(
      {
        topic: '画一朵花',
        title: '跟我画一朵花',
        domain: 'art',
        ageGroup: '5-6',
        visualStory: {
          scenes: [
            {
              scene: '看看真正的花',
              narration: '先看看真正的花：它有花瓣、花心、花茎和叶子。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
            },
            {
              scene: '第三步：画花瓣',
              narration: '现在绕着花心画花瓣，一片挨着一片。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
            },
            {
              scene: '第五步：涂颜色',
              narration: '花瓣涂成粉色，叶子涂成绿色，花心涂成黄色。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
            },
          ],
        },
        videoLesson: {},
      },
      '5-6',
    );

    try {
      const slides = result.inputProps.slides;
      expect(slides[0].animationTemplate).toMatchObject({
        id: 'language.story-scene',
        params: { items: ['花'] },
      });
      expect(slides[1].animationTemplate).toMatchObject({
        id: 'art.whiteboard-demo',
        params: { drawingKind: 'flower', focus: 'petals' },
      });
      expect(slides[2].animationTemplate).toMatchObject({
        id: 'language.story-scene',
        params: { items: ['花'] },
      });
    } finally {
      await service.cleanupNarrationFiles(result.inputProps);
    }
  });

  it('adds focused growth and seed teaching cues without changing whole-flower scenes', () => {
    const leaves = (service as any).resolveSceneAnimationTemplate(
      {
        title: '第四步：画新叶子',
        narration: '花茎长大后，添上两片新叶子。',
        animationTemplate: 'dynamic.story-scene',
      },
      'art',
    );
    const center = (service as any).resolveSceneAnimationTemplate(
      {
        title: '第四步：点出花心种子',
        narration: '在花心点上种子。',
        animationTemplate: 'dynamic.story-scene',
      },
      'art',
    );
    const wholeFlower = (service as any).resolveSceneAnimationTemplate(
      {
        title: '看看真正的花',
        narration: '观察花瓣、叶子和花心。',
        animationTemplate: 'dynamic.story-scene',
      },
      'art',
    );

    expect(leaves.params).toMatchObject({ focus: 'leaves', showGrowth: true });
    expect(center.params).toMatchObject({ focus: 'center', showSeed: true });
    expect(wholeFlower.id).toBe('language.story-scene');
  });

  it('keeps quick-course art explanations and object-form whiteboards on native templates', async () => {
    const whiteboardParams = {
      subject: '画一朵花',
      drawingKind: 'flower',
      steps: ['画一条长长的花茎', '添上两片叶子', '画一圈花瓣', '点出圆圆的花心'],
      colors: ['#FF6B6B', '#4DABF7', '#FFD43B', '#6BCB77'],
      lineColor: '#3B3228',
      paper: '#F7F1E3',
    };
    const result = await service.resolveComposition(
      {
        topic: '画一朵花',
        title: '跟小兔学画花',
        summary: '小兔一步步教小朋友画花。',
        domain: 'art',
        ageGroup: '5-6',
        visualStory: {
          scenes: [
            {
              title: '小兔的画纸',
              narration: '今天，小兔想自己画一朵花。',
              durationSec: 8,
              sceneRole: 'art-explanation',
              performance: { actors: [{ id: 'rabbit', label: '小兔' }] },
              visual: {
                background: { type: 'indoor', themeColor: '#FFF8F0' },
                items: whiteboardParams.steps.map((label) => ({ label })),
              },
            },
            {
              title: '白板示范：画一朵花',
              narration: '今天我们来画一朵花。先画花茎，再画花瓣。',
              durationSec: 18,
              animationTemplate: { id: 'art.whiteboard-demo', params: whiteboardParams },
              animationParams: whiteboardParams,
              visual: {
                templateId: 'art.whiteboard-demo',
                templateParams: whiteboardParams,
                background: { type: 'indoor', themeColor: '#F7F1E3' },
              },
            },
            {
              title: '先画圆圆的花心',
              narration: '先在纸的中间画一个小圆圈，就是花心。',
              durationSec: 8,
              animationTemplate: { id: 'dynamic.story-scene', params: {} },
              performance: { actors: [{ id: 'rabbit', label: '小兔' }] },
            },
            {
              title: '花儿画好啦',
              narration: '小兔把画送给妈妈，妈妈笑得好开心。',
              durationSec: 8,
              animationTemplate: 'dynamic.story-scene',
              performance: {
                actors: [
                  { id: 'rabbit', label: '小兔' },
                  { id: 'bear', label: '妈妈' },
                ],
              },
            },
          ],
        },
        videoLesson: {},
      },
      '5-6',
    );

    try {
      const slides = result.inputProps.slides;
      expect(slides).toHaveLength(4);
      expect(slides[0].title).toBe('小兔的画纸');
      expect(slides[0].animationTemplate?.id).toBe('art.explanation-card');
      expect(slides[1].animationTemplate).toEqual({
        id: 'art.whiteboard-demo',
        params: whiteboardParams,
      });
      expect(slides[2].animationTemplate).toMatchObject({
        id: 'art.whiteboard-demo',
        params: { drawingKind: 'flower', focus: 'center' },
      });
      expect(slides[3].animationTemplate).toMatchObject({
        id: 'language.story-scene',
        params: { characters: ['rabbit', 'bear'], items: ['花'] },
      });
    } finally {
      await service.cleanupNarrationFiles(result.inputProps);
    }
  });

  it('uses timed narration for the procedural art whiteboard without requiring a raster asset', async () => {
    const narration = '今天我们来画一朵花。先画花茎，再画花瓣，最后涂上颜色。';
    const words = Array.from(narration).filter((ch) => ch !== '，' && ch !== '。');
    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.alloc(30000),
      wordBoundaries: words.map((text, index) => ({
        text,
        offset: Math.round(index * 0.25 * 1e7),
        duration: Math.round(0.18 * 1e7),
      })),
      durationMs: 6200,
    });

    const result = await service.resolveComposition(
      {
        topic: '画一朵花',
        title: '画一朵花',
        summary: '',
        ageGroup: '5-6',
        watchScene: {
          scenes: [
            {
              title: '白板示范',
              narration,
              durationSec: 18,
              animationTemplate: 'art.whiteboard-demo',
              animationParams: {
                subject: '画一朵花',
                drawingKind: 'flower',
                steps: ['画花茎', '画叶子', '画花瓣', '点花心'],
                colors: ['#FF6B6B', '#6BCB77', '#FFD43B'],
              },
            },
          ],
        },
        visualStory: {},
        videoLesson: {},
      },
      '5-6',
    );

    const slide = result.inputProps.slides[0];
    try {
      expect(voiceService.textToSpeech).not.toHaveBeenCalled();
      // 只断言送进合成的文本：音色等可选参数由 resolveVoiceForRole 决定，不属于本用例契约
      expect(voiceService.textToSpeechWithTiming.mock.calls[0][0]).toBe(narration);
      expect(slide.animationTemplate?.id).toBe('art.whiteboard-demo');
      expect(slide.subtitlePages?.length).toBeGreaterThan(0);
      expect(slide.whiteboard).toBeUndefined();
      expect(slide.whiteboardAsset).toBeUndefined();
    } finally {
      await service.cleanupNarrationFiles(result.inputProps);
    }
  });

  it.each([
    {
      templateId: 'math.whiteboard-explain',
      topic: '5减3等于几',
      kind: 'arithmetic',
      operation: 'subtraction',
      narration: '左边摆5个学具，再拿走3个学具，还剩2个。',
    },
    {
      templateId: 'science.whiteboard-process',
      topic: '磁铁为什么能吸住铁钉',
      kind: 'magnet',
      operation: undefined,
      narration: '把铁钉靠近磁铁，铁钉会被吸住，木块不会被吸住。',
    },
  ])('uses timed narration for $templateId without a raster asset', async (fixture) => {
    const words = Array.from(fixture.narration).filter((ch) => ch !== '，' && ch !== '。');
    voiceService.textToSpeechWithTiming.mockResolvedValue({
      buffer: Buffer.alloc(30000),
      wordBoundaries: words.map((text, index) => ({
        text,
        offset: Math.round(index * 0.25 * 1e7),
        duration: Math.round(0.18 * 1e7),
      })),
      durationMs: 6200,
    });
    const params = {
      subject: fixture.topic,
      kind: fixture.kind,
      operation: fixture.operation,
      steps: ['观察', '摆一摆', '说一说', '找结果'],
    };

    const result = await service.resolveComposition(
      {
        topic: fixture.topic,
        title: fixture.topic,
        summary: '',
        ageGroup: '5-6',
        watchScene: {
          scenes: [
            {
              title: '白板讲解',
              narration: fixture.narration,
              durationSec: 18,
              animationTemplate: fixture.templateId,
              animationParams: params,
            },
          ],
        },
        visualStory: {},
        videoLesson: {},
      },
      '5-6',
    );

    const slide = result.inputProps.slides[0];
    try {
      expect(voiceService.textToSpeech).not.toHaveBeenCalled();
      // 只断言送进合成的文本：音色等可选参数由 resolveVoiceForRole 决定，不属于本用例契约
      expect(voiceService.textToSpeechWithTiming.mock.calls[0][0]).toBe(fixture.narration);
      expect(slide.animationTemplate).toEqual({ id: fixture.templateId, params });
      expect(slide.subtitlePages?.length).toBeGreaterThan(0);
      expect(slide.subtitlePages?.flatMap((page: any) => page.tokens).join('')).toBe(
        fixture.narration,
      );
      expect(slide.whiteboard).toBeUndefined();
      expect(slide.whiteboardAsset).toBeUndefined();
      expect(slide.bgColor).toBe('#F7F1E3');
      expect(slide.items?.map((item: any) => item.label)).toEqual(params.steps);
    } finally {
      await service.cleanupNarrationFiles(result.inputProps);
    }
  });

  it('falls back to a standard slide when the whiteboard asset dimensions do not match', async () => {
    const result = await service.resolveComposition(
      {
        topic: '认识形状',
        title: '认识形状',
        summary: '',
        ageGroup: '3-4',
        watchScene: {
          version: 1,
          stepType: 'watch',
          mode: 'playback',
          scenes: [
            {
              id: 'shapes',
              title: '认识形状',
              narration: '这是圆形。',
              animationTemplate: 'language.whiteboard-story',
              animationParams: {
                sourceImage: 'assets/lesson/whiteboard/shapes-flat.png',
                canvas: { width: 1280, height: 720 },
                regions: [
                  {
                    id: 'circle',
                    sequence: 1,
                    region: { x: 10, y: 10, width: 100, height: 100 },
                  },
                ],
              },
            },
          ],
        },
        visualStory: {},
        videoLesson: {},
      },
      '3-4',
    );

    expect(result.inputProps.slides[0].animationTemplate).toBeUndefined();
    expect(result.inputProps.slides[0].whiteboard).toBeUndefined();
    expect(result.inputProps.slides[0].title).toBe('认识形状');
  });

  it('removes stale runtime whiteboard copies without touching authored assets', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'whiteboard-cleanup-'));
    const whiteboardDir = path.join(root, 'public', 'whiteboard');
    const runtimeFile = path.join(whiteboardDir, 'whiteboard-0123456789abcdef-42-deadbeef.png');
    const authoredFile = path.join(whiteboardDir, 'shapes-flat.png');
    (service as any).remotionDir = root;

    try {
      await fs.mkdir(whiteboardDir, { recursive: true });
      await fs.writeFile(runtimeFile, 'runtime');
      await fs.writeFile(authoredFile, 'authored');

      await (service as any).cleanupStaleWhiteboardAssets();

      await expect(fs.access(runtimeFile)).rejects.toThrow();
      await expect(fs.readFile(authoredFile, 'utf-8')).resolves.toBe('authored');
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('forwards the signal through prepared composition type checks and rechecks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prepared-ts-signal-'));
    const taskDir = path.join(root, 'task-1');
    await fs.mkdir(taskDir, { recursive: true });
    const controller = new AbortController();
    const tsError = {
      file: 'GeneratedLesson.tsx',
      line: 1,
      col: 1,
      code: 'TS1',
      message: 'fix me',
    };
    (checkGeneratedFiles as jest.Mock)
      .mockResolvedValueOnce({ passed: false, errors: [tsError], rawOutput: '' })
      .mockResolvedValueOnce({ passed: true, errors: [], rawOutput: '' });
    // A claimed repair must still be verified by the compiler.
    (autoFixErrors as jest.Mock).mockResolvedValueOnce({ fixed: 1, unfixed: [] });
    const render = jest
      .spyOn(service as any, 'runGeneratedRemotionRender')
      .mockResolvedValue(undefined);

    try {
      await service.renderPreparedComposition(
        taskDir,
        'Comp',
        '/tmp/out.mp4',
        undefined,
        controller.signal,
      );
      expect(checkGeneratedFiles).toHaveBeenNthCalledWith(
        1,
        taskDir,
        (service as any).remotionDir,
        controller.signal,
      );
      expect(checkGeneratedFiles).toHaveBeenNthCalledWith(
        2,
        taskDir,
        (service as any).remotionDir,
        controller.signal,
      );
      expect(render).toHaveBeenCalledWith(
        path.join(taskDir, 'index.ts'),
        'Comp',
        '/tmp/out.mp4',
        path.join(taskDir, 'props.json'),
        undefined,
        controller.signal,
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('does not render a prepared composition when cancellation occurs during type checking', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prepared-ts-abort-'));
    const taskDir = path.join(root, 'task-1');
    await fs.mkdir(taskDir, { recursive: true });
    const controller = new AbortController();
    (checkGeneratedFiles as jest.Mock).mockImplementationOnce(async () => {
      controller.abort();
      return { passed: true, errors: [], rawOutput: '' };
    });
    const render = jest.spyOn(service as any, 'runGeneratedRemotionRender');

    try {
      await expect(
        service.renderPreparedComposition(
          taskDir,
          'Comp',
          '/tmp/out.mp4',
          undefined,
          controller.signal,
        ),
      ).rejects.toMatchObject({ name: 'VideoTaskDeadlineError' });
      expect(checkGeneratedFiles).toHaveBeenCalledWith(
        taskDir,
        (service as any).remotionDir,
        controller.signal,
      );
      expect(render).not.toHaveBeenCalled();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps the authored checkpoint dir on render failure, cleans otherwise', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'prepared-'));
    const taskDir = path.join(root, 'task-1-abc');
    await fs.mkdir(taskDir, { recursive: true });
    await fs.writeFile(path.join(taskDir, 'props.json'), '{}', 'utf-8');
    await fs.writeFile(path.join(taskDir, 'index.ts'), '', 'utf-8');
    jest
      .spyOn(service as any, 'runGeneratedRemotionRender')
      .mockRejectedValue(new Error('render died'));
    const removeSpy = jest.spyOn(service as any, 'safeRemove').mockResolvedValue(undefined);
    const warnSpy = jest.spyOn((service as any).logger, 'warn');
    const logSpy = jest.spyOn((service as any).logger, 'log');

    try {
      // 无 checkpoint：失败照常清理
      await expect(
        (service as any).renderPreparedComposition(taskDir, 'Comp', '/tmp/out.mp4'),
      ).rejects.toThrow('render died');
      expect(removeSpy).toHaveBeenCalledWith(taskDir);

      // 有创作 checkpoint：失败留目录给重试续渲
      removeSpy.mockClear();
      await fs.writeFile(
        path.join(taskDir, 'author-meta.json'),
        JSON.stringify({ propsHash: 'x', stillsRounds: 1 }),
        'utf-8',
      );
      await expect(
        (service as any).renderPreparedComposition(taskDir, 'Comp', '/tmp/out.mp4'),
      ).rejects.toThrow('render died');
      expect(removeSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('render failed — keeping authored checkpoint'));

      // 全量渲染成功也保留 checkpoint：后续终检 QA 失败仍可续渲/定向修复
      removeSpy.mockClear();
      warnSpy.mockClear();
      (service as any).runGeneratedRemotionRender.mockResolvedValue(undefined);
      await (service as any).renderPreparedComposition(taskDir, 'Comp', '/tmp/out.mp4');
      expect(removeSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('keeping authored checkpoint for QA and retry'));
    } finally {
      warnSpy.mockRestore();
      logSpy.mockRestore();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
