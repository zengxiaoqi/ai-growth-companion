import { LessonVideoQueueService } from './lesson-video-queue.service';
import { ensureTeachingWhiteboards } from './teaching-whiteboard';
import { BlenderEligibilityPlanner } from './video/blender-eligibility';
import { VideoBudget, VideoStageError } from './video-reliability';
import type { VideoGenerationTask } from '../../database/entities/video-generation-task.entity';

function makeService() {
  const service = new LessonVideoQueueService(
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
  );
  Object.assign(service as any, {
    ensureWhiteboardPayload: (payload: any) => payload,
    ensureTopicAlignedVideoPayload: (payload: any) => payload,
    updateTaskAttempt: async () => true,
    persistStoryboardToContent: async () => undefined,
    logEvent: () => undefined,
    videoErrorCode: () => 'blender_render_failed',
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return service;
}

function makeTask(overrides: Partial<VideoGenerationTask> = {}): VideoGenerationTask {
  return {
    id: 7,
    renderEngine: 'blender-3d',
    progress: 0,
    startedAt: new Date(),
    attemptToken: null,
    ...overrides,
  } as VideoGenerationTask;
}

const savedFallback = process.env.BLENDER_FALLBACK;
const savedEnabled = process.env.VIDEO_BLENDER_ENABLED;

afterEach(() => {
  if (savedFallback === undefined) delete process.env.BLENDER_FALLBACK;
  else process.env.BLENDER_FALLBACK = savedFallback;
  if (savedEnabled === undefined) delete process.env.VIDEO_BLENDER_ENABLED;
  else process.env.VIDEO_BLENDER_ENABLED = savedEnabled;
});

describe('LessonVideoQueueService blender failure semantics', () => {
  it('returns the blender buffer without entering a generic fallback', async () => {
    const service = makeService();
    const expected = Buffer.from('blender-video');
    const calls: string[] = [];
    (service as any).generateByBlender3D = async () => {
      calls.push('blender');
      return expected;
    };
    (service as any).generateByRemotion = async () => {
      calls.push('remotion');
      return Buffer.from('fallback');
    };

    const result = await (service as any).generateVideoBufferWithEngines(makeTask(), {});

    expect(result.buffer).toBe(expected);
    expect(result.providerTaskId).toBeNull();
    expect(calls).toEqual(['blender']);
  });

  it('rethrows a blender failure instead of falling through to remotion', async () => {
    const service = makeService();
    const failure = new VideoStageError('blender_render_failed', 'blender exploded');
    const calls: string[] = [];
    (service as any).generateByBlender3D = async () => {
      throw failure;
    };
    (service as any).generateByRemotion = async () => {
      calls.push('remotion');
      return Buffer.from('fallback');
    };

    await expect(
      (service as any).generateVideoBufferWithEngines(makeTask(), {}),
    ).rejects.toBe(failure);
    expect(calls).toEqual([]);
  });

  it('treats a null blender buffer as a non-retryable blender failure', async () => {
    const service = makeService();
    (service as any).generateByBlender3D = async () => null;

    await expect(
      (service as any).generateVideoBufferWithEngines(makeTask(), {}),
    ).rejects.toMatchObject({
      code: 'blender_render_failed',
      retryable: false,
      message: 'blender-3d returned empty buffer',
    });
  });

  it('only enables the explicit remotion fallback from the environment', () => {
    const service = makeService();
    delete process.env.BLENDER_FALLBACK;
    expect((service as any).blenderFallbackEnabled()).toBe(false);
    process.env.BLENDER_FALLBACK = 'off';
    expect((service as any).blenderFallbackEnabled()).toBe(false);
    process.env.BLENDER_FALLBACK = 'REMOTION';
    expect((service as any).blenderFallbackEnabled()).toBe(true);
  });

  it('fails fast when the deployment switch is off', async () => {
    const service = makeService();
    delete process.env.VIDEO_BLENDER_ENABLED;

    await expect(
      (service as any).generateByBlender3D(
        makeTask(),
        {},
        new VideoBudget(30 * 60 * 1000),
      ),
    ).rejects.toMatchObject({
      code: 'blender_unavailable',
      retryable: false,
      message: 'blender-3d is disabled; set VIDEO_BLENDER_ENABLED=true on a worker-enabled deployment',
    });
  });

  it('proceeds past the deployment switch when enabled', async () => {
    const service = makeService();
    process.env.VIDEO_BLENDER_ENABLED = 'true';

    await expect(
      (service as any).generateByBlender3D(
        makeTask(),
        {},
        new VideoBudget(30 * 60 * 1000),
      ),
    ).rejects.toMatchObject({
      code: 'preflight_failed',
      message: 'blender-3d requires a topic',
    });
  });

  it('classifies worker and stage blender failures as fallback-eligible', () => {
    const service = makeService();
    expect(
      (service as any).isBlenderWorkerFailure(
        new VideoStageError('blender_unavailable', 'worker down'),
      ),
    ).toBe(true);
    expect(
      (service as any).isBlenderWorkerFailure(
        new VideoStageError('blender_render_failed', 'render failed'),
      ),
    ).toBe(true);
    expect(
      (service as any).isBlenderWorkerFailure(
        new VideoStageError('blender_budget_exhausted', 'budget'),
      ),
    ).toBe(true);
    expect(
      (service as any).isBlenderWorkerFailure(new VideoStageError('preflight_failed', 'bad')),
    ).toBe(false);
  });

  it('keeps action3d scenes intact through whiteboard normalization', () => {
    const service = makeService();
    delete (service as any).ensureWhiteboardPayload;
    const payload = {
      topic: '植物生长',
      visualStory: {
        scenes: [
          {
            scene: '种子发芽，植物长高开花',
            narration: '把种子种进花盆，看植物发芽、长高、开花。',
            onScreenText: '植物生长',
            durationSec: 4,
            interaction: {
              verb: 'grow',
              action3d: { motion: 'grow', actorId: 'plant', propId: 'pot' },
              actors: [{ id: 'plant', label: '植物' }],
              props: [{ id: 'pot', label: '花盆' }],
            },
          },
          {
            scene: '回顾植物生长过程',
            narration: '种子发芽，长出叶子，最后开花。',
            onScreenText: '生长过程',
            durationSec: 4,
            sceneGraph: {
              relation: 'sequence',
              nodes: [
                { id: 'n1', label: '种子', subject: '种子', role: 'subject' },
                { id: 'n2', label: '发芽', subject: '发芽', role: 'object' },
              ],
            },
          },
        ],
      },
    };

    const storyboard = (service as any).buildStoryboardFromPackScenes(payload);
    const enriched = (service as any).enrichPayloadWithStoryboard(
      payload,
      storyboard,
      undefined,
      'course-pack',
    );
    const plan = new BlenderEligibilityPlanner().plan(enriched.__storyboard);

    expect(enriched.__storyboard.scenes[0].interaction.action3d.motion).toBe('grow');
    expect(plan.blenderScenes).toHaveLength(1);
    expect(plan.blenderScenes[0].templateId).toBe('plant-growth');
  });

  it('keeps a performance-declared action3d scene out of the whiteboard rebuild', () => {
    const service = makeService();
    delete (service as any).ensureWhiteboardPayload;
    const action3d = { motion: 'attract', actorId: 'magnet', propId: 'magnet' };
    const scene = (narration: string) => ({
      title: '磁铁吸铁',
      narration,
      visual: { templateId: 'science.whiteboard-process' },
      performance: {
        actors: [{ id: 'magnet', label: '磁铁', role: 'helper' }],
        actions: [{ verb: 'attract', action3d }],
      },
    });
    const payload = (withDeclaration: boolean) => ({
      topic: '磁铁',
      domain: 'art',
      __storyboard: { scenes: [withDeclaration ? scene('磁铁把铁钉吸了过来。') : { ...scene('磁铁把铁钉吸了过来。'), performance: undefined }] },
      visualStory: { scenes: [{ ...scene('白板讲解：磁铁能吸铁。'), performance: undefined }] },
    });

    const declared = (service as any).ensureWhiteboardPayload(payload(true));
    expect(declared.__storyboard.scenes[0].narration).toBe('磁铁把铁钉吸了过来。');
    expect(declared.__storyboard.scenes[0].performance.actions[0].action3d).toEqual(action3d);

    const control = (service as any).ensureWhiteboardPayload(payload(false));
    expect(control.__storyboard.scenes[0].narration).toBe('白板讲解：磁铁能吸铁。');
  });

  it('leaves a science pack alone when a scene declares action3d on a performance action', () => {
    const pack = {
      topic: '磁铁',
      domain: 'science',
      visualStory: {
        scenes: [
          {
            title: '磁铁吸铁',
            narration: '磁铁把铁钉吸了过来。',
            performance: {
              actors: [{ id: 'magnet', label: '磁铁', role: 'helper' }],
              actions: [{ verb: 'attract', action3d: { motion: 'attract', actorId: 'magnet' } }],
            },
          },
        ],
      },
      videoLesson: { shots: [{ shot: '磁铁吸铁', narration: '磁铁把铁钉吸了过来。' }] },
    };

    expect(ensureTeachingWhiteboards(pack)).toBe(pack);
    expect(ensureTeachingWhiteboards({ ...pack, domain: 'art', topic: '分享' })).not.toBe(pack);
  });

  it('records the actual renderer source of every composed scene', () => {
    const service = makeService();
    const plan = new BlenderEligibilityPlanner().plan({
      scenes: [
        {
          id: 'scene-1',
          durationSec: 4,
          interaction: {
            verb: 'grow',
            action3d: { motion: 'grow', actorId: 'plant', propId: 'pot' },
          },
        },
        { id: 'scene-2', durationSec: 4 },
      ],
    });
    const slides = [
      {
        title: '植物生长',
        durationFrames: 120,
        blenderFrames: {
          jobId: 't7-a1-test-s1',
          templateId: 'plant-growth',
          frameCount: 60,
        },
      },
      { title: '生长回顾', durationFrames: 90 },
    ];

    const tags = (service as any).buildSceneSourceEvidence(plan, slides);

    expect(tags).toHaveLength(2);
    expect(tags[0]).toMatchObject({
      sceneId: 'scene-1',
      sceneIndex: 0,
      plannedSource: 'blender',
      source: 'blender-3d',
      templateId: 'plant-growth',
      jobId: 't7-a1-test-s1',
      frameCount: 60,
      durationFrames: 120,
    });
    expect(tags[1]).toMatchObject({
      sceneId: 'scene-2',
      sceneIndex: 1,
      plannedSource: 'remotion',
      source: 'remotion',
      durationFrames: 90,
    });
  });

  it('reads blender template ids from both declaration surfaces', () => {
    const service = makeService();
    const fromInteraction = (service as any).blenderCacheTemplateIds({
      __storyboard: { scenes: [{ id: 's1', interaction: { action3d: { motion: 'attract' } } }] },
    });
    const fromPerformance = (service as any).blenderCacheTemplateIds({
      __storyboard: {
        scenes: [
          {
            id: 's1',
            performance: {
              actors: [{ id: 'magnet', label: '磁铁', role: 'helper' }],
              actions: [{ verb: 'attract', action3d: { motion: 'attract' } }],
            },
          },
        ],
      },
    });
    const unknown = (service as any).blenderCacheTemplateIds({
      __storyboard: {
        scenes: [{ id: 's1', performance: { actions: [{ verb: 'jump', action3d: { motion: 'jump' } }] } }],
      },
    });

    expect(fromInteraction).toEqual(['magnet-attract']);
    expect(fromPerformance).toEqual(['magnet-attract']);
    expect(unknown).toEqual(['unknown-motion:jump']);
  });

  it('adds blender dimensions only to blender cache keys', async () => {
    const service = makeService();
    const content = { id: 1, updatedAt: '2026-12-06T00:00:00.000Z' } as any;
    const payload = {
      topic: '小熊滑滑梯',
      __storyboard: {
        scenes: [{ id: 'scene-1', interaction: { action3d: { motion: 'slide' } } }],
      },
    };
    const savedSamples = process.env.BLENDER_RENDER_SAMPLES;

    try {
      const remotionA = await (service as any).computeCacheKey(content, payload, 'remotion');
      const remotionB = await (service as any).computeCacheKey(content, payload, 'remotion');
      const blenderA = await (service as any).computeCacheKey(content, payload, 'blender-3d');
      expect(remotionB).toBe(remotionA);
      expect(blenderA).not.toBe(remotionA);

      process.env.BLENDER_RENDER_SAMPLES = '32';
      const blenderB = await (service as any).computeCacheKey(content, payload, 'blender-3d');
      expect(blenderB).not.toBe(blenderA);

      const dribble = {
        ...payload,
        __storyboard: {
          scenes: [{ id: 'scene-1', interaction: { action3d: { motion: 'dribble' } } }],
        },
      };
      const blenderC = await (service as any).computeCacheKey(content, dribble, 'blender-3d');
      expect(blenderC).not.toBe(blenderB);
    } finally {
      if (savedSamples === undefined) delete process.env.BLENDER_RENDER_SAMPLES;
      else process.env.BLENDER_RENDER_SAMPLES = savedSamples;
    }
  });
});
