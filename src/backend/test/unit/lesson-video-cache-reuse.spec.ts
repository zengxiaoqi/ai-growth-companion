import { DataSource, Repository } from 'typeorm';
import * as os from 'os';
import * as path from 'path';
import { Content } from '../../src/database/entities/content.entity';
import { VideoGenerationTask } from '../../src/database/entities/video-generation-task.entity';
import { LessonVideoQueueService } from '../../src/modules/learning/lesson-video-queue.service';

jest.setTimeout(180000);

/**
 * 缓存复用的不变量只能靠真实 SQL 证明：修复依赖「update 里显式带 updatedAt 时
 * TypeORM 不会自动推高它」，而这是驱动库行为，mock 仓库测不出来。
 * 库文件建在系统临时目录，不触碰任何真实数据库。
 */
describe('LessonVideoQueueService — 派生写回不污染缓存种子（真实 SQL）', () => {
  let ds: DataSource;
  let contentRepo: Repository<Content>;
  let taskRepo: Repository<VideoGenerationTask>;
  let service: any;

  beforeAll(async () => {
    const dbPath = path.join(os.tmpdir(), `lingxi-cachekey-${Date.now()}.db`);
    ds = new DataSource({
      type: 'better-sqlite3',
      database: dbPath,
      entities: [Content, VideoGenerationTask],
      synchronize: true,
    });
    await ds.initialize();
    contentRepo = ds.getRepository(Content);
    taskRepo = ds.getRepository(VideoGenerationTask);
    service = new (LessonVideoQueueService as any)(
      taskRepo,
      contentRepo,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  afterAll(async () => {
    await ds?.destroy();
  });

  const authoredContent = () =>
    contentRepo.create({
      uuid: `real-sql-${Date.now()}`,
      title: '作者标题',
      subtitle: '作者摘要',
      ageRange: '3-4',
      domain: 'language',
      topic: '小兔子讲故事',
      difficulty: 1,
      durationMinutes: 5,
      contentType: 'video_lesson',
      content: {
        videoLesson: { shots: [{ shot: '作者镜头' }] },
        visualStory: { scenes: [{ scene: '作者场景' }] },
      },
      mediaUrls: [],
      status: 'published',
    });

  const renderPayload = (base: Record<string, any>) => ({
    ...base,
    __contentSource: 'quick_generate',
    __contentType: 'video_lesson',
    __storyboard: { scenes: [{ scene: '渲染场景' }] },
    videoLesson: { shots: [{ shot: '渲染镜头' }] },
    visualStory: {
      scenes: [
        {
          scene: '渲染场景',
          beats: [{ text: '节拍' }],
          performance: { gesture: 'wave' },
          props: ['apple'],
          animationParams: { speed: 1 },
        },
      ],
    },
  });

  it('普通 update 路径：updatedAt 不变、作者字段不变、再次入队复用同一任务', async () => {
    const saved = await contentRepo.save(authoredContent());
    const first = await service.enqueue(saved.id, 7, false, 'auto');
    const before = await contentRepo.findOne({ where: { id: saved.id } });

    await service.persistStoryboardToContent(
      { ...first, attemptToken: null },
      renderPayload(first.requestPayload),
    );

    const after = await contentRepo.findOne({ where: { id: saved.id } });
    console.log(
      `[plain] updatedAt before=${before.updatedAt.toISOString()} after=${after.updatedAt.toISOString()} taskId=${first.id}`,
    );

    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.title).toBe('作者标题');
    expect(after.subtitle).toBe('作者摘要');
    expect(after.domain).toBe('language');
    expect(after.content.videoLesson).toEqual({ shots: [{ shot: '作者镜头' }] });
    expect(after.content.visualStory).toEqual({ scenes: [{ scene: '作者场景' }] });
    expect(after.content.renderedVisualStory.scenes[0].scene).toBe('渲染场景');
    expect(after.content.renderedVideoLesson).toEqual({ shots: [{ shot: '渲染镜头' }] });
    expect(after.content.generatedStoryboard).toBeTruthy();

    const second = await service.enqueue(saved.id, 7, false, 'auto');
    console.log(`[plain] second enqueue taskId=${second.id} (first=${first.id})`);
    expect(second.id).toBe(first.id);
    expect(await taskRepo.count({ where: { contentId: saved.id } })).toBe(1);
  });

  it('带 attemptToken 的围栏路径：updatedAt 同样不变且仍然命中复用', async () => {
    const saved = await contentRepo.save(authoredContent());
    const first = await service.enqueue(saved.id, 8, false, 'auto');
    const before = await contentRepo.findOne({ where: { id: saved.id } });

    await taskRepo.update(first.id, {
      status: 'processing',
      attemptToken: 'token-real-sql',
    } as any);

    await service.persistStoryboardToContent(
      { ...first, attemptToken: 'token-real-sql' },
      renderPayload(first.requestPayload),
    );

    const after = await contentRepo.findOne({ where: { id: saved.id } });
    console.log(
      `[fenced] updatedAt before=${before.updatedAt.toISOString()} after=${after.updatedAt.toISOString()}`,
    );

    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.content.visualStory).toEqual({ scenes: [{ scene: '作者场景' }] });
    expect(after.content.renderedVisualStory.scenes[0].scene).toBe('渲染场景');

    const second = await service.enqueue(saved.id, 8, false, 'auto');
    expect(second.id).toBe(first.id);
  });

  it('对照：不带 updatedAt 的 update 会被 TypeORM 推高，带上原值则保持不变', async () => {
    const saved = await contentRepo.save(authoredContent());
    const original = (await contentRepo.findOne({ where: { id: saved.id } })).updatedAt;

    await new Promise((resolve) => setTimeout(resolve, 1100));
    await contentRepo.update(saved.id, { subtitle: '改过摘要' } as any);
    const bumped = (await contentRepo.findOne({ where: { id: saved.id } })).updatedAt;
    console.log(
      `[control] original=${original.toISOString()} bumped=${bumped.toISOString()} delta=${bumped.getTime() - original.getTime()}ms`,
    );
    expect(bumped.getTime()).toBeGreaterThan(original.getTime());

    await new Promise((resolve) => setTimeout(resolve, 1100));
    await contentRepo.update(saved.id, { subtitle: '再改摘要', updatedAt: bumped } as any);
    const preserved = (await contentRepo.findOne({ where: { id: saved.id } })).updatedAt;
    expect(preserved.getTime()).toBe(bumped.getTime());
  });

  it('对照：作者修订（更新 title/content 且不带原 updatedAt）仍然让 key 变化并新建任务', async () => {
    const saved = await contentRepo.save(authoredContent());
    const first = await service.enqueue(saved.id, 9, false, 'auto');

    await contentRepo.update(saved.id, {
      content: {
        videoLesson: { shots: [{ shot: '作者改过的镜头' }] },
        visualStory: { scenes: [{ scene: '作者改过的场景' }] },
      },
    } as any);

    const second = await service.enqueue(saved.id, 9, false, 'auto');
    console.log(`[authored-edit] first=${first.id} second=${second.id}`);
    expect(second.id).not.toBe(first.id);
    expect(second.cacheKey).not.toBe(first.cacheKey);
  });
});
