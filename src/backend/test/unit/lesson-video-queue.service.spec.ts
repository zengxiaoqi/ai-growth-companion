import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { LessonVideoQueueService } from '../../src/modules/learning/lesson-video-queue.service';
import { buildSceneTimeline } from '../../src/modules/learning/visual-qa.service';
import { ScienceFactGateError } from '../../src/modules/learning/science-fact-guards';
import { VideoStageError } from '../../src/modules/learning/video-reliability';
import {
  announcePortOwner,
  isWorkerActive,
  markWorkerInactive,
} from '../../src/common/instance-guard';
import * as filmTiming from '../../src/modules/learning/video/film-timing';
import {
  RENDERED_VIDEO_LESSON_KEY,
  RENDERED_VISUAL_STORY_KEY,
} from '../../src/modules/learning/video/derived-content-view';

describe('LessonVideoQueueService', () => {
  let service: LessonVideoQueueService;
  let taskRepo: {
    update: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let contentRepo: { update: jest.Mock; findOne: jest.Mock; createQueryBuilder: jest.Mock };
  let aiService: { renderTeachingVideoFromPack: jest.Mock };
  let remotionRender: {
    resolveComposition: jest.Mock;
    renderComposition: jest.Mock;
    renderGeneratedComposition: jest.Mock;
    cleanupNarrationFiles: jest.Mock;
  };
  let hyperframesRender: {
    renderLessonVideo: jest.Mock;
  };
  let dshBridge: {
    renderWithDsh: jest.Mock;
    ensureBrowserCompatible: jest.Mock;
  };

  beforeEach(() => {
    taskRepo = {
      update: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      save: jest.fn().mockImplementation(async (x) => x),
      createQueryBuilder: jest.fn(),
    };
    (taskRepo as any).manager = {
      transaction: jest.fn(async (work: any) =>
        work({ createQueryBuilder: taskRepo.createQueryBuilder }),
      ),
    };

    contentRepo = {
      update: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(),
    };

    aiService = {
      renderTeachingVideoFromPack: jest.fn().mockResolvedValue(null),
    };

    remotionRender = {
      resolveComposition: jest.fn(),
      renderComposition: jest.fn(),
      renderGeneratedComposition: jest
        .fn()
        .mockResolvedValue({ timeline: undefined, cueSheet: undefined }),
      cleanupNarrationFiles: jest.fn().mockResolvedValue(undefined),
    };

    hyperframesRender = {
      renderLessonVideo: jest.fn(),
    };

    dshBridge = {
      renderWithDsh: jest.fn().mockResolvedValue(null),
      ensureBrowserCompatible: jest.fn(async (videoPath: string) => videoPath),
    };

    service = new LessonVideoQueueService(
      taskRepo as any,
      contentRepo as any,
      aiService as any,
      remotionRender as any,
      hyperframesRender as any,
      dshBridge as any,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('guards attempt writes with attemptToken and processing status', async () => {
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const where = jest.fn().mockReturnValue({ execute });
    const set = jest.fn().mockReturnValue({ where });
    const update = jest.fn().mockReturnValue({ set });
    taskRepo.createQueryBuilder.mockReturnValue({ update });

    const task = { id: 43, attemptToken: 'attempt-43', progress: 0, actualEngine: null };
    await expect((service as any).updateTaskAttempt(
      task,
      { progress: 50, actualEngine: 'agent-remotion' },
    )).resolves.toBe(true);

    expect(task).toMatchObject({ progress: 50, actualEngine: 'agent-remotion' });

    expect(where).toHaveBeenCalledWith(
      'id = :id AND attemptToken = :attemptToken AND status = :status',
      { id: 43, attemptToken: 'attempt-43', status: 'processing' },
    );
  });

  it('reports when a fenced attempt update affects no rows', async () => {
    const execute = jest.fn().mockResolvedValue({ affected: 0 });
    const where = jest.fn().mockReturnValue({ execute });
    const set = jest.fn().mockReturnValue({ where });
    const update = jest.fn().mockReturnValue({ set });
    taskRepo.createQueryBuilder.mockReturnValue({ update });

    const task = { id: 43, attemptToken: 'expired-attempt', progress: 0 };
    await expect(
      (service as any).updateTaskAttempt(
        task,
        { progress: 99 },
      ),
    ).resolves.toBe(false);
    expect(task.progress).toBe(0);
  });

  it('isolates temporary render files by attempt token', () => {
    const first = (service as any).attemptOutputPath(
      { id: 43, cacheKey: 'same-cache', attemptToken: 'attempt-a', attemptCount: 1 },
      'dynamic-remotion.mp4',
    );
    const second = (service as any).attemptOutputPath(
      { id: 43, cacheKey: 'same-cache', attemptToken: 'attempt-b', attemptCount: 2 },
      'dynamic-remotion.mp4',
    );

    expect(first).not.toBe(second);
    expect(first).toContain('attempt-a');
    expect(second).toContain('attempt-b');
  });

  it('transcodes an attempt-scoped cache file without publishing it', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson-video-cache-'));
    (service as any).storageDir = root;
    dshBridge.ensureBrowserCompatible.mockImplementation(async (videoPath: string) => {
      const compatiblePath = videoPath.replace(/\.mp4$/i, '.compat.mp4');
      await fs.writeFile(compatiblePath, Buffer.from('compatible-video'));
      return compatiblePath;
    });

    try {
      const prepared = await (service as any).prepareVideoToCache(
        { id: 43, cacheKey: 'shared-cache', attemptToken: 'attempt-a' },
        Buffer.from('original-video'),
      );

      expect(prepared.tempPath).toContain('attempt-a');
      expect(prepared.tempPath).not.toBe(prepared.targetPath);
      expect(prepared.targetPath).toBe(path.join(root, 'shared-cache.compat.mp4'));
      expect(await fs.readFile(prepared.tempPath, 'utf-8')).toBe('compatible-video');
      await expect(fs.access(prepared.targetPath)).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('does not promote a cached video when attempt ownership expired during preparation', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson-video-cache-'));
    (service as any).storageDir = root;
    const tempPath = path.join(root, 'shared-cache-attempt-a-cache-publish.mp4');
    const targetPath = path.join(root, 'shared-cache.mp4');
    await fs.writeFile(tempPath, Buffer.from('stale-video'));
    const execute = jest.fn().mockResolvedValue({ affected: 0 });
    const where = jest.fn().mockReturnValue({ execute });
    const set = jest.fn().mockReturnValue({ where });
    const update = jest.fn().mockReturnValue({ set });
    taskRepo.createQueryBuilder.mockReturnValue({ update });

    try {
      await expect(
        (service as any).publishPreparedVideo(
          { id: 43, cacheKey: 'shared-cache', attemptToken: 'attempt-a' },
          { tempPath, targetPath },
          { completedAt: new Date(), expiresAt: new Date() },
        ),
      ).rejects.toMatchObject({ name: 'VideoAttemptSupersededError' });
      await expect(fs.access(targetPath)).rejects.toThrow();
      await expect(fs.access(tempPath)).rejects.toThrow();
      expect(where).toHaveBeenCalledWith(
        'id = :id AND attemptToken = :attemptToken AND status = :status',
        { id: 43, attemptToken: 'attempt-a', status: 'processing' },
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('atomically promotes a prepared video while completing the owning attempt', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lesson-video-cache-'));
    (service as any).storageDir = root;
    const tempPath = path.join(root, 'shared-cache-attempt-a-cache-publish.mp4');
    const targetPath = path.join(root, 'shared-cache.mp4');
    await fs.writeFile(tempPath, Buffer.from('owned-video'));
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const where = jest.fn().mockReturnValue({ execute });
    const set = jest.fn().mockReturnValue({ where });
    const update = jest.fn().mockReturnValue({ set });
    taskRepo.createQueryBuilder.mockReturnValue({ update });
    const completedAt = new Date();

    try {
      await expect(
        (service as any).publishPreparedVideo(
          { id: 43, cacheKey: 'shared-cache', attemptToken: 'attempt-a' },
          { tempPath, targetPath },
          { completedAt, expiresAt: completedAt },
        ),
      ).resolves.toBe(targetPath);
      expect(set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'completed',
          localVideoPath: targetPath,
          completedAt,
        }),
      );
      expect(await fs.readFile(targetPath, 'utf-8')).toBe('owned-video');
      await expect(fs.access(tempPath)).rejects.toThrow();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('fences storyboard content writes to the active attempt', async () => {
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const andWhere = jest.fn().mockReturnValue({ execute });
    const where = jest.fn().mockReturnValue({ andWhere });
    const set = jest.fn().mockReturnValue({ where });
    const update = jest.fn().mockReturnValue({ set });
    contentRepo.createQueryBuilder.mockReturnValue({ update });
    contentRepo.findOne.mockResolvedValue({
      id: 77,
      title: '旧标题',
      content: JSON.stringify({ title: '旧标题' }),
    });

    await (service as any).persistStoryboardToContent(
      { id: 43, contentId: 77, attemptToken: 'attempt-current' },
      {
        __contentSource: 'quick_generate',
        __contentType: 'video_lesson',
        topic: '水循环',
        __storyboard: { scenes: [] },
        visualStory: { scenes: [{ title: '蒸发' }] },
      },
    );

    expect(andWhere).toHaveBeenCalledWith(expect.stringContaining('attemptToken = :attemptToken'), {
      taskId: 43,
      attemptToken: 'attempt-current',
      status: 'processing',
    });
    expect(contentRepo.update).not.toHaveBeenCalled();
  });

  describe('派生写回不污染 cacheKey 种子', () => {
    const authoredContent = () => ({
      id: 111,
      title: '小兔子讲故事',
      topic: '小兔子讲故事',
      domain: 'language',
      subtitle: '一个故事',
      ageRange: '5-6',
      source: 'quick_generate',
      contentType: 'video_lesson',
      updatedAt: new Date('2026-12-05T00:00:00Z'),
      content: {
        title: '小兔子讲故事',
        topic: '小兔子讲故事',
        domain: 'language',
        summary: '一个故事',
        ageGroup: '5-6',
        videoLesson: { title: '小兔子讲故事', shots: [{ shot: '开场', narration: '小兔子来了' }] },
        visualStory: { scenes: [{ scene: '开场', narration: '小兔子来了' }] },
      },
    });

    const renderPayload = () => ({
      __contentSource: 'quick_generate',
      __contentType: 'video_lesson',
      topic: '小兔子讲故事',
      title: '小兔子讲故事',
      __storyboard: { scenes: [{ title: '开场' }] },
      videoLesson: { title: '小兔子讲故事 视频讲解', shots: [{ shot: '开场', narration: '小兔子来了' }] },
      visualStory: {
        scenes: [{ scene: '开场', narration: '小兔子来了', beats: [{ type: 'enter' }] }],
      },
    });

    const seedPayload = (content: any) =>
      (service as any).ensureWhiteboardPayload(
        (service as any).syncVideoPayloadFromWatchScene(
          (service as any).buildPackPayloadFromContent(content),
        ),
      );

    it('只写派生键，不覆盖作者字段与标题列，也不推进 updatedAt', async () => {
      const content = authoredContent();
      contentRepo.findOne.mockResolvedValue(content);
      let patch: any = null;
      contentRepo.update.mockImplementation(async (_id: number, value: any) => {
        patch = value;
      });

      await (service as any).persistStoryboardToContent({ id: 43, contentId: 111 }, renderPayload());

      expect(contentRepo.update).toHaveBeenCalledTimes(1);
      expect(patch.content.videoLesson).toEqual(content.content.videoLesson);
      expect(patch.content.visualStory).toEqual(content.content.visualStory);
      expect(patch.content[RENDERED_VIDEO_LESSON_KEY]).toEqual(renderPayload().videoLesson);
      expect(patch.content[RENDERED_VISUAL_STORY_KEY]).toEqual(renderPayload().visualStory);
      expect(patch.content.generatedStoryboard).toEqual(renderPayload().__storyboard);
      expect(patch.updatedAt).toBe(content.updatedAt);
      expect(patch).not.toHaveProperty('title');
      expect(patch).not.toHaveProperty('subtitle');
      expect(patch).not.toHaveProperty('domain');
    });

    it('写回之后同一份作者内容算出的 cacheKey 不变（复用能命中自己）', async () => {
      const content = authoredContent();
      contentRepo.findOne.mockResolvedValue(content);
      contentRepo.update.mockImplementation(async (_id: number, value: any) => {
        content.content = value.content;
        if (value.updatedAt !== undefined) content.updatedAt = value.updatedAt;
      });

      const before = await (service as any).computeCacheKey(content, seedPayload(content));
      await (service as any).persistStoryboardToContent({ id: 43, contentId: 111 }, renderPayload());
      const after = await (service as any).computeCacheKey(content, seedPayload(content));

      expect(after).toBe(before);
    });

    it('把渲染产物写回作者字段并推进 updatedAt 时 cacheKey 会变（旧行为对照）', async () => {
      const content = authoredContent();
      const before = await (service as any).computeCacheKey(content, seedPayload(content));

      const legacy = {
        ...content,
        updatedAt: new Date('2026-12-05T01:00:00Z'),
        content: {
          ...content.content,
          videoLesson: renderPayload().videoLesson,
          visualStory: renderPayload().visualStory,
        },
      };
      const after = await (service as any).computeCacheKey(legacy, seedPayload(legacy));

      expect(after).not.toBe(before);
    });

    it('作者修订仍然让 cacheKey 变化（修缓存不能放过真实改动）', async () => {
      const content = authoredContent();
      const before = await (service as any).computeCacheKey(content, seedPayload(content));

      const edited = {
        ...content,
        content: {
          ...content.content,
          visualStory: { scenes: [{ scene: '开场', narration: '改过的旁白' }] },
        },
      };
      const after = await (service as any).computeCacheKey(edited, seedPayload(edited));

      expect(after).not.toBe(before);
    });
  });

  it('forwards the attempt signal to native and HyperFrames renderers', async () => {
    const task: any = { id: 43, cacheKey: 'cache-43', attemptToken: 'attempt-43' };
    const controller = new AbortController();
    (service as any).attemptSignals.set(task, controller);
    jest.spyOn(service as any, 'updateTaskAttempt').mockResolvedValue(undefined);
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: {},
    });
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));

    await (service as any).generateByRemotion(task, { topic: '水循环' });
    await (service as any).generateByHyperframes(task, { topic: '水循环' });

    expect(remotionRender.renderComposition).toHaveBeenCalledWith(
      'TopicVideo',
      {},
      expect.stringContaining('attempt-43'),
      expect.any(Function),
      controller.signal,
    );
    expect(hyperframesRender.renderLessonVideo).toHaveBeenCalledWith(
      task,
      { topic: '水循环' },
      expect.any(Function),
      controller.signal,
    );
  });

  it('adopts a repair only when it improves QA without new blockers', () => {
    const original: any = {
      score: 60,
      passed: false,
      issues: [
        {
          sceneId: 'scene-1',
          issue: '焦点不够明显',
          severity: 'major',
          fixTarget: 'dsl',
          fixHint: '增加 focus-ring',
        },
      ],
    };

    expect((service as any).shouldAdoptRepair(original, { ...original, score: 55 })).toBe(false);
    expect(
      (service as any).shouldAdoptRepair(original, {
        ...original,
        score: 65,
        issues: [
          ...original.issues,
          {
            sceneId: 'scene-1',
            issue: '主体缺失',
            severity: 'blocker',
            fixTarget: 'asset',
            fixHint: '补主体',
          },
        ],
      }),
    ).toBe(false);
    expect(
      (service as any).shouldAdoptRepair(original, {
        ...original,
        score: 80,
        passed: true,
        issues: [],
      }),
    ).toBe(true);
  });

  it('adopts a repair when blockers shrink per scene even if issues are reworded', () => {
    const original: any = {
      score: 56,
      passed: false,
      issues: [
        { sceneId: 'scene-1', issue: '底部屏幕文字被黑色字幕条压住', severity: 'blocker', fixTarget: 'dsl', fixHint: '' },
        { sceneId: 'scene-1', issue: '旁白主体手未出现', severity: 'blocker', fixTarget: 'asset', fixHint: '' },
        { sceneId: 'scene-6', issue: '五只小鸭只画了一只', severity: 'blocker', fixTarget: 'asset', fixHint: '' },
        { sceneId: 'scene-6', issue: '手指图标只有一根', severity: 'blocker', fixTarget: 'asset', fixHint: '' },
      ],
    };
    // 同一幕的 blocker 换了一种说法、少了一个：按每幕数量比较应采纳
    const repaired: any = {
      score: 61,
      passed: false,
      issues: [
        { sceneId: 'scene-1', issue: '标题被遮挡，字幕后透出另一层字', severity: 'blocker', fixTarget: 'dsl', fixHint: '' },
        { sceneId: 'scene-1', issue: '手指图形未出现', severity: 'blocker', fixTarget: 'asset', fixHint: '' },
        { sceneId: 'scene-6', issue: '手势图标与数量不符', severity: 'blocker', fixTarget: 'asset', fixHint: '' },
      ],
    };
    expect((service as any).shouldAdoptRepair(original, repaired)).toBe(true);
    expect((service as any).blockerGainedScenes(original, repaired)).toEqual([]);

    // 某幕原本没有 blocker，修复后出现一个：即使总分更高也拒绝
    const regressed: any = {
      score: 70,
      passed: false,
      issues: [
        ...repaired.issues,
        { sceneId: 'scene-3', issue: '新增遮挡', severity: 'blocker', fixTarget: 'code', fixHint: '' },
      ],
    };
    expect((service as any).shouldAdoptRepair(original, regressed)).toBe(false);
    expect((service as any).blockerGainedScenes(original, regressed)).toEqual(['scene-3:0→1']);
  });

  it('refreshes the payload and cache key when retrying a task without a persisted storyboard', async () => {
    const task = {
      id: 36,
      contentId: 77,
      childId: 2,
      status: 'failed',
      cacheKey: 'stale-cache',
      requestPayload: { topic: '旧分镜' },
      attemptCount: 2,
      qaScore: 91,
      qaPassed: true,
      qaRounds: 1,
      qaEvidence: { verdict: { score: 91 } },
      actualEngine: 'agent-remotion',
    };
    const content = { id: 77, topic: '画一朵花', domain: 'science' };
    const payload = { topic: '最新分镜', domain: 'science', watchScene: { scenes: [] } };
    taskRepo.findOne.mockResolvedValueOnce(task);
    contentRepo.findOne.mockResolvedValueOnce(content);
    jest.spyOn(service as any, 'buildPackPayloadFromContent').mockReturnValue(payload);
    jest
      .spyOn(service as any, 'syncVideoPayloadFromWatchScene')
      .mockImplementation((value) => value);
    const cacheKey = jest.spyOn(service as any, 'computeCacheKey').mockResolvedValue('fresh-cache');

    const retried = await service.retryTask(36, 2);

    expect(contentRepo.findOne).toHaveBeenCalledWith({ where: { id: 77 } });
    expect(cacheKey).toHaveBeenCalledWith(content, payload, 'auto');
    expect(retried).toMatchObject({
      status: 'pending',
      cacheKey: 'fresh-cache',
      requestPayload: payload,
      progress: 0,
      attemptCount: 2,
      errorMessage: null,
      qaScore: null,
      qaPassed: null,
      qaRounds: 0,
      qaEvidence: null,
      actualEngine: null,
    });
  });

  it('preserves the payload and cache key when retrying a checkpointed storyboard', async () => {
    const payload = {
      topic: '神奇的泡泡糖',
      __storyboard: { scenes: [{ title: '发现泡泡糖' }] },
      visualStory: { scenes: [{ title: '发现泡泡糖' }] },
    };
    const task = {
      id: 45,
      contentId: 82,
      childId: 2,
      status: 'failed',
      cacheKey: 'checkpoint-cache',
      requestPayload: payload,
      attemptCount: 3,
    };
    taskRepo.findOne.mockResolvedValueOnce(task);
    const cacheKey = jest.spyOn(service as any, 'computeCacheKey');

    const retried = await service.retryTask(45, 2);

    expect(contentRepo.findOne).not.toHaveBeenCalled();
    expect(cacheKey).not.toHaveBeenCalled();
    expect(retried.requestPayload).toBe(payload);
    expect(retried.cacheKey).toBe('checkpoint-cache');
    expect(retried.attemptCount).toBe(3);
    expect(retried.attemptToken).toBeNull();
  });

  it('prefers native Remotion for whiteboard scenes in auto and remotion modes only', () => {
    const payload = {
      watchScene: {
        scenes: [
          {
            visual: {
              templateId: 'language.whiteboard-story',
              templateParams: { sourceImage: 'whiteboard/shapes.png' },
            },
          },
        ],
      },
    };

    expect((service as any).resolveEngineOrder('auto', payload)[0]).toBe('remotion');
    expect((service as any).resolveEngineOrder('remotion', payload)).toEqual([
      'remotion',
      'dynamic-remotion',
    ]);
    expect((service as any).resolveEngineOrder('agent-remotion', payload)[0]).toBe(
      'agent-remotion',
    );
    expect((service as any).resolveEngineOrder('hyperframes', payload)).toEqual(['hyperframes']);
    expect((service as any).normalizeRenderEngine('dynamic-remotion')).toBe('dynamic-remotion');
    expect((service as any).resolveEngineOrder('dynamic-remotion', payload)).toEqual([
      'dynamic-remotion',
    ]);
  });

  it('prefers native Remotion for procedural art whiteboard demos', () => {
    const payload = {
      visualStory: {
        scenes: [
          {
            sceneRole: 'art-whiteboard-demo',
            animationTemplate: {
              id: 'art.whiteboard-demo',
              params: { subject: '画一朵花', drawingKind: 'flower' },
            },
          },
        ],
      },
    };

    expect((service as any).payloadHasWhiteboard(payload)).toBe(true);
    expect((service as any).resolveEngineOrder('auto', payload)[0]).toBe('remotion');
  });

  it.each([
    {
      domain: 'math',
      topic: '5减3等于几',
      templateId: 'math.whiteboard-explain',
      kind: 'arithmetic',
    },
    {
      domain: 'science',
      topic: '磁铁为什么能吸住铁钉',
      templateId: 'science.whiteboard-process',
      kind: 'magnet',
    },
  ])('prefers native Remotion for $domain teaching whiteboards', (fixture) => {
    const payload = {
      topic: fixture.topic,
      domain: fixture.domain,
      visualStory: {
        scenes: [
          {
            sceneRole: `${fixture.domain}-whiteboard`,
            animationTemplate: {
              id: fixture.templateId,
              params: { kind: fixture.kind },
            },
          },
        ],
      },
    };

    expect((service as any).payloadHasWhiteboard(payload)).toBe(true);
    expect((service as any).resolveEngineOrder('auto', payload)[0]).toBe('remotion');
    expect((service as any).resolveEngineOrder('remotion', payload)[0]).toBe('remotion');
  });

  /**
   * 方案 A：白板注入换掉一幕的旁白时，绑定在旧旁白上的画面声明一起清掉。
   * 任务 902 第 2 幕：旁白换成数轴讲解，却留着"手掌 parts:5"和旧 figure，
   * 白板模板兑现不了 parts 而让位，画面画成了手掌。
   */
  it('白板替换旁白时清掉旧旁白的道具/演出/画板；其它幕的声明不动', () => {
    const topic = '5减3等于几';
    const agentScene = (index: number) => ({
      sequence: index + 1,
      title: `第${index + 1}幕`,
      narration: index === 1 ? '小手有五根手指，我们来数一数。' : `我们一起学习第${index + 1}步。`,
      onScreenText: topic,
      visualDescription: '卡通课堂',
      durationSec: 10,
      setting: { timeOfDay: 'day' },
      props: [{ name: '手掌', parts: 5, quote: '五根手指' }],
      figure: { shapes: [{ kind: 'circle', cx: 800, cy: 300, r: 100 }] },
      performance: { actors: [{ id: 'bear', label: '小熊', role: 'helper' }], actions: [{ verb: 'point' }] },
      beats: [{ sentenceIndex: 0 }],
      generationNotes: { subjectGaps: ['小手'] },
    });
    const enriched = (service as any).enrichPayloadWithStoryboard(
      { topic, domain: 'math', visualStory: { scenes: [] }, videoLesson: { shots: [] } },
      { title: topic, topic, totalDurationSec: 30, scenes: [0, 1, 2].map(agentScene) },
      undefined,
      'agent',
    );
    const replaced = enriched.__storyboard.scenes[1];
    expect(replaced.animationTemplate?.id).toBe('math.whiteboard-explain');
    expect(replaced.narration).not.toBe('小手有五根手指，我们来数一数。');
    for (const field of ['props', 'figure', 'performance', 'beats', 'generationNotes']) {
      expect(replaced[field]).toBeUndefined();
      expect(enriched.visualStory.scenes[1][field]).toBeUndefined();
    }
    // 与旁白内容无关的字段保留
    expect(replaced.setting).toEqual({ timeOfDay: 'day' });
    // 没被替换的幕原样保留声明
    expect(enriched.__storyboard.scenes[0].props).toEqual([{ name: '手掌', parts: 5, quote: '五根手指' }]);
    expect(enriched.__storyboard.scenes[2].performance).toBeDefined();
  });

  it.each([
    {
      domain: 'math',
      topic: '5减3等于几',
      templateId: 'math.whiteboard-explain',
      kind: 'arithmetic',
    },
    {
      domain: 'science',
      topic: '磁铁为什么能吸住铁钉',
      templateId: 'science.whiteboard-process',
      kind: 'magnet',
    },
  ])('restores and persists the $domain whiteboard after a storyboard rewrite', (fixture) => {
    const enriched = (service as any).enrichPayloadWithStoryboard(
      {
        topic: fixture.topic,
        domain: fixture.domain,
        visualStory: { scenes: [] },
        videoLesson: { shots: [] },
      },
      {
        title: fixture.topic,
        topic: fixture.topic,
        totalDurationSec: 30,
        scenes: Array.from({ length: 3 }, (_, index) => ({
          sequence: index + 1,
          title: `${fixture.topic}第${index + 1}步`,
          narration: `我们一起学习${fixture.topic}。`,
          onScreenText: fixture.topic,
          visualDescription: '卡通课堂白板讲解',
          durationSec: 10,
        })),
      },
    );

    expect(enriched.visualStory.scenes).toHaveLength(3);
    expect(enriched.videoLesson.shots).toHaveLength(3);
    const scene = enriched.visualStory.scenes[1];
    const persisted = enriched.__storyboard.scenes[1];
    expect(scene.animationTemplate).toMatchObject({
      id: fixture.templateId,
      params: { kind: fixture.kind },
    });
    expect(enriched.videoLesson.shots[1].animationTemplate).toEqual(scene.animationTemplate);
    expect(persisted.animationTemplate).toEqual(scene.animationTemplate);
    expect(persisted.animationParams).toEqual(scene.animationTemplate.params);
    expect(persisted.narration).toBe(scene.narration);
    expect(persisted.durationSec).toBe(18);
    expect(enriched.__storyboard.totalDurationSec).toBe(38);
  });

  it.each([
    {
      domain: 'math',
      topic: '5减3等于几',
      templateId: 'math.whiteboard-explain',
      supportingTemplate: 'math.number-line',
    },
    {
      domain: 'science',
      topic: '磁铁为什么能吸住铁钉',
      templateId: 'science.whiteboard-process',
      supportingTemplate: 'science.concept-card',
    },
  ])('demotes duplicate $domain agent whiteboards in the persisted storyboard', (fixture) => {
    const structure = {
      performance: { actors: [{ id: 'rabbit', label: '小兔子' }] },
      props: [{ name: '苹果', place: 'hand' }],
      figure: { character: 'rabbit' },
      beats: [{ sentenceIndex: 0, span: 1, reveal: ['rabbit'] }],
    };
    const enriched = (service as any).enrichPayloadWithStoryboard(
      { topic: fixture.topic, domain: fixture.domain },
      {
        title: fixture.topic,
        topic: fixture.topic,
        scenes: Array.from({ length: 4 }, (_, index) => ({
          sequence: index + 1,
          title: `${fixture.topic}第${index + 1}步`,
          narration: `我们一起学习${fixture.topic}。`,
          durationSec: 10,
          ...(index === 1 || index === 2
            ? { animationTemplate: { id: fixture.templateId, params: {} } }
            : {}),
          ...(index === 2 ? structure : {}),
          ...(index === 2 ? { visual: { templateId: fixture.templateId } } : {}),
        })),
      },
    );
    const isTeachingWhiteboard = (scene: any) =>
      scene?.animationTemplate?.id === fixture.templateId ||
      scene?.animationTemplate === fixture.templateId ||
      scene?.visual?.templateId === fixture.templateId;

    expect(enriched.visualStory.scenes.filter(isTeachingWhiteboard)).toHaveLength(1);
    expect(enriched.videoLesson.shots.filter(isTeachingWhiteboard)).toHaveLength(1);
    expect(enriched.__storyboard.scenes.filter(isTeachingWhiteboard)).toHaveLength(1);
    expect(enriched.__storyboard.scenes[1].animationTemplate.id).toBe(fixture.templateId);
    expect(enriched.__storyboard.scenes[2].animationTemplate?.id).toBe(fixture.supportingTemplate);
    expect(enriched.__storyboard.scenes[2].animationParams).toMatchObject(
      fixture.domain === 'math'
        ? {
            startNum: 5,
            endNum: 2,
            highlightNum: 2,
            hopSequence: [5, 4, 3, 2],
            character: 'frog',
          }
        : { kind: 'magnet', mode: 'materials' },
    );
    expect(enriched.__storyboard.scenes[2].visual?.templateId).toBe(fixture.supportingTemplate);
    expect(enriched.__storyboard.scenes[2].sceneRole).toBeUndefined();
    // 被降级的重复白板换成了回顾卡旁白（"再检查一次…"/科学概念旁白），旧旁白上的
    // 小兔、苹果、画板、句级编排都描述孩子听不到的内容，按方案 A 一并清掉
    expect(enriched.__storyboard.scenes[2].narration).not.toBe(`我们一起学习${fixture.topic}。`);
    for (const field of Object.keys(structure)) {
      expect(enriched.visualStory.scenes[2][field]).toBeUndefined();
      expect(enriched.__storyboard.scenes[2][field]).toBeUndefined();
    }
  });

  it('normalizes duplicate whiteboards before persistence and rendering', async () => {
    const topic = '5减3等于几';
    const storyboard = {
      title: topic,
      topic,
      scenes: Array.from({ length: 3 }, (_, index) => ({
        sequence: index + 1,
        title: `${topic}第${index + 1}步`,
        narration: `我们一起学习${topic}。`,
        durationSec: 10,
        ...(index > 0 ? { animationTemplate: { id: 'math.whiteboard-explain', params: {} } } : {}),
      })),
    };
    contentRepo.findOne.mockResolvedValue({
      id: 77,
      title: topic,
      topic,
      domain: 'math',
      content: {},
    });
    dshBridge.renderWithDsh.mockResolvedValue(Buffer.from('normalized-video'));

    await (service as any).generateVideoBufferWithEngines(
      { id: 44, contentId: 77, renderEngine: 'dsh' },
      {
        topic,
        domain: 'math',
        __contentSource: 'quick_generate',
        __contentType: 'video_lesson',
        __storyboard: storyboard,
        visualStory: { scenes: storyboard.scenes },
        videoLesson: { shots: storyboard.scenes },
      },
    );

    const persisted = contentRepo.update.mock.calls.at(-1)?.[1]?.content;
    expect(
      persisted.generatedStoryboard.scenes.filter(
        (scene: any) => scene.animationTemplate?.id === 'math.whiteboard-explain',
      ),
    ).toHaveLength(1);
    expect(persisted.generatedStoryboard.scenes[2].animationTemplate.id).toBe('math.number-line');
    const renderedPayload = dshBridge.renderWithDsh.mock.calls.at(-1)?.[1];
    expect(
      renderedPayload.visualStory.scenes.filter(
        (scene: any) => scene.animationTemplate?.id === 'math.whiteboard-explain',
      ),
    ).toHaveLength(1);
  });

  it.each([
    {
      domain: 'math',
      topic: '3加2等于几',
      templateId: 'math.whiteboard-explain',
    },
    {
      domain: 'science',
      topic: '磁铁为什么能吸住铁钉',
      templateId: 'science.whiteboard-process',
    },
  ])('restores the $domain whiteboard when retrying a failed task', async (fixture) => {
    const scenes = Array.from({ length: 3 }, (_, index) => ({
      scene: `${fixture.topic}第${index + 1}步`,
      narration: `我们一起学习${fixture.topic}。`,
      onScreenText: fixture.topic,
      durationSec: 10,
    }));
    const payload = {
      topic: fixture.topic,
      domain: fixture.domain,
      visualStory: { scenes },
      videoLesson: { shots: scenes.map((scene) => ({ ...scene, shot: scene.scene })) },
      watchScene: { scenes: scenes.map((scene) => ({ ...scene })) },
    };
    const task = {
      id: 44,
      contentId: 77,
      childId: 2,
      status: 'failed',
      cacheKey: 'stale-cache',
      requestPayload: { topic: '旧分镜' },
    };
    const content = { id: 77, topic: fixture.topic, domain: fixture.domain } as any;
    taskRepo.findOne.mockResolvedValueOnce(task);
    contentRepo.findOne.mockResolvedValueOnce(content);
    jest.spyOn(service as any, 'buildPackPayloadFromContent').mockReturnValue(payload);
    jest
      .spyOn(service as any, 'syncVideoPayloadFromWatchScene')
      .mockImplementation((value) => value);
    const cacheKey = jest
      .spyOn(service as any, 'computeCacheKey')
      .mockResolvedValue('fresh-whiteboard-cache');

    const retried = await service.retryTask(44, 2);

    expect(retried.requestPayload.visualStory.scenes[1].animationTemplate.id).toBe(
      fixture.templateId,
    );
    expect(retried.requestPayload.videoLesson.shots[1].animationTemplate.id).toBe(
      fixture.templateId,
    );
    expect(retried.requestPayload.watchScene.scenes[1].visual.templateId).toBe(fixture.templateId);
    expect(cacheKey).toHaveBeenCalledWith(content, retried.requestPayload, 'auto');
    expect(taskRepo.save).toHaveBeenCalledWith(task);
  });

  /**
   * QA 证据的分层归因：blocker 落在哪一层由证据信号决定（分镜诊断、仲裁让位、
   * 契约问题、素材占位），不解析 QA 文本；没有信号的 blocker 标 unexplained。
   */
  it('qaEvidence 带出分镜来源、生成期诊断与 blocker 候选层', () => {
    const manifest = {
      props: {
        scenes: [
          {
            title: '分享玩具',
            generationNotes: { subjectGaps: ['积木'], droppedActions: ['walk'] },
            contract: { problems: [], hints: [], arbitration: { template: 'x', decision: 'keep' } },
          },
          {
            title: '数一数',
            contract: {
              problems: [{ code: 'unbound-number' }],
              hints: [],
              arbitration: { template: 'math.whiteboard-explain', decision: 'yield', reason: 'semantics-unconsumed: x' },
            },
            props: [{ label: '荷叶', art: { source: 'placeholder' } }],
          },
          { title: '总结' },
          {
            title: '滑滑梯',
            props: [{ label: '滑梯', art: { source: 'builtin' } }],
            interaction: { verb: 'slide' },
            contract: {
              problems: [],
              hints: [],
              arbitration: {
                template: 'action.steps',
                decision: 'yield',
                reason: 'scene already has an action performance; an action card would replace it',
                origin: 'storyboard',
              },
            },
          },
          {
            title: '一起看书',
            contract: {
              problems: [],
              hints: [],
              arbitration: { template: 'action.recap', decision: 'filled', origin: 'payload-index' },
            },
          },
        ],
      },
    };
    const verdict = {
      perScene: [
        { sceneId: 'scene-1', issues: [{ severity: 'blocker', issue: '积木缺失' }] },
        { sceneId: 'scene-2', issues: [{ severity: 'major', issue: 'm' }, { severity: 'blocker', issue: '数轴被替换' }] },
        { sceneId: 'scene-3', issues: [{ severity: 'blocker', issue: '小猴画成小熊' }] },
        { sceneId: 'scene-4', issues: [{ severity: 'blocker', issue: '小熊没有滑下来' }] },
        { sceneId: 'scene-5', issues: [{ severity: 'blocker', issue: '画面是总结清单' }] },
      ],
    };
    const evidence = (service as any).collectContractEvidence(manifest, verdict, {
      __storyboardSource: 'agent',
    });
    expect(evidence.storyboardSource).toBe('agent');
    expect(evidence.generation).toEqual([
      { scene: 'scene-1:分享玩具', subjectGaps: ['积木'], droppedActions: ['walk'] },
    ]);
    expect(evidence.blockerLayers).toEqual([
      { scene: 'scene-1', issue: '积木缺失', candidateLayers: ['storyboard'] },
      { scene: 'scene-2', issue: '数轴被替换', candidateLayers: ['contract', 'template', 'asset'] },
      { scene: 'scene-3', issue: '小猴画成小熊', candidateLayers: ['unexplained'] },
      // 演出接管不算模板问题；声明齐全却没画出来 → render
      { scene: 'scene-4', issue: '小熊没有滑下来', candidateLayers: ['render'] },
      // 模板是按序号从课程包借来的
      { scene: 'scene-5', issue: '画面是总结清单', candidateLayers: ['template-misaligned'] },
    ]);
  });

  it('分镜来源随 payload 走：显式来源优先，QA 修复轮沿用已有来源，旧任务标 unknown', () => {
    const storyboard = { title: 't', topic: 't', scenes: [{ sequence: 1, title: 'a', narration: 'n' }] };
    const fromAgent = (service as any).enrichPayloadWithStoryboard({ topic: 't' }, storyboard, undefined, 'agent');
    expect(fromAgent.__storyboardSource).toBe('agent');
    const repaired = (service as any).enrichPayloadWithStoryboard(fromAgent, storyboard, { passed: false, score: 50 });
    expect(repaired.__storyboardSource).toBe('agent');
    const legacy = (service as any).enrichPayloadWithStoryboard({ topic: 't' }, storyboard);
    expect(legacy.__storyboardSource).toBeUndefined();
    expect((service as any).collectContractEvidence({ props: { scenes: [] } }, undefined, legacy).storyboardSource).toBe(
      'unknown',
    );
  });

  it('restores the art explanation and whiteboard pair after an agent storyboard rewrite', () => {
    const enriched = (service as any).enrichPayloadWithStoryboard(
      {
        topic: '画一朵花',
        domain: 'art',
        visualStory: { scenes: [] },
        videoLesson: { shots: [] },
      },
      {
        title: '画一朵花',
        topic: '画一朵花',
        totalDurationSec: 10,
        scenes: [
          {
            sequence: 1,
            title: '观察花朵',
            narration: '先观察花朵的形状。',
            durationSec: 10,
          },
        ],
      },
    );

    expect(enriched.visualStory.scenes).toHaveLength(2);
    expect(enriched.visualStory.scenes[0].sceneRole).toBe('art-explanation');
    expect(enriched.visualStory.scenes[1].animationTemplate.id).toBe('art.whiteboard-demo');
    expect(enriched.videoLesson.shots).toHaveLength(2);
  });

  it('includes whiteboard region changes and renderer version in the cache key', async () => {
    const content = { id: 12, updatedAt: new Date('2026-11-24T00:00:00Z') } as any;
    const payload = {
      watchScene: {
        scenes: [
          {
            visual: {
              templateId: 'language.whiteboard-story',
              templateParams: {
                sourceImage: 'whiteboard/shapes.png',
                regions: [{ id: 'circle', region: { x: 10, y: 10, width: 100, height: 100 } }],
              },
            },
          },
        ],
      },
    };
    const changed = JSON.parse(JSON.stringify(payload));
    changed.watchScene.scenes[0].visual.templateParams.regions[0].region.x = 20;

    const first = await (service as any).computeCacheKey(content, payload);
    expect(await (service as any).computeCacheKey(content, changed)).not.toBe(first);
    expect(await (service as any).computeCacheKey(content, payload)).toBe(first);
  });

  it.each(['math.whiteboard-explain', 'science.whiteboard-process'])(
    'changes the cache key when %s params change and keeps it deterministic',
    async (templateId) => {
      const content = { id: 14, updatedAt: new Date('2026-11-27T00:00:00Z') } as any;
      const payload = {
        watchScene: {
          scenes: [
            {
              visual: {
                templateId,
                templateParams: {
                  kind: templateId.startsWith('math.') ? 'arithmetic' : 'magnet',
                  left: 5,
                  right: 3,
                  operation: 'subtraction',
                },
              },
            },
          ],
        },
      };
      const changed = JSON.parse(JSON.stringify(payload));
      changed.watchScene.scenes[0].visual.templateParams.right = 2;

      const first = await (service as any).computeCacheKey(content, payload);
      expect(await (service as any).computeCacheKey(content, changed)).not.toBe(first);
      expect(await (service as any).computeCacheKey(content, payload)).toBe(first);
    },
  );

  it('includes whiteboard source image bytes in the cache key', async () => {
    const content = { id: 13, updatedAt: new Date('2026-11-24T00:00:00Z') } as any;
    const payload = {
      watchScene: {
        scenes: [
          {
            visual: {
              templateId: 'language.whiteboard-story',
              templateParams: { sourceImage: 'assets/lesson/whiteboard/shapes.png' },
            },
          },
        ],
      },
    };
    const readFile = jest
      .spyOn(fs, 'readFile')
      .mockResolvedValueOnce(Buffer.from('first image'))
      .mockResolvedValueOnce(Buffer.from('second image'));

    const first = await (service as any).computeCacheKey(content, payload);
    const second = await (service as any).computeCacheKey(content, payload);
    expect(second).not.toBe(first);
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('ignores stale whiteboard markers outside the effective Watch scenes', () => {
    // slides 模式下验证白板路由本身；连续模式默认 remotion 第一（见引擎路由）
    const prevMode = process.env.VIDEO_RENDER_MODE;
    process.env.VIDEO_RENDER_MODE = 'slides';
    try {
    const payload = {
      watchScene: {
        scenes: [
          {
            narration: '普通故事镜头',
            visual: { templateId: 'language.story-scene' },
          },
        ],
      },
      visualStory: {
        __storyboard: { templateId: 'language.whiteboard-story' },
      },
    };

    expect((service as any).payloadHasWhiteboard(payload)).toBe(false);
    expect((service as any).resolveEngineOrder('auto', payload)[0]).not.toBe('remotion');
    } finally {
      if (prevMode === undefined) delete process.env.VIDEO_RENDER_MODE;
      else process.env.VIDEO_RENDER_MODE = prevMode;
    }
  });

  it('routes continuous mode to fixed Remotion first (dynamic template has no ContinuousScene)', () => {
    const prevMode = process.env.VIDEO_RENDER_MODE;
    delete process.env.VIDEO_RENDER_MODE;
    try {
      expect((service as any).resolveEngineOrder('auto', {})[0]).toBe('remotion');
      expect((service as any).resolveEngineOrder('dynamic-remotion', {})[0]).toBe('dynamic-remotion');
    } finally {
      if (prevMode === undefined) delete process.env.VIDEO_RENDER_MODE;
      else process.env.VIDEO_RENDER_MODE = prevMode;
    }
  });

  it('syncs current watch scene text into legacy video payload fields', () => {
    const payload = {
      watchScene: {
        scenes: [{ title: '分享讲解', narration: '新旁白', onScreenText: '新字幕' }],
      },
      visualStory: { scenes: [{ narration: '旧旁白', onScreenText: '旧字幕' }] },
      videoLesson: { shots: [{ narration: '旧旁白', caption: '旧字幕' }] },
    };

    const synced = (service as any).syncVideoPayloadFromWatchScene(payload);

    expect(synced.visualStory.scenes[0].narration).toBe('新旁白');
    expect(synced.visualStory.scenes[0].onScreenText).toBe('新字幕');
    expect(synced.videoLesson.shots[0].narration).toBe('新旁白');
    expect(synced.videoLesson.shots[0].caption).toBe('新字幕');
  });

  function createDynamicManifest(compositionId = 'GeneratedLesson_tiger') {
    return {
      compositionId,
      files: [
        { path: 'index.ts', content: 'dynamic visual tiger stripe forest' },
        { path: 'Root.tsx', content: 'dynamic visual tiger stripe forest' },
        {
          path: 'GeneratedLesson.tsx',
          content: 'dynamic visual tiger stripe forest river',
        },
      ],
      props: {
        title: '认识动物老虎视频',
        durationFrames: 360,
        scenes: [
          {
            title: '老虎登场',
            narration: '老虎是大型猫科动物，身上有黑色条纹。',
            generatedVisual: 'tiger-showFeatures-forest-stripe',
            durationFrames: 180,
          },
        ],
      },
      assets: [],
      durationFrames: 360,
      sceneAssetSummary: [
        {
          title: '老虎登场',
          generatedVisual: 'tiger-showFeatures-forest-stripe',
        },
      ],
    };
  }

  function createVideoAgent(overrides: Record<string, any> = {}) {
    return {
      generateViaAgent: jest.fn().mockResolvedValue({
        storyboard: {
          title: '认识动物老虎视频',
          topic: '认识动物老虎',
          domain: 'science',
          totalDurationSec: 24,
          scenes: [
            {
              sequence: 1,
              title: '老虎登场',
              concept: '条纹',
              narration: '老虎是大型猫科动物，身上有黑色条纹。',
              onScreenText: '老虎条纹',
              visualDescription: '森林里的卡通老虎展示黑色条纹',
              durationSec: 12,
            },
          ],
        },
        qualityScore: 92,
        qualityPassed: true,
        issues: [],
        toolCalls: [],
        agentFiles: new Map([['GeneratedLesson.tsx', 'broken generated lesson component']]),
      }),
      generateRemotionComposition: jest.fn().mockResolvedValue(createDynamicManifest()),
      preflightStoryboard: jest.fn().mockReturnValue([]),
      repairGeneratedRemotionComposition: jest
        .fn()
        .mockResolvedValue(createDynamicManifest('GeneratedLesson_tiger_repair')),
      generateFallbackStoryboard: jest.fn().mockResolvedValue(null),
      ...overrides,
    };
  }

  function createAgentBackedService(videoAgent: Record<string, any>) {
    return new LessonVideoQueueService(
      taskRepo as any,
      contentRepo as any,
      aiService as any,
      remotionRender as any,
      hyperframesRender as any,
      dshBridge as any,
      videoAgent as any,
    );
  }

  it('blocks a risky agent storyboard without silently using another fallback', async () => {
    const videoAgent = createVideoAgent({
      generateViaAgent: jest.fn().mockResolvedValue({
        storyboard: {
          title: '蜗牛壳',
          topic: '蜗牛壳上的花纹',
          scenes: [{ title: '壳上的圈', narration: '蜗牛长一岁多一圈。' }],
        },
        qualityScore: 99,
        qualityPassed: true,
        toolCalls: [],
        agentFiles: new Map(),
      }),
      generateFallbackStoryboard: jest.fn(),
    });
    const agentService = createAgentBackedService(videoAgent);

    await expect(
      (agentService as any).generateVideoBuffer(
        { id: 61, contentId: 68, cacheKey: 'risky-agent', renderEngine: 'dynamic-remotion' },
        { topic: '蜗牛壳上的花纹', domain: 'science', ageGroup: '5-6' },
      ),
    ).rejects.toBeInstanceOf(ScienceFactGateError);
    expect(videoAgent.generateFallbackStoryboard).not.toHaveBeenCalled();
    expect(remotionRender.renderGeneratedComposition).not.toHaveBeenCalled();
    expect(remotionRender.renderComposition).not.toHaveBeenCalled();
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
  });

  it('blocks a risky fallback storyboard instead of degrading to legacy rendering', async () => {
    const videoAgent = createVideoAgent({
      generateViaAgent: jest.fn().mockRejectedValue(new Error('agent unavailable')),
      generateFallbackStoryboard: jest.fn().mockResolvedValue({
        title: '蜗牛壳',
        topic: '蜗牛壳上的花纹',
        scenes: [{ title: '保护作用', narration: '有壳就不怕被小鸟啄。' }],
      }),
    });
    const agentService = createAgentBackedService(videoAgent);

    await expect(
      (agentService as any).generateVideoBuffer(
        { id: 62, contentId: 68, cacheKey: 'risky-fallback', renderEngine: 'auto' },
        { topic: '蜗牛壳上的花纹', domain: 'science', ageGroup: '5-6' },
      ),
    ).rejects.toBeInstanceOf(ScienceFactGateError);
    expect(remotionRender.renderGeneratedComposition).not.toHaveBeenCalled();
    expect(remotionRender.renderComposition).not.toHaveBeenCalled();
    expect(aiService.renderTeachingVideoFromPack).not.toHaveBeenCalled();
  });

  it('builds remotion payload from structured lesson watch content', () => {
    const watchScene = {
      version: 1,
      stepType: 'watch',
      mode: 'playback',
      scenes: [{ id: 'watch-1', title: '春天', narration: '看看春天。' }],
    };
    const visualStory = {
      scenes: [{ scene: '春天', narration: '春天来了。', onScreenText: '春天' }],
    };
    const videoLesson = {
      title: '四季视频',
      shots: [{ shot: '春天', narration: '春天来了。', caption: '春天' }],
    };

    const payload = (service as any).buildPackPayloadFromContent({
      id: 12,
      title: '四季变化课程',
      subtitle: '课程总结',
      topic: '四季变化',
      ageRange: '5-6',
      domain: 'science',
      content: {
        type: 'structured_lesson',
        topic: '四季变化',
        ageGroup: '5-6',
        domain: 'science',
        summary: '先认识四季，再观察变化',
        steps: [
          {
            id: 'watch',
            module: {
              type: 'video',
              scene: watchScene,
              visualStory,
              videoLesson,
            },
          },
        ],
      },
    });

    expect(payload).toMatchObject({
      title: '四季变化课程',
      topic: '四季变化',
      domain: 'science',
      summary: '先认识四季，再观察变化',
      ageGroup: '5-6',
      watchScene,
      visualStory,
      videoLesson,
    });
  });

  it('passes lesson-derived payload into remotion composition resolution', async () => {
    const payload = {
      topic: '认识动物',
      ageGroup: '3-4',
      title: '动物观察课',
      summary: '观察小动物',
      watchScene: {
        scenes: [{ id: 'watch-1', title: '小猫', narration: '这是小猫。' }],
      },
      visualStory: {},
      videoLesson: {},
    };

    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: { title: '认识动物', slides: [] },
    });
    remotionRender.renderComposition.mockImplementation(
      async (_id, _props, _outputPath, onProgress) => {
        if (onProgress) {
          await onProgress(42);
        }
      },
    );

    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const buffer = await (service as any).generateByRemotion(
      { id: 7, cacheKey: 'cache-key' },
      payload,
    );

    expect(remotionRender.resolveComposition).toHaveBeenCalledWith(payload, '3-4');
    expect(remotionRender.renderComposition).toHaveBeenCalled();
    expect(taskRepo.update).toHaveBeenCalledWith(7, { progress: 42 });
    expect(buffer).toEqual(Buffer.from('video'));
  });

  it('keeps watchScene in generic provider payload fallback', () => {
    const payload = {
      title: '动物观察课',
      topic: '认识动物',
      summary: '观察小动物',
      watchScene: {
        scenes: [{ id: 'watch-1', title: '小猫', narration: '这是小猫。' }],
      },
      visualStory: {},
      videoLesson: {},
      modules: {},
    };

    const originalMode = process.env.VIDEO_PROVIDER_CREATE_BODY_MODE;
    delete process.env.VIDEO_PROVIDER_CREATE_BODY_MODE;

    const body = (service as any).buildProviderCreateBody(
      { contentId: 11, childId: 22, cacheKey: 'cache-key' },
      payload,
    );

    if (originalMode === undefined) {
      delete process.env.VIDEO_PROVIDER_CREATE_BODY_MODE;
    } else {
      process.env.VIDEO_PROVIDER_CREATE_BODY_MODE = originalMode;
    }

    expect(body).toMatchObject({
      title: '动物观察课',
      topic: '认识动物',
      summary: '观察小动物',
      watchScene: payload.watchScene,
    });
  });

  it('routes auto engine to fixed remotion when no dynamic storyboard is available', async () => {
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: { title: '认识动物', slides: [] },
    });
    remotionRender.renderComposition.mockResolvedValue(undefined);

    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (service as any).generateVideoBuffer(
      { id: 9, cacheKey: 'cache-key', renderEngine: 'auto' },
      { topic: '认识动物', ageGroup: '3-4', videoLesson: { shots: [] } },
    );

    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(remotionRender.resolveComposition).toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('video'));
  });

  it('uses video generation agent before rendering and renders agent storyboard', async () => {
    const videoAgent = {
      preflightStoryboard: jest.fn().mockReturnValue([]),
      generateViaAgent: jest.fn().mockResolvedValue({
        storyboard: {
          title: '认识动物老虎视频',
          topic: '认识动物老虎',
          domain: 'science',
          totalDurationSec: 24,
          scenes: [
            {
              sequence: 1,
              title: '老虎登场',
              concept: '老虎',
              narration: '老虎是大型猫科动物，身上有黑色条纹。',
              onScreenText: '老虎条纹',
              visualDescription: '森林里的卡通老虎展示黑色条纹',
              durationSec: 12,
              transitionToNext: 'fade',
              emphasis: 'intro',
            },
            {
              sequence: 2,
              title: '老虎捕食',
              concept: '捕食',
              narration: '老虎爱吃肉，会安静观察再行动。',
              onScreenText: '爱吃肉',
              visualDescription: '老虎在草丛边观察',
              durationSec: 12,
              transitionToNext: 'fade',
              emphasis: 'core-concept',
            },
          ],
          visualTheme: {
            primaryPalette: 'forest',
            accentColor: '#35A86B',
            mood: 'playful',
          },
          narrativeArc: '认识老虎特点',
        },
        qualityScore: 92,
        qualityPassed: true,
        issues: [],
        toolCalls: [],
        agentFiles: new Map([['GeneratedLesson.tsx', 'dynamic visual tiger stripe forest river']]),
      }),
      generateRemotionComposition: jest.fn().mockResolvedValue({
        compositionId: 'GeneratedLesson_tiger',
        files: [
          { path: 'index.ts', content: 'dynamic visual tiger stripe forest' },
          { path: 'Root.tsx', content: 'dynamic visual tiger stripe forest' },
          {
            path: 'GeneratedLesson.tsx',
            content: 'dynamic visual tiger stripe forest river',
          },
        ],
        props: {
          title: '认识动物老虎视频',
          durationFrames: 360,
          scenes: [
            {
              title: '老虎登场',
              narration: '老虎是大型猫科动物，身上有黑色条纹。',
              generatedVisual: 'tiger-showFeatures-forest-stripe',
              durationFrames: 180,
            },
          ],
        },
        assets: [],
        durationFrames: 360,
        sceneAssetSummary: [
          {
            title: '老虎登场',
            generatedVisual: 'tiger-showFeatures-forest-stripe',
          },
        ],
      }),
    };
    const agentService = new LessonVideoQueueService(
      taskRepo as any,
      contentRepo as any,
      aiService as any,
      remotionRender as any,
      hyperframesRender as any,
      dshBridge as any,
      videoAgent as any,
    );
    remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (agentService as any).generateVideoBuffer(
      {
        id: 15,
        contentId: 62,
        childId: 3,
        cacheKey: 'cache-key',
        renderEngine: 'auto',
      },
      {
        topic: '认识动物老虎',
        ageGroup: '5-6',
        domain: 'science',
        videoLesson: {
          shots: [{ shot: '春天讲解', narration: '春天花开了。', caption: '春天' }],
        },
      },
    );

    expect(videoAgent.generateViaAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: '认识动物老虎',
        domain: 'science',
        ageGroup: '5-6',
        contentId: 62,
      }),
    );
    expect(videoAgent.generateRemotionComposition).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '认识动物老虎视频',
      }),
      expect.anything(),
      expect.any(Map),
    );
    expect(remotionRender.renderGeneratedComposition).toHaveBeenCalledWith(
      expect.objectContaining({ id: 15 }),
      expect.objectContaining({
        compositionId: 'GeneratedLesson_tiger',
      }),
      expect.stringContaining('dynamic-remotion.mp4'),
      expect.any(Function),
      undefined,
    );
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('video'));
  });

  it('renders via DSH without touching other engines when renderEngine is dsh', async () => {
    dshBridge.renderWithDsh.mockResolvedValue(Buffer.from('dsh-video'));
    const result = await (service as any).generateVideoBufferWithEngines(
      { id: 20, cacheKey: 'dsh-cache', renderEngine: 'dsh' },
      {
        topic: '水循环',
        ageGroup: '5-6',
        domain: 'science',
        videoLesson: { shots: [{ narration: '水变成水蒸气。' }] },
      },
    );
    expect(dshBridge.renderWithDsh).toHaveBeenCalledTimes(1);
    expect(dshBridge.renderWithDsh).toHaveBeenCalledWith(
      expect.objectContaining({ id: 20, renderEngine: 'dsh' }),
      expect.objectContaining({ topic: '水循环' }),
    );
    expect(result.buffer).toEqual(Buffer.from('dsh-video'));
    expect(remotionRender.renderGeneratedComposition).not.toHaveBeenCalled();
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
  });

  it.each(['render_failed', 'authoring_failed'] as const)(
    'does not fall back after a terminal %s author failure',
    async (code) => {
    const videoAgent = createVideoAgent();
    const terminalError = new VideoStageError(
      code,
      code === 'render_failed'
        ? 'agent-remotion authored code failed: GeneratedLesson.tsx TS2322'
        : 'agent-remotion authoring failed before a candidate was saved: Connection error.',
      code === 'authoring_failed',
    );
    const agentRemotion = {
      isAvailable: true,
      renderToVideo: jest.fn().mockRejectedValue(terminalError),
    };
    const agentService = new LessonVideoQueueService(
      taskRepo as any,
      contentRepo as any,
      aiService as any,
      remotionRender as any,
      hyperframesRender as any,
      dshBridge as any,
      videoAgent as any,
      undefined,
      undefined,
      agentRemotion as any,
    );
    const dynamicFallback = jest.spyOn(agentService as any, 'generateByDynamicRemotion');
    const remotionFallback = jest.spyOn(agentService as any, 'generateByRemotion');
    const hyperframesFallback = jest.spyOn(agentService as any, 'generateByHyperframes');
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);

    await expect(
      (agentService as any).generateVideoBufferWithEngines(
        {
          id: 63,
          contentId: 68,
          cacheKey: 'authored-failure',
          renderEngine: 'agent-remotion',
          startedAt: new Date(),
        },
        {
          topic: '彩虹',
          __storyboard: {
            topic: '彩虹',
            scenes: [{ title: '彩虹', narration: '雨过天晴会出现彩虹。' }],
          },
        },
      ),
    ).rejects.toBe(terminalError);
    expect(agentRemotion.renderToVideo).toHaveBeenCalledTimes(1);
    expect(dynamicFallback).not.toHaveBeenCalled();
    expect(remotionFallback).not.toHaveBeenCalled();
    expect(hyperframesFallback).not.toHaveBeenCalled();
    expect(aiService.renderTeachingVideoFromPack).not.toHaveBeenCalled();
  });

  it('retries once with a rebuilt manifest when dynamic Remotion render fails', async () => {
    const videoAgent = createVideoAgent();
    const agentService = createAgentBackedService(videoAgent);
    remotionRender.renderGeneratedComposition
      .mockRejectedValueOnce(new Error('Failed to compile GeneratedLesson.tsx: Unexpected token'))
      .mockResolvedValueOnce({ timeline: undefined, cueSheet: undefined });
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('repaired-video'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (agentService as any).generateVideoBuffer(
      {
        id: 16,
        contentId: 62,
        childId: 3,
        cacheKey: 'cache-key',
        renderEngine: 'auto',
      },
      { topic: '认识动物老虎', ageGroup: '5-6', domain: 'science' },
    );

    // 画面代码由内置模板产出，重试不是"让 AI 重写 TSX"，而是用同一模板重建清单，
    // 只用来吸收 bundle / 缓存类的偶发失败
    expect(videoAgent.generateRemotionComposition).toHaveBeenCalledTimes(2);
    expect(remotionRender.renderGeneratedComposition).toHaveBeenCalledTimes(2);
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('repaired-video'));
  });

  it('uses fixed Remotion as the single fallback after a dynamic environment failure', async () => {
    const videoAgent = createVideoAgent();
    const agentService = createAgentBackedService(videoAgent);
    remotionRender.renderGeneratedComposition.mockRejectedValueOnce(
      new Error('"browserExecutable" was specified as \'C:\\Program\' but the path does not exist'),
    );
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: { title: '认识动物', slides: [] },
    });
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('remotion-fallback'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (agentService as any).generateVideoBuffer(
      {
        id: 17,
        contentId: 62,
        childId: 3,
        cacheKey: 'cache-key',
        renderEngine: 'auto',
      },
      { topic: '认识动物老虎', ageGroup: '5-6', domain: 'science' },
    );

    expect(videoAgent.repairGeneratedRemotionComposition).not.toHaveBeenCalled();
    expect(remotionRender.resolveComposition).toHaveBeenCalled();
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('remotion-fallback'));
  });

  it('uses fixed Remotion once and stops after the dynamic rebuilt-manifest retry fails', async () => {
    // dynamic 路径覆盖在 slides 模式下验证；连续模式 remotion 第一
    const prevMode = process.env.VIDEO_RENDER_MODE;
    process.env.VIDEO_RENDER_MODE = 'slides';
    try {
    const videoAgent = createVideoAgent();
    const agentService = createAgentBackedService(videoAgent);
    remotionRender.renderGeneratedComposition
      .mockRejectedValueOnce(new Error('Failed to compile GeneratedLesson.tsx: Unexpected token'))
      .mockRejectedValueOnce(new Error('Failed to compile GeneratedLesson.tsx: rebuilt error'));
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: { title: '认识动物', slides: [] },
    });
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('remotion-fallback'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (agentService as any).generateVideoBuffer(
      {
        id: 18,
        contentId: 62,
        childId: 3,
        cacheKey: 'cache-key',
        renderEngine: 'auto',
      },
      { topic: '认识动物老虎', ageGroup: '5-6', domain: 'science' },
    );

    // 首次渲染 + 重建清单后再渲染；两次都失败后只允许一个固定 Remotion 兜底
    expect(remotionRender.renderGeneratedComposition).toHaveBeenCalledTimes(2);
    expect(videoAgent.generateRemotionComposition).toHaveBeenCalledTimes(2);
    expect(remotionRender.resolveComposition).toHaveBeenCalled();
    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(aiService.renderTeachingVideoFromPack).not.toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('remotion-fallback'));
    } finally {
      if (prevMode === undefined) delete process.env.VIDEO_RENDER_MODE;
      else process.env.VIDEO_RENDER_MODE = prevMode;
    }
  });

  it('uses remotion only when renderEngine is remotion', async () => {
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: { title: '认识动物', slides: [] },
    });
    remotionRender.renderComposition.mockResolvedValue(undefined);

    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video-remotion'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    const result = await (service as any).generateVideoBuffer(
      { id: 10, cacheKey: 'cache-key', renderEngine: 'remotion' },
      { topic: '认识动物', ageGroup: '5-6' },
    );

    expect(hyperframesRender.renderLessonVideo).not.toHaveBeenCalled();
    expect(remotionRender.resolveComposition).toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('video-remotion'));
  });

  it('blocks a failed native Remotion QA verdict before releasing the buffer', async () => {
    const previousGate = process.env.VIDEO_QA_GATE;
    delete process.env.VIDEO_QA_GATE;
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn().mockReturnValue([0, 1]),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({
        passed: false,
        score: 62,
        blockers: ['subtitle unreadable'],
        issues: ['subtitle unreadable'],
        scenes: [],
        framesReviewed: 2,
      }),
    };
    const qaService = new LessonVideoQueueService(
      taskRepo as any,
      contentRepo as any,
      aiService as any,
      remotionRender as any,
      hyperframesRender as any,
      dshBridge as any,
      undefined,
      visualQa as any,
    );
    remotionRender.resolveComposition.mockResolvedValue({
      compositionId: 'TopicVideo',
      inputProps: {
        slides: [{ title: '第一幕', narration: '这是旁白。', durationFrames: 240 }],
      },
    });
    remotionRender.renderComposition.mockResolvedValue(undefined);
    jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined);
    jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video-remotion'));
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

    try {
      await expect(
        (qaService as any).generateByRemotion(
          { id: 12, cacheKey: 'qa-cache' },
          {
            topic: '蜗牛',
            __storyboard: {
              scenes: [{ title: '第一幕', narration: '这是旁白。', durationSec: 8 }],
            },
          },
        ),
      ).rejects.toThrow('remotion QA failed: score=62');
      expect(visualQa.reviewVideo).toHaveBeenCalledTimes(1);
      expect(taskRepo.update).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ qaPassed: false, qaScore: 62 }),
      );
    } finally {
      if (previousGate === undefined) delete process.env.VIDEO_QA_GATE;
      else process.env.VIDEO_QA_GATE = previousGate;
    }
  });

  it('samples native TopicVideo scenes after the intro and overlapping transitions', async () => {
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn((start: number, duration: number) => [
        start + duration * 0.25,
        start + duration * 0.75,
      ]),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({
        passed: true,
        score: 90,
        blockers: [],
        issues: [],
        scenes: [],
        framesReviewed: 6,
      }),
    };
    (service as any).visualQa = visualQa;
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined as any);
    const timeline = buildSceneTimeline([
      { title: '第一幕', durationFrames: 240 },
      { title: '第二幕', durationFrames: 180 },
      { title: '第三幕', durationFrames: 240 },
    ]);

    await (service as any).reviewRenderedVideo(
      { id: 19, cacheKey: 'timing-cache' },
      { topic: '画一朵花' },
      { scenes: [{ title: '第一幕' }, { title: '第二幕' }, { title: '第三幕' }] },
      'video.mp4',
      0,
      timeline,
      { startSec: 78 / 30, transitionSec: 12 / 30 },
    );

    expect(
      visualQa.sceneSampleTimes.mock.calls.map((call) =>
        call.map((value) => Number(value.toFixed(6))),
      ),
    ).toEqual([
      [2.6, 8, 3],
      [10.2, 6, 3],
      [15.8, 8, 3],
    ]);
    expect(
      visualQa.extractFrames.mock.calls.map((call) =>
        call[1].map((value: number) => Number(value.toFixed(6))),
      ),
    ).toEqual([
      [4.6, 8.6],
      [11.7, 14.7],
      [17.8, 21.8],
    ]);
    expect(visualQa.reviewVideo).toHaveBeenCalledWith(
      expect.objectContaining({
        scenes: expect.arrayContaining([
          expect.objectContaining({ title: '第一幕', onScreenText: '第一幕' }),
        ]),
      }),
    );
  });

  it.each([
    ['actualEngine', { actualEngine: 'agent-remotion' }],
    ['renderEngine', { renderEngine: 'agent-remotion' }],
  ])('adds a late temporal sample when %s identifies agent-remotion final QA', async (_label, engine) => {
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn((start: number, duration: number, samples: number) =>
        Array.from({ length: samples }, (_value, index) => start + duration * (index + 0.5) / samples)),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({
        passed: true,
        score: 90,
        blockers: [],
        issues: [],
        scenes: [],
        framesReviewed: 3,
      }),
    };
    (service as any).visualQa = visualQa;
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined as any);

    await (service as any).reviewRenderedVideo(
      { id: 48, cacheKey: 'agent-cache', ...(engine as Record<string, string>) },
      { topic: '神奇的泡泡糖' },
      { scenes: [{ title: '安全提醒', narration: '不能吞进肚子里哦' }] },
      'video.mp4',
      0,
      [{ title: '安全提醒', narration: '不能吞进肚子里哦', durationSec: 10 } as any],
    );

    expect(visualQa.sceneSampleTimes).toHaveBeenCalledWith(0, 10, 3);
    expect(visualQa.extractFrames.mock.calls[0][1].map((value: number) => Number(value.toFixed(6)))).toEqual([
      1.666667, 5, 8.333333,
    ]);
  });

  it('samples every science summary clause so no narrated card is skipped', async () => {
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn((start: number, duration: number, samples: number) =>
        Array.from({ length: samples }, (_value, index) => start + duration * (index + 0.5) / samples)),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({ passed: true, score: 90, issues: [] }),
    };
    (service as any).visualQa = visualQa;
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined as any);
    const summaryNarration = '主题介绍。颜色。味道。弹性。泡泡。安全提醒。';

    await (service as any).reviewRenderedVideo(
      { id: 48, cacheKey: 'summary-cache', renderEngine: 'agent-remotion' },
      { topic: '神奇的泡泡糖', domain: 'science' },
      { scenes: [{ title: '第一幕', narration: '第一句。第二句。第三句。' }, { title: '回顾小结', narration: summaryNarration }] },
      'video.mp4',
      0,
      [
        { title: '第一幕', narration: '第一句。第二句。第三句。', durationSec: 10 } as any,
        { title: '回顾小结', narration: summaryNarration, durationSec: 12 } as any,
      ],
    );

    expect(visualQa.sceneSampleTimes).toHaveBeenNthCalledWith(1, 0, 10, 3);
    expect(visualQa.sceneSampleTimes).toHaveBeenNthCalledWith(2, 10, 12, 3);
    expect(visualQa.extractFrames.mock.calls[1][1]).toEqual([11.5, 12, 13.75, 15.25, 16, 16.75, 18.25, 20, 20.5]);
  });

  it('samples every plan beat so a one-second focus is not judged missing', async () => {
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn((start: number, duration: number, samples: number) =>
        Array.from({ length: samples }, (_value, index) => start + duration * (index + 0.5) / samples)),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({ passed: true, score: 90, issues: [] }),
    };
    (service as any).visualQa = visualQa;
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined as any);
    const timeline = buildSceneTimeline([{
      title: '第一幕',
      narration: '因为里面加了糖和果汁。',
      durationFrames: 327,
      scenePlan: {
        beats: [
          { sentenceIndex: 0, frameSpan: [0, 71], focus: 'n1' },
          { sentenceIndex: 1, frameSpan: [71, 110], focus: 'n1' },
          { sentenceIndex: 1, frameSpan: [110, 149], focus: 'n2' },
          { sentenceIndex: 2, frameSpan: [149, 327], focus: 'n3' },
        ],
      },
    }]);

    expect(timeline[0].beatSamplesSec?.map((value) => Number(value.toFixed(3)))).toEqual([1.183, 4.317, 7.933]);

    await (service as any).reviewRenderedVideo(
      { id: 48, cacheKey: 'beat-cache', renderEngine: 'agent-remotion' },
      { topic: '神奇的泡泡糖' },
      { scenes: [{ title: '第一幕' }] },
      'video.mp4',
      0,
      timeline,
    );

    expect(visualQa.extractFrames.mock.calls[0][1].map((value: number) => Number(value.toFixed(3)))).toEqual([
      1.183, 1.817, 4.317, 5.45, 7.933, 9.083,
    ]);
  });

  it('keeps dynamic Remotion QA sampling at the start of each scene', async () => {
    const visualQa = {
      isConfigured: true,
      qaDir: jest.fn().mockReturnValue('qa-dir'),
      sceneSampleTimes: jest.fn((start: number, duration: number) => [
        start + duration * 0.25,
        start + duration * 0.75,
      ]),
      extractFrames: jest.fn().mockResolvedValue([]),
      reviewVideo: jest.fn().mockResolvedValue({ passed: true, score: 90, issues: [] }),
    };
    (service as any).visualQa = visualQa;
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined as any);

    await (service as any).reviewRenderedVideo(
      { id: 20, cacheKey: 'dynamic-cache' },
      { topic: '画一朵花' },
      { scenes: [{ title: '第一幕' }, { title: '第二幕' }] },
      'video.mp4',
      0,
      buildSceneTimeline([
        { title: '第一幕', durationFrames: 240 },
        { title: '第二幕', durationFrames: 180 },
      ]),
    );

    expect(visualQa.sceneSampleTimes.mock.calls).toEqual([
      [0, 8, 3],
      [8, 6, 3],
    ]);
  });

  it('uses hyperframes only when renderEngine is hyperframes', async () => {
    hyperframesRender.renderLessonVideo.mockResolvedValue(Buffer.from('video-hf'));

    const result = await (service as any).generateVideoBuffer(
      { id: 11, cacheKey: 'cache-key', renderEngine: 'hyperframes' },
      { topic: '认识动物', ageGroup: '5-6' },
    );

    expect(hyperframesRender.renderLessonVideo).toHaveBeenCalled();
    expect(remotionRender.resolveComposition).not.toHaveBeenCalled();
    expect(result.buffer).toEqual(Buffer.from('video-hf'));
  });

  it('builds remotion payload from video_lesson content (no steps)', () => {
    const payload = (service as any).buildPackPayloadFromContent({
      id: 30,
      title: '四季变化课程',
      subtitle: '课程总结',
      topic: '四季变化',
      ageRange: '5-6',
      domain: 'science',
      content: {
        topic: '四季变化',
        domain: 'science',
        summary: '先认识四季',
        ageGroup: '5-6',
        videoLesson: { title: '四季视频', shots: [{ shot: '春天', narration: '春天来了。' }] },
        visualStory: { scenes: [{ scene: '春天' }] },
      },
    });

    expect(payload).toMatchObject({
      title: '四季变化课程',
      topic: '四季变化',
      domain: 'science',
      summary: '先认识四季',
      ageGroup: '5-6',
      videoLesson: { title: '四季视频', shots: [{ shot: '春天', narration: '春天来了。' }] },
      visualStory: { scenes: [{ scene: '春天' }] },
    });
    expect(payload.watchScene).toBeUndefined();
    expect(payload.modules).toBeUndefined();
  });

  describe('course-pack storyboard fast path', () => {
    const alignedPayload = {
      topic: '认识动物老虎',
      title: '老虎观察课',
      ageGroup: '5-6',
      domain: 'science',
      visualStory: {
        scenes: [
          {
            scene: '老虎登场',
            imagePrompt: '森林里的卡通老虎展示黑色条纹',
            narration: '老虎是大型猫科动物，身上有黑色条纹。',
            onScreenText: '老虎条纹',
            durationSec: 12,
            animationTemplate: 'science.animal-intro',
            animationParams: { animal: 'tiger' },
            performance: {
              actors: [{ id: 'tiger', label: '老虎', role: 'helper' }],
              actions: [{ verb: 'walk', caption: '老虎从森林里走出来' }],
            },
          },
          {
            scene: '老虎捕食',
            imagePrompt: '老虎在草丛边观察猎物',
            narration: '老虎爱吃肉，会安静观察再行动。',
            onScreenText: '爱吃肉',
            durationSec: 10,
            sceneGraph: {
              relation: 'compare',
              nodes: [
                { id: 'tiger', label: '老虎', subject: '老虎', role: 'subject' },
                { id: 'prey', label: '猎物', subject: '猎物', role: 'object' },
              ],
            },
          },
        ],
      },
      videoLesson: { shots: [] },
    };

    it('skips the storyboard agent when course-pack scenes are topic-aligned', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('pack-video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      const result = await (agentService as any).generateVideoBuffer(
        { id: 40, contentId: 62, childId: 3, cacheKey: 'pack-cache', renderEngine: 'auto' },
        alignedPayload,
      );

      expect(videoAgent.generateViaAgent).not.toHaveBeenCalled();
      expect(videoAgent.generateRemotionComposition).toHaveBeenCalledWith(
        expect.objectContaining({
          topic: '认识动物老虎',
          sceneCount: 2,
          scenes: expect.arrayContaining([
            expect.objectContaining({
              title: '老虎登场',
              narration: '老虎是大型猫科动物，身上有黑色条纹。',
              visualDescription: '森林里的卡通老虎展示黑色条纹',
              animationTemplate: { id: 'science.animal-intro', params: { animal: 'tiger' } },
              emphasis: 'intro',
            }),
            expect.objectContaining({ title: '老虎捕食', emphasis: 'summary' }),
          ]),
        }),
        expect.anything(),
        expect.any(Map),
      );
      expect(result.buffer).toEqual(Buffer.from('pack-video'));
    });

    it('runs the storyboard agent when aligned pack scenes only have prose visuals', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('agent-video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      await (agentService as any).generateVideoBuffer(
        { id: 42, contentId: 62, childId: 3, cacheKey: 'prose-pack', renderEngine: 'auto' },
        {
          ...alignedPayload,
          visualStory: {
            scenes: alignedPayload.visualStory.scenes.map((scene: any) => {
              const proseOnly = { ...scene };
              delete proseOnly.performance;
              delete proseOnly.sceneGraph;
              return proseOnly;
            }),
          },
        },
      );

      expect(videoAgent.generateViaAgent).toHaveBeenCalledTimes(1);
      expect(videoAgent.generateRemotionComposition).toHaveBeenCalledWith(
        expect.objectContaining({ topic: '认识动物老虎' }),
        expect.anything(),
        expect.any(Map),
      );
    });

    it('still runs the storyboard agent when pack scenes are off-topic', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('agent-video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      await (agentService as any).generateVideoBuffer(
        { id: 41, contentId: 62, childId: 3, cacheKey: 'off-topic', renderEngine: 'auto' },
        {
          ...alignedPayload,
          visualStory: {
            scenes: [{ scene: '春天花园', narration: '春天来了，花开了。', onScreenText: '春天' }],
          },
        },
      );

      expect(videoAgent.generateViaAgent).toHaveBeenCalled();
    });

    it('falls back to the agent when aligned scenes have no narration at all', () => {
      const storyboard = (service as any).buildStoryboardFromPackScenes({
        ...alignedPayload,
        visualStory: {
          scenes: alignedPayload.visualStory.scenes.map((scene) => ({
            ...scene,
            narration: '',
          })),
        },
      });
      expect(storyboard).toBeNull();
    });

    it('synthesizes a storyboard from aligned watchScene.scenes when visualStory is empty', () => {
      const storyboard = (service as any).buildStoryboardFromPackScenes({
        topic: '认识动物老虎',
        domain: 'science',
        visualStory: {},
        watchScene: {
          scenes: [
            {
              title: '老虎登场',
              narration: '老虎有条纹。',
              durationSec: 99,
              sceneGraph: {
                relation: 'compare',
                nodes: [
                  { id: 'tiger', label: '老虎', subject: '老虎', role: 'subject' },
                  { id: 'stripe', label: '条纹', subject: '黑色条纹', role: 'object' },
                ],
              },
            },
          ],
        },
      });

      expect(storyboard).toMatchObject({
        topic: '认识动物老虎',
        sceneCount: 1,
        scenes: [
          expect.objectContaining({
            title: '老虎登场',
            durationSec: 30,
            sceneGraph: expect.objectContaining({ relation: 'compare' }),
          }),
        ],
      });
    });
  });

  it('claims the newest pending task first so the lesson being previewed renders next', async () => {
    taskRepo.findOne.mockResolvedValue(null);
    await (service as any).processNextTask();
    expect(taskRepo.findOne).toHaveBeenCalledWith({
      where: { status: 'pending' },
      order: { createdAt: 'DESC' },
    });
  });

  it('clears stale QA and engine evidence when claiming a new attempt', async () => {
    const pending = { id: 46, contentId: 62, attemptCount: 1, renderEngine: 'auto' };
    const claimed = { ...pending, attemptCount: 2, attemptToken: 'attempt-b', startedAt: new Date() };
    taskRepo.findOne.mockResolvedValueOnce(pending).mockResolvedValueOnce(claimed);
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const chain: any = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute,
    };
    taskRepo.createQueryBuilder.mockReturnValue(chain);
    jest.spyOn(service as any, 'generateVideoBuffer').mockRejectedValue(new Error('stop after claim'));

    await (service as any).processNextTask();

    expect(chain.set).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        qaScore: null,
        qaPassed: null,
        qaRounds: 0,
        qaEvidence: null,
        actualEngine: null,
      }),
    );
  });

  it('stops finalization before cache preparation when the attempt update is fenced out', async () => {
    const pending = { id: 47, contentId: 62, attemptCount: 1, renderEngine: 'auto' };
    const claimed = { ...pending, attemptCount: 2, attemptToken: 'attempt-b', startedAt: new Date() };
    taskRepo.findOne.mockResolvedValueOnce(pending).mockResolvedValueOnce(claimed);
    const execute = jest
      .fn()
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValue({ affected: 0 });
    const chain: any = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute,
    };
    taskRepo.createQueryBuilder.mockReturnValue(chain);
    jest
      .spyOn(service as any, 'generateVideoBuffer')
      .mockResolvedValue({ buffer: Buffer.from('stale-video') });
    const prepare = jest.spyOn(service as any, 'prepareVideoToCache');

    await (service as any).processNextTask();

    expect(chain.set).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ stage: 'finalizing', progress: 99 }),
    );
    expect(prepare).not.toHaveBeenCalled();
    expect((taskRepo as any).manager.transaction).not.toHaveBeenCalled();
    expect(chain.set.mock.calls.some(([patch]: [any]) => patch.status === 'completed')).toBe(false);
  });

  describe('restart checkpoint resume', () => {
    it('recovers interrupted processing tasks to pending instead of leaving zombies', async () => {
      const chain: any = {
        update: jest.fn(),
        set: jest.fn(),
        where: jest.fn(),
        execute: jest.fn().mockResolvedValue({ affected: 2 }),
      };
      chain.update.mockReturnValue(chain);
      chain.set.mockReturnValue(chain);
      chain.where.mockReturnValue(chain);
      (taskRepo as any).createQueryBuilder = jest.fn().mockReturnValue(chain);

      await (service as any).resetOrphanedProcessingTasks();

      expect(chain.set).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'pending', progress: 0 }),
      );
      // 中断历史不清零；恢复只重置本次状态，attemptCount 保持可审计
      expect(chain.set.mock.calls[0][0]).not.toHaveProperty('attemptCount');
      const [whereSql] = chain.where.mock.calls[0];
      expect(whereSql).toContain("status = 'processing'");
      expect(whereSql).toContain('Server restarted during processing');
    });

    it('resumes from a persisted storyboard without rerunning the storyboard agent', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('resume-video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      const result = await (agentService as any).generateVideoBuffer(
        { id: 42, contentId: 62, childId: 3, cacheKey: 'resume-cache', renderEngine: 'auto' },
        {
          topic: '认识动物老虎',
          ageGroup: '5-6',
          domain: 'science',
          __storyboard: {
            title: '认识动物老虎视频',
            topic: '认识动物老虎',
            scenes: [
              {
                sequence: 1,
                title: '老虎登场',
                narration: '老虎是大型猫科动物。',
                durationSec: 12,
              },
            ],
          },
        },
      );

      expect(videoAgent.generateViaAgent).not.toHaveBeenCalled();
      expect(videoAgent.generateRemotionComposition).toHaveBeenCalledWith(
        expect.objectContaining({ topic: '认识动物老虎' }),
        expect.anything(),
        expect.any(Map),
      );
      expect(result.buffer).toEqual(Buffer.from('resume-video'));
    });

    it('persists the agent storyboard into requestPayload as a resume checkpoint', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      await (agentService as any).generateVideoBuffer(
        { id: 43, contentId: 62, childId: 3, cacheKey: 'persist-cache', renderEngine: 'auto' },
        { topic: '认识动物老虎', ageGroup: '5-6', domain: 'science' },
      );

      expect(videoAgent.generateViaAgent).toHaveBeenCalled();
      expect(taskRepo.update).toHaveBeenCalledWith(
        43,
        expect.objectContaining({
          requestPayload: expect.objectContaining({
            __storyboard: expect.objectContaining({ topic: '认识动物老虎' }),
          }),
        }),
      );
    });

    it('writes the rendered agent storyboard into derived keys only', async () => {
      const videoAgent = createVideoAgent();
      const agentService = createAgentBackedService(videoAgent);
      contentRepo.findOne.mockResolvedValue({
        id: 62,
        title: '认识老虎',
        subtitle: '',
        topic: '认识老虎',
        domain: 'language',
        ageRange: '5-6',
        content: { content: null, finishReason: 'length' },
      });
      remotionRender.renderGeneratedComposition.mockResolvedValue({
      timeline: undefined,
      cueSheet: undefined,
    });
      jest.spyOn(fs, 'mkdir').mockResolvedValue(undefined as any);
      jest.spyOn(fs, 'readFile').mockResolvedValue(Buffer.from('video'));
      jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);

      await (agentService as any).generateVideoBuffer(
        { id: 44, contentId: 62, childId: 3, cacheKey: 'content-cache', renderEngine: 'auto' },
        {
          topic: '认识动物老虎',
          ageGroup: '5-6',
          domain: 'science',
          __contentSource: 'quick_generate',
          __contentType: 'video_lesson',
        },
      );

      expect(contentRepo.update).toHaveBeenCalledWith(
        62,
        expect.objectContaining({
          content: expect.objectContaining({
            generatedStoryboard: expect.objectContaining({ topic: '认识动物老虎' }),
            renderedVisualStory: expect.objectContaining({
              scenes: [
                expect.objectContaining({
                  scene: '老虎登场',
                  narration: '老虎是大型猫科动物，身上有黑色条纹。',
                }),
              ],
            }),
            renderedVideoLesson: expect.objectContaining({
              title: '认识动物老虎视频',
              shots: [
                expect.objectContaining({ narration: '老虎是大型猫科动物，身上有黑色条纹。' }),
              ],
            }),
          }),
        }),
      );

      // 渲染产物不能改写作者字段与标题列：它们是 cacheKey 的种子。
      const patch = contentRepo.update.mock.calls.at(-1)![1] as Record<string, any>;
      expect(patch).not.toHaveProperty('title');
      expect(patch).not.toHaveProperty('subtitle');
      expect(patch).not.toHaveProperty('domain');
      expect(patch.content).not.toHaveProperty('videoLesson');
      expect(patch.content).not.toHaveProperty('visualStory');
    });
  });

  describe('final QA release policy', () => {
    const originalQaGate = process.env.VIDEO_QA_GATE;
    const failedVerdict = {
      passed: false,
      score: 67,
      issues: [{ severity: 'blocker' }],
    } as any;

    afterEach(() => {
      if (originalQaGate === undefined) delete process.env.VIDEO_QA_GATE;
      else process.env.VIDEO_QA_GATE = originalQaGate;
    });

    it('blocks a failed final QA verdict by default', () => {
      delete process.env.VIDEO_QA_GATE;
      expect(() => (service as any).enforceQaGate(failedVerdict, 'dynamic-remotion')).toThrow(
        'dynamic-remotion QA failed: score=67',
      );
    });

    it('allows an explicit warn-only mode without silently changing the default', () => {
      process.env.VIDEO_QA_GATE = 'warn';
      expect(() => (service as any).enforceQaGate(failedVerdict, 'dynamic-remotion')).not.toThrow();
    });

    it('allows QA to be explicitly disabled', () => {
      process.env.VIDEO_QA_GATE = 'off';
      expect(() => (service as any).enforceQaGate(null, 'dynamic-remotion')).not.toThrow();
    });

    it('blocks a missing verdict when the gate is enabled', () => {
      delete process.env.VIDEO_QA_GATE;
      expect(() => (service as any).enforceQaGate(null, 'dynamic-remotion')).toThrow(
        'QA returned no verdict',
      );
    });

    it('releases a passing verdict', () => {
      delete process.env.VIDEO_QA_GATE;
      expect(() =>
        (service as any).enforceQaGate(
          { ...failedVerdict, passed: true, score: 90 },
          'dynamic-remotion',
        ),
      ).not.toThrow();
    });

    it('blocks an agent-remotion verdict with unresolved major issues despite its minimum score passing', () => {
      delete process.env.VIDEO_QA_GATE;
      const verdict = {
        passed: true,
        score: 78,
        issues: [{ severity: 'major' }, { severity: 'major' }],
      } as any;
      expect(() => (service as any).enforceQaGate(verdict, 'agent-remotion')).toThrow(
        'agent-remotion QA failed: score=78, issues=2, majors=2',
      );
      expect((service as any).isQaVerdictAccepted(verdict, 'agent-remotion')).toBe(false);
    });

    it('keeps the existing major-issue policy for dynamic-remotion', () => {
      delete process.env.VIDEO_QA_GATE;
      const verdict = { passed: true, score: 78, issues: [{ severity: 'major' }] } as any;
      expect(() => (service as any).enforceQaGate(verdict, 'dynamic-remotion')).not.toThrow();
    });
  });

  it.each(['approved', 'pending_approval'])(
    'preserves %s approval status after rendering completes',
    async (approvalStatus) => {
      const task = {
        id: 45,
        contentId: 62,
        childId: 3,
        cacheKey: 'approval-cache',
        renderEngine: 'hyperframes',
        attemptCount: 1,
        attemptToken: 'attempt-45',
        approvalStatus,
        requestPayload: { topic: '认识老虎' },
      };
      taskRepo.findOne.mockResolvedValueOnce(task).mockResolvedValueOnce(task);
      const chain: any = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      (taskRepo as any).createQueryBuilder = jest.fn().mockReturnValue(chain);
      jest
        .spyOn(service as any, 'generateVideoBuffer')
        .mockResolvedValue({ buffer: Buffer.from('video') });
      jest.spyOn(service as any, 'prepareVideoToCache').mockResolvedValue({
        tempPath: 'storage/lesson-videos/approval-cache-attempt-45-cache-publish.mp4',
        targetPath: 'storage/lesson-videos/approval-cache.mp4',
      });
      jest.spyOn(fs, 'rename').mockResolvedValue(undefined);

      await (service as any).processNextTask();

      expect(chain.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'completed',
          localVideoPath: 'storage/lesson-videos/approval-cache.mp4',
          approvalStatus,
        }),
      );
      expect(fs.rename).toHaveBeenCalledWith(
        'storage/lesson-videos/approval-cache-attempt-45-cache-publish.mp4',
        'storage/lesson-videos/approval-cache.mp4',
      );
    },
  );

  /**
   * 单实例闸门。这两个用例对应真实事故：`nest start --watch` 留下了旧进程，
   * 新进程拿不到 3001 却已经跑完 OnModuleInit —— 定时器在跑、僵尸任务被复位、
   * 任务被标成 processing，然后进程带着任务消失，页面永远停在 0%。
   */
  describe('单实例闸门', () => {
    afterEach(() => {
      // 恢复"单测默认视为唯一实例"，避免影响同文件里的其他用例
      announcePortOwner(3001);
    });

    it('没有端口归属时一个任务都不认领', async () => {
      markWorkerInactive();
      taskRepo.findOne.mockClear();

      await (service as any).processNextTask();

      expect(taskRepo.findOne).not.toHaveBeenCalled();
    });

    it('OnModuleInit 不立刻复位僵尸任务，要等端口归属信号', () => {
      markWorkerInactive();
      const reset = jest
        .spyOn(service as any, 'resetOrphanedProcessingTasks')
        .mockResolvedValue(undefined);
      const diagnostics = jest
        .spyOn(service as any, 'logEnvironmentDiagnostics')
        .mockResolvedValue(undefined);

      service.onModuleInit();
      // 端口还没到手：此时复位会把别的进程正在渲染的任务打回 pending
      expect(reset).not.toHaveBeenCalled();
      expect(diagnostics).not.toHaveBeenCalled();

      announcePortOwner(3001);
      expect(reset).toHaveBeenCalledTimes(1);
      expect(diagnostics).toHaveBeenCalledTimes(1);

      service.onModuleDestroy();
      expect(isWorkerActive()).toBe(false);
    });
  });

  /**
   * 只有 dynamic-remotion 会在自己的渲染路径里带着 cue 表跑声音栈；其余引擎没有 cue 表，
   * 但母带、配乐铺底、响度与黑场只需要成片时长——必须照样跑，而不是"没 cue 表就整段跳过"。
   */
  describe('整片级声音栈与门禁（引擎没给 cue 表）', () => {
    let tmpDir: string;
    let audioStack: any;
    let gates: any;
    let audioService: LessonVideoQueueService;
    let probe: jest.SpyInstance;

    const task = { id: 77, cacheKey: 'audio-test', attemptToken: 'attempt-77' } as any;

    beforeEach(async () => {
      announcePortOwner(3001);
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-audio-stack-'));
      audioStack = {
        isConfigured: true,
        isWorkerConfigured: true,
        stage: jest.fn(async (_filmPath: string, label: string) => ({
          dir: path.join(tmpDir, label),
          filmPath: path.join(tmpDir, label, 'film.mp4'),
          filmRel: `staging/${label}/film.mp4`,
          outputPath: path.join(tmpDir, label, 'mastered.mp4'),
          outputRel: `staging/${label}/mastered.mp4`,
        })),
        release: jest.fn(async () => undefined),
        mix: jest.fn(async ({ filmPath }: { filmPath: string }) => {
          await fs.writeFile(filmPath, 'mastered-film');
          return {
            applied: true,
            jobId: 'job-1',
            result: { video: { unchanged: true }, cueSummary: { total: 0 } },
          };
        }),
        runAsrCheck: jest.fn(),
      };
      gates = {
        hasEnabledGates: jest.fn(() => true),
        needsWorker: jest.fn(() => false),
        run: jest.fn(async () => ({
          version: 1,
          failed: [],
          skipped: ['readcheck', 'asr', 'cuecheck'],
          blocking: [],
        })),
      };
      audioService = new LessonVideoQueueService(
        taskRepo as any,
        contentRepo as any,
        aiService as any,
        remotionRender as any,
        hyperframesRender as any,
        dshBridge as any,
        undefined,
        undefined,
        undefined,
        undefined,
        audioStack,
        gates,
      );
      (audioService as any).storageDir = tmpDir;
      probe = jest
        .spyOn(filmTiming, 'probeFilmTiming')
        .mockResolvedValue({ fps: 30, durationFrames: 900 });
    });

    afterEach(async () => {
      probe.mockRestore();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    });

    it('用探测到的成片时长补一次母带与门禁，并读回母带片', async () => {
      const out = await (audioService as any).applyAudioStackAndGatesToBuffer(
        task,
        Buffer.from('rendered-film'),
      );

      expect(audioStack.mix).toHaveBeenCalledTimes(1);
      const sheet = audioStack.mix.mock.calls[0][0].cueSheet;
      expect(sheet).toMatchObject({ fps: 30, durationFrames: 900, cues: [] });
      expect(sheet.scenes).toEqual([
        expect.objectContaining({ sceneId: 'film', startFrame: 0, narration: '' }),
      ]);
      expect(gates.run).toHaveBeenCalledTimes(1);
      expect(gates.run.mock.calls[0][0].cueSheet.durationFrames).toBe(900);
      expect(out.toString()).toBe('mastered-film');
      await expect(fs.readdir(tmpDir)).resolves.toEqual([]);
    });

    it('探测不到成片时长时整段跳过：不出声、不跑门禁、成片原样返回', async () => {
      probe.mockResolvedValue(null);

      const out = await (audioService as any).applyAudioStackAndGatesToBuffer(
        task,
        Buffer.from('rendered-film'),
      );

      expect(audioStack.stage).not.toHaveBeenCalled();
      expect(audioStack.mix).not.toHaveBeenCalled();
      expect(gates.run).not.toHaveBeenCalled();
      expect(out.toString()).toBe('rendered-film');
      await expect(fs.readdir(tmpDir)).resolves.toEqual([]);
    });

    it('声音栈与门禁都关着时不落临时成片', async () => {
      audioStack.isConfigured = false;
      gates.hasEnabledGates.mockReturnValue(false);
      const input = Buffer.from('rendered-film');

      const out = await (audioService as any).applyAudioStackAndGatesToBuffer(task, input);

      expect(probe).not.toHaveBeenCalled();
      expect(audioStack.mix).not.toHaveBeenCalled();
      expect(gates.run).not.toHaveBeenCalled();
      expect(out).toBe(input);
      await expect(fs.readdir(tmpDir)).resolves.toEqual([]);
    });

    it('入缓存前补跑：引擎没跑过声音栈时，成片换成母带片再进缓存', async () => {
      const claimed = {
        id: 78,
        contentId: 62,
        childId: 3,
        cacheKey: 'wiring',
        renderEngine: 'remotion',
        attemptCount: 1,
        attemptToken: 'attempt-78',
        requestPayload: {},
      } as any;
      taskRepo.findOne.mockResolvedValueOnce(claimed).mockResolvedValueOnce(claimed);
      const chain: any = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      taskRepo.createQueryBuilder.mockReturnValue(chain);
      jest
        .spyOn(audioService as any, 'generateVideoBuffer')
        .mockResolvedValue({ buffer: Buffer.from('rendered-film') });
      const prepare = jest
        .spyOn(audioService as any, 'prepareVideoToCache')
        .mockResolvedValue({ tempPath: 'tmp.mp4', targetPath: 'final.mp4' });
      jest.spyOn(fs, 'rename').mockResolvedValue(undefined);

      await (audioService as any).processNextTask();

      expect(audioStack.mix).toHaveBeenCalledTimes(1);
      expect(prepare.mock.calls[0][1].toString()).toBe('mastered-film');
    });

    it('dynamic-remotion 已跑过声音栈时不重复混音', async () => {
      const claimed = {
        id: 79,
        contentId: 62,
        childId: 3,
        cacheKey: 'wiring-dynamic',
        renderEngine: 'dynamic-remotion',
        attemptCount: 1,
        attemptToken: 'attempt-79',
        requestPayload: {},
      } as any;
      taskRepo.findOne.mockResolvedValueOnce(claimed).mockResolvedValueOnce(claimed);
      const chain: any = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      taskRepo.createQueryBuilder.mockReturnValue(chain);
      jest.spyOn(audioService as any, 'generateVideoBuffer').mockResolvedValue({
        buffer: Buffer.from('mastered-film'),
        audioStackApplied: true,
      });
      const prepare = jest
        .spyOn(audioService as any, 'prepareVideoToCache')
        .mockResolvedValue({ tempPath: 'tmp.mp4', targetPath: 'final.mp4' });
      jest.spyOn(fs, 'rename').mockResolvedValue(undefined);

      await (audioService as any).processNextTask();

      expect(probe).not.toHaveBeenCalled();
      expect(audioStack.mix).not.toHaveBeenCalled();
      expect(prepare.mock.calls[0][1].toString()).toBe('mastered-film');
    });
  });
});
