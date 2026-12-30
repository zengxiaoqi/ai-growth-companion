import { DataSource } from 'typeorm';
import { Content } from '../../src/database/entities/content.entity';
import { VideoGenerationTask } from '../../src/database/entities/video-generation-task.entity';
import { QuickVideoService } from '../../src/modules/learning/quick-video.service';
import { LessonVideoQueueService } from '../../src/modules/learning/lesson-video-queue.service';
import { videoTaskState } from '../../src/modules/learning/quick-video-task';
import { announcePortOwner } from '../../src/common/instance-guard';

describe('quick video durable queue (sql.js)', () => {
  let db: DataSource;
  let queue: LessonVideoQueueService;
  let quick: QuickVideoService;
  const input = { topic: '形状', ageGroup: '5-6', childId: 2 };
  const lesson = {
    title: '形状',
    domain: 'math',
    videoLesson: { shots: [{ narration: '找圆形。' }] },
  };
  beforeEach(async () => {
    db = await new DataSource({
      type: 'sqljs',
      entities: [Content, VideoGenerationTask],
      synchronize: true,
    }).initialize();
    queue = new LessonVideoQueueService(
      db.getRepository(VideoGenerationTask),
      db.getRepository(Content),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    quick = new QuickVideoService(db.getRepository(Content), {} as any, queue);
    quick.onModuleInit();
    (queue as any).maxRetries = 0;
    announcePortOwner(3001);
    jest
      .spyOn(queue as any, 'generateVideoBuffer')
      .mockResolvedValue({ buffer: Buffer.from('mock'), audioStackApplied: true });
    jest.spyOn(queue as any, 'prepareVideoToCache').mockResolvedValue({});
    jest.spyOn(queue as any, 'publishPreparedVideo').mockImplementation(async (...args: any[]) => {
      await db
        .getRepository(VideoGenerationTask)
        .update(args[0].id, { status: 'completed', stage: 'completed', progress: 100 });
      return 'mock.mp4';
    });
  });
  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await db.destroy();
  });

  it('returns before generation and completes through the existing worker', async () => {
    const generate = jest.fn().mockResolvedValue(lesson);
    queue.registerQuickVideoContentGenerator(generate);
    const submitted = await quick.createContentAndEnqueue(input);
    expect(submitted.state).toBe('pending');
    expect(generate).not.toHaveBeenCalled();
    await (queue as any).processNextTask();
    expect(
      videoTaskState((await queue.getTask(submitted.contentId, submitted.taskId, 2)).status),
    ).toBe('succeeded');
  });

  it('times out generation and fences late results', async () => {
    let finish!: (value: any) => void;
    const generate = jest.fn(
      () =>
        new Promise<Record<string, any>>((resolve) => {
          finish = resolve;
        }),
    );
    queue.registerQuickVideoContentGenerator(generate);
    (queue as any).taskDeadlineMs = 100;
    const submitted = await quick.createContentAndEnqueue(input);
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const running = (queue as any).processNextTask();
    while (!generate.mock.calls.length) await new Promise(setImmediate);
    expect(
      videoTaskState((await queue.getTask(submitted.contentId, submitted.taskId, 2)).status),
    ).toBe('running');
    await jest.advanceTimersByTimeAsync(101);
    await running;
    expect(await queue.getTask(submitted.contentId, submitted.taskId, 2)).toMatchObject({
      status: 'failed',
      errorCode: 'deadline_exceeded',
    });
    await queue.retryTask(submitted.taskId, 2);
    finish(lesson);
    await new Promise(setImmediate);
    expect((queue as any).generateVideoBuffer).not.toHaveBeenCalled();
    expect(
      (await db.getRepository(Content).findOneByOrFail({ id: submitted.contentId })).status,
    ).toBe('generating');
  });

  it('recovers interrupted input from persistent rows', async () => {
    const submitted = await quick.createContentAndEnqueue(input);
    await db
      .getRepository(VideoGenerationTask)
      .update(submitted.taskId, {
        status: 'processing',
        attemptToken: 'old-process',
        attemptCount: 1,
      });
    const bytes = (db.driver as any).export();
    await db.destroy();
    db = await new DataSource({
      type: 'sqljs',
      database: bytes,
      entities: [Content, VideoGenerationTask],
    }).initialize();
    (queue as any).taskRepo = db.getRepository(VideoGenerationTask);
    (queue as any).contentRepo = db.getRepository(Content);
    queue.registerQuickVideoContentGenerator(async () => lesson);
    await (queue as any).resetOrphanedProcessingTasks();
    expect(await queue.getTask(submitted.contentId, submitted.taskId, 2)).toMatchObject({
      status: 'pending',
      attemptToken: null,
    });
    await (queue as any).processNextTask();
    expect(await queue.getTask(submitted.contentId, submitted.taskId, 2)).toMatchObject({
      status: 'completed',
      attemptCount: 2,
    });
  });

  it('rolls back content when task persistence fails', async () => {
    jest.spyOn(queue, 'enqueue').mockRejectedValue(new Error('task write failed'));
    await expect(quick.createContentAndEnqueue(input)).rejects.toThrow('task write failed');
    expect(await db.getRepository(Content).count()).toBe(0);
  });

  it('fails and retries without losing input or allowing another child access', async () => {
    queue.registerQuickVideoContentGenerator(
      jest.fn().mockRejectedValueOnce(new Error('review failed')).mockResolvedValue(lesson),
    );
    const submitted = await quick.createContentAndEnqueue(input);
    await (queue as any).processNextTask();
    expect((await queue.getTask(submitted.contentId, submitted.taskId, 2)).status).toBe('failed');
    await expect(queue.getTask(submitted.contentId, submitted.taskId, 3)).rejects.toThrow(
      'not found',
    );
    await expect(queue.retryTask(submitted.taskId, 3)).rejects.toThrow('not found');
    await expect(queue.enqueue(submitted.contentId, 3)).rejects.toThrow('Content not found');
    await queue.retryTask(submitted.taskId, 2);
    await (queue as any).processNextTask();
    expect(await queue.getTask(submitted.contentId, submitted.taskId, 2)).toMatchObject({
      status: 'completed',
      attemptCount: 2,
    });
  });
});
