import {
  BadRequestException,
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { EntityManager, Repository } from 'typeorm';
import type { QuickVideoContentGenerator } from './quick-video-task';
import { Content } from '../../database/entities/content.entity';
import {
  VideoGenerationTask,
  type VideoRenderEngine,
} from '../../database/entities/video-generation-task.entity';
import { suggestTemplateByDomain } from '../../animations/animation-templates';
import { getCoursePackCurriculumSeed } from './course-curriculum-fallback';
import { AiService } from '../ai/ai.service';
import { RemotionRenderService } from './remotion-render.service';
import { HyperframesRenderService } from './hyperframes-render.service';
import { DshBridgeService } from './dsh-bridge.service';
import { VideoGenerationAgentService } from './video-generation-agent.service';
import {
  VisualQaService,
  buildSceneTimeline,
  type SceneQaInput,
  type SceneTimelineEntry,
  type VisualQaVerdict,
} from './visual-qa.service';
import { VideoParamRepairService } from './video-param-repair.service';
import { AgentRemotionService } from './agent-remotion.service';
import {
  AudioJobError,
  AudioStackService,
  type AudioMixOutcome,
} from './audio-stack.service';
import {
  DETERMINISTIC_QA_VERSION,
  DeterministicGatesService,
  VideoDeterministicGateError,
  type DeterministicGatesEvidence,
} from './deterministic-gates.service';
import { buildFilmLevelCueSheet, type AudioCueSheet } from './video/audio-cue-sheet';
import { probeFilmTiming } from './video/film-timing';
import { filmCreditsPath, normalizeFilmCredits } from './video/film-credits';
import {
  buildRenderedContentView,
  RENDERED_VISUAL_STORY_KEY,
} from './video/derived-content-view';
import { SUBTITLE_HOLD_VERSION } from './video/subtitle-hold';
import {
  FINAL_OUTPUT_RESERVE_MS,
  VideoBudget,
  VideoDeadlineError,
  VideoStageError,
  blenderJobEstimateMs,
  engineBudgetEstimate,
  isDeadlineError,
  throwIfVideoAborted,
} from './video-reliability';
import {
  BLENDER_ENGINE,
  baseEngineOrderFor,
  normalizeRenderEngineValue,
  type RenderAttemptEngine,
} from './video/render-engines';
import {
  BlenderEligibilityPlanner,
  type BlenderPlannedScene,
  type BlenderScenePlan,
} from './video/blender-eligibility';
import { computeRenderMetrics, type RenderMetrics } from './video/render-metrics';
import {
  estimateBlenderCost,
  evaluateBlenderCostGate,
  resolveBlenderCostModel,
} from './video/blender-cost';
import {
  BlenderWorkerClient,
  BlenderWorkerError,
} from './video/blender-worker.client';
import {
  BLENDER_QUALITY_PRESETS,
  buildBlenderJob,
  blenderCacheSeed,
  resolveBlenderOutputSize,
  resolveBlenderQuality,
  resolveBlenderJobFrames,
  resolveBlenderRenderEngine,
  resolveBlenderSamples,
  verifyBlenderArtifact,
  type BlenderJobInput,
  type BlenderQuality,
} from './video/blender-job';
import { templateIdsForMotion, type BlenderTemplateId } from './video/blender-templates';
import { declaredAction3D, hasThreeMotionCue } from './video/scene-interaction';
import {
  DEFAULT_VISUAL_STYLE_ID,
  VISUAL_STYLES,
  VISUAL_STYLE_VERSION,
  normalizeVisualStyleId,
} from './video/visual-styles';
import { dropUnrenderableFigures } from './video/figure-gate';
import { dropInvalidEnsembles } from './video/ensemble-contract';
import { assertTopicSpecificScienceFacts, ScienceFactGateError } from './science-fact-guards';
import { isWorkerActive, markWorkerInactive, onWorkerActivated } from '../../common/instance-guard';
import { resolveRemotionProjectDir } from './remotion-paths';
import {
  resolveWhiteboardSourcePath,
  WHITEBOARD_RENDERER_VERSION,
  WHITEBOARD_TEMPLATE_ID,
} from './whiteboard';
import {
  ART_WHITEBOARD_RENDERER_VERSION,
  ART_WHITEBOARD_TEMPLATE_ID,
  ensureArtWhiteboardDemo,
} from './art-whiteboard-demo';
import {
  MATH_WHITEBOARD_TEMPLATE_ID,
  SCIENCE_WHITEBOARD_TEMPLATE_ID,
  TEACHING_WHITEBOARD_RENDERER_VERSION,
  ensureTeachingWhiteboards,
  narrationRewritten,
  stripNarrationBoundDeclarations,
} from './teaching-whiteboard';

// TopicVideo slides 模式：90 帧片头与首个 12 帧转场重叠。
const NATIVE_TOPIC_VIDEO_QA_TIMING = { startSec: 78 / 30, transitionSec: 12 / 30 };
// continuous 模式：45 帧电影化片头、硬切无转场。
const CONTINUOUS_TOPIC_VIDEO_QA_TIMING = { startSec: 45 / 30, transitionSec: 0 };

function topicVideoQaTiming(inputProps: Record<string, any> | undefined) {
  return inputProps?.renderMode === 'continuous'
    ? CONTINUOUS_TOPIC_VIDEO_QA_TIMING
    : NATIVE_TOPIC_VIDEO_QA_TIMING;
}

type ProviderStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'unknown';

type RemotionFailureKind = 'environment' | 'generated-code' | 'unknown';

class VideoQaGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoQaGateError';
  }
}

class VideoPreflightError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoPreflightError';
  }
}

class VideoAttemptSupersededError extends Error {
  constructor(taskId: number) {
    super(`video task ${taskId} attempt was superseded before cache publication`);
    this.name = 'VideoAttemptSupersededError';
  }
}

type PreparedVideoCacheFile = {
  tempPath: string;
  targetPath: string;
};

/**
 * 渲染器语法版本，参与缓存 key 计算。
 *
 * 为什么必须进 key：3D 舞台改的是"同一份分镜画出不同画面"。内容哈希不变时
 * 会命中 2D 时代的旧 MP4，用户点「重新生成」也拿不到新画面，等于改了没用。
 * 升版本号会让旧缓存整体失效一次，这是有意的：只有拿到新画面，版本才有意义。
 * 设成空串可临时回到"纯内容哈希"的行为。
 *
 * 版本历史：
 *   3d-v1  —— 三维舞台 + 世界层
 *   venue-v1 —— 场地改为配方数据；`riverside` 真的画出了河，`classroom` 可用了。
 *              现有 5 种场地里只有 riverside 的画面变了（多了一条水带），
 *              其余逐像素不变；但缓存 key 无法只失效一部分，所以整体升一版。
 *   venue-v2 —— 装饰摆位按"镜头真的看得到"重算：forest/night 从"一棵树都没有"
 *              改成两侧树簇，meadow/riverside 的树收进可拍范围，夜晚另配天空层。
 *              playground 逐字节未变（`Tree` 的 scale 默认 1），但同样整体升一版。
 *   prop-v1 —— 道具改为"按名字现画"（docs/lesson-video-prop-protocol.md），尺寸也从
 *              "统一 0.57 身高"改成"每个道具自己的比例"：苹果不再和桌子一样高。
 *              这一版**画面确实会变**（道具变小、指认幕构图随之变化），必须让旧缓存
 *              失效——否则同一节课里新旧两种苹果会同时存在。
 *   prop-v2 —— 明确角色动作优先于解释性画板；未登记骨架的动物使用自己的矢量
 *              演员舞台而非默认小熊骨架；蜗牛外观/缩壳状态使用确定性的本课素材；
 *              字幕改为完整字形分页、最多两行和高对比底板。旧缓存必须整体失效。
 *   prop-v4 —— 蜗牛壳生长/左右旋专用舞台、雨天背景和画板标签压图降级；
 *              只丢弃冲突标签，不再让一个坏标签废掉整张画板。旧缓存必须失效。
 *   prop-v6 —— 数轴支持倒退与到达强调，故事场景接入角色/道具元数据并使用有界布局；
 *              非白板课程也会换画面，因此旧缓存必须整体失效。
 *   prop-v7 —— 科学非白板场景使用学科概念卡，数学计数场景接入角色和语义文案；
 *              磁铁图示与数轴算式推断也发生变化，旧缓存必须整体失效。
 *   continuous-v1 —— 镜头制连续模式+主体真动+半透明字幕成为默认画面；
 *              不升版会命中旧幻灯片 MP4（鲨鱼一家线上实测），必须整体失效。
 */
const RENDERER_SCHEMA_VERSION = String(
  process.env.VIDEO_RENDERER_SCHEMA_VERSION ?? 'continuous-v1',
).trim();

/**
 * 声音栈版本，参与缓存 key 计算。
 *
 * 与渲染器版本同理：配乐/拟音映射、闪避参数、母带目标任何一项变了，同一份分镜
 * 出来的声音就不一样了，旧缓存必须失效。worker 的版本不进 key——它由产物根那台
 * 机器的运维状态决定，缓存命中与否不该取决于一次网络探测。
 */
const AUDIO_STACK_VERSION = 'audio-stack-v1';

/**
 * auto 模式下的默认引擎链由 `video/render-engines` 统一提供。
 * blender-3d 只接受显式请求，不进入默认链，避免把既有课程自动切到分钟级渲染。
 */

@Injectable()
export class LessonVideoQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LessonVideoQueueService.name);
  private queueTimer: NodeJS.Timeout | null = null;
  private workerBusy = false;
  private cleanupTick = 0;
  private lastInactiveWarnAt = 0;
  private readonly attemptSignals = new WeakMap<VideoGenerationTask, AbortController>();

  private readonly pollIntervalMs = this.toInt(
    process.env.VIDEO_TASK_POLL_INTERVAL_MS,
    3000,
    1000,
    20000,
  );
  private readonly providerPollIntervalMs = this.toInt(
    process.env.VIDEO_PROVIDER_POLL_MS,
    2500,
    500,
    20000,
  );
  private readonly providerPollMaxTimes = this.toInt(
    process.env.VIDEO_PROVIDER_POLL_MAX_TIMES,
    120,
    5,
    1000,
  );
  private readonly cacheTtlHours = this.toInt(process.env.VIDEO_CACHE_TTL_HOURS, 72, 1, 24 * 30);
  private readonly maxRetries = this.toInt(process.env.VIDEO_TASK_MAX_RETRIES, 2, 0, 5);
  /**
   * 单个出片任务的总预算。
   *
   * 单 worker 串行，一个任务占住 worker，后面排队的课全部干等。实测过最坏的一次：
   * 分镜 LLM 请求超时后三层各自重试（300s × 3 层 × 3 轮），任务卡在 8% 四十多分钟，
   * 期间队列完全不动、前端只看到"生成中"。
   *
   * 这一层不解决"为什么慢"，只保证"再慢也有上限"：超时的任务直接标 failed 交给
   * 用户手动重试，而不是标回 pending —— 底层的请求此刻仍在跑，立刻重新认领会变成
   * 同一任务两个并发渲染，互相覆盖输出文件。
   */
  private readonly taskDeadlineMs = this.toInt(
    process.env.VIDEO_TASK_DEADLINE_MS,
    30 * 60 * 1000,
    60 * 1000,
    90 * 60 * 1000,
  );
  private readonly providerRequestTimeoutMs = this.toInt(
    process.env.VIDEO_PROVIDER_REQUEST_TIMEOUT_MS,
    20000,
    1000,
    120000,
  );
  private readonly downloadTimeoutMs = this.toInt(
    process.env.VIDEO_PROVIDER_DOWNLOAD_TIMEOUT_MS,
    45000,
    1000,
    180000,
  );
  private readonly downloadMaxBytes =
    this.toInt(process.env.VIDEO_PROVIDER_DOWNLOAD_MAX_MB, 80, 5, 1024) * 1024 * 1024;
  private readonly allowHttpDownload = this.toBool(
    process.env.VIDEO_PROVIDER_ALLOW_HTTP_DOWNLOAD,
    false,
  );
  private readonly allowPrivateDownloadHosts = this.toBool(
    process.env.VIDEO_PROVIDER_ALLOW_PRIVATE_DOWNLOAD_HOSTS,
    false,
  );
  private readonly downloadHostAllowlist = this.parseCsv(
    process.env.VIDEO_PROVIDER_DOWNLOAD_HOST_ALLOWLIST,
  );
  private readonly createVideoUrlPaths = this.resolvePathList(
    'VIDEO_PROVIDER_CREATE_VIDEO_URL_PATHS',
    ['videoUrl', 'url', 'data.videoUrl', 'result.videoUrl'],
  );
  private readonly createTaskIdPaths = this.resolvePathList('VIDEO_PROVIDER_CREATE_TASK_ID_PATHS', [
    'taskId',
    'jobId',
    'id',
    'data.taskId',
    'data.id',
  ]);
  private readonly statusStatePaths = this.resolvePathList('VIDEO_PROVIDER_STATUS_STATE_PATHS', [
    'status',
    'state',
    'data.status',
    'result.status',
  ]);
  private readonly statusProgressPaths = this.resolvePathList(
    'VIDEO_PROVIDER_STATUS_PROGRESS_PATHS',
    ['progress', 'percent', 'data.progress', 'result.progress'],
  );
  private readonly statusErrorPaths = this.resolvePathList('VIDEO_PROVIDER_STATUS_ERROR_PATHS', [
    'error',
    'message',
    'data.error',
    'result.error',
  ]);
  private readonly statusVideoUrlPaths = this.resolvePathList(
    'VIDEO_PROVIDER_STATUS_VIDEO_URL_PATHS',
    [
      'videoUrl',
      'url',
      'downloadUrl',
      'data.videoUrl',
      'data.url',
      'result.videoUrl',
      'result.url',
    ],
  );
  private readonly extraProviderHeaders = this.parseHeaderMap(
    process.env.VIDEO_PROVIDER_EXTRA_HEADERS_JSON,
  );
  private readonly storageDir = path.join(process.cwd(), 'storage', 'lesson-videos');

  constructor(
    @InjectRepository(VideoGenerationTask)
    private readonly taskRepo: Repository<VideoGenerationTask>,
    @InjectRepository(Content)
    private readonly contentRepo: Repository<Content>,
    private readonly aiService: AiService,
    private readonly remotionRender: RemotionRenderService,
    private readonly hyperframesRender: HyperframesRenderService,
    private readonly dshBridge: DshBridgeService,
    @Optional()
    @Inject(VideoGenerationAgentService)
    private readonly videoGenerationAgent?: VideoGenerationAgentService,
    @Optional()
    private readonly visualQa?: VisualQaService,
    @Optional()
    private readonly paramRepair?: VideoParamRepairService,
    @Optional()
    private readonly agentRemotion?: AgentRemotionService,
    @Optional()
    private readonly audioStack?: AudioStackService,
    @Optional()
    private readonly deterministicGates?: DeterministicGatesService,
  ) {}

  onModuleInit() {
    this.queueTimer = setInterval(() => {
      void this.processQueue();
    }, this.pollIntervalMs);
    this.logger.log(`Lesson video queue started (tick=${this.pollIntervalMs}ms)`);
    this.logger.log(
      `Lesson video agent pipeline ${this.videoGenerationAgent ? 'enabled' : 'disabled'}`,
    );

    /**
     * 这两件事都**必须在拿到端口归属之后**才能做，不能直接在 OnModuleInit 里跑。
     *
     * OnModuleInit 发生在 `app.listen()` 之前。若本进程最终没抢到端口，那个
     * "复位僵尸 processing 任务"的 UPDATE 已经把另一个进程正在渲染的任务打回
     * pending 了 —— 一次失败的重启就让 attemptCount 白涨一格，渲染结果还可能
     * 被两边互相覆盖。而且定时器已经在跑，看着一切正常，只是永远不出片。
     */
    onWorkerActivated(() => {
      this.logger.log('本进程已持有端口，出片队列开始认领任务');
      // Reset orphaned 'processing' tasks left from a previous server crash/restart
      void this.resetOrphanedProcessingTasks();
      // Log environment diagnostics for video rendering
      void this.logEnvironmentDiagnostics();
    });
  }

  private quickVideoContentGenerator?: QuickVideoContentGenerator;

  registerQuickVideoContentGenerator(generator: QuickVideoContentGenerator): void {
    this.quickVideoContentGenerator = generator;
  }

  private async prepareQuickVideoContent(task: VideoGenerationTask): Promise<Record<string, any>> {
    const request = task.requestPayload?.__quickGenerate;
    if (!request) return task.requestPayload || {};
    if (!this.quickVideoContentGenerator) {
      throw new Error('Quick video content generator is not registered');
    }
    const content = await this.contentRepo.findOne({
      where: { id: task.contentId, childId: task.childId, source: 'quick_generate' },
    });
    if (!content || !['generating', 'published'].includes(content.status)) {
      throw new NotFoundException('Pending quick video content not found');
    }
    // Reuse the checkpoint if a second queued engine shares this content.
    const lesson = content.status === 'published'
      ? content.content
      : await this.quickVideoContentGenerator(request);
    this.throwIfAborted(task);
    const generated = {
      ...content,
      content: lesson,
      title: lesson.title || request.topic,
      domain: lesson.domain || content.domain,
      subtitle: lesson.summary || '',
      status: 'published',
    };
    const payload = this.ensureWhiteboardPayload(
      this.syncVideoPayloadFromWatchScene(this.buildPackPayloadFromContent(generated)),
    );
    const cacheKey = await this.computeCacheKey(generated, payload, task.renderEngine);
    this.throwIfAborted(task);
    // Publish content and checkpoint together, fenced against expired/retried attempts.
    await this.taskRepo.manager.transaction(async (manager) => {
      this.throwIfAborted(task);
      const claimed = await manager.createQueryBuilder()
        .update(VideoGenerationTask)
        .set({ requestPayload: payload, cacheKey })
        .where('id = :id AND childId = :childId AND attemptToken = :attemptToken AND status = :status', {
          id: task.id, childId: task.childId, attemptToken: task.attemptToken, status: 'processing',
        })
        .execute();
      if (!claimed.affected) throw new VideoAttemptSupersededError(task.id);
      this.throwIfAborted(task);
      await manager.update(Content, { id: content.id, childId: task.childId }, {
        content: lesson, title: generated.title, domain: generated.domain,
        subtitle: generated.subtitle, status: 'published',
      });
    });
    Object.assign(task, { requestPayload: payload, cacheKey });
    return payload;
  }

  private async resetOrphanedProcessingTasks(): Promise<void> {
    try {
      // 单 worker 不变量：init 时本进程还没开始渲染，任何 'processing' 行都是
      // 上一个进程被重启/杀死留下的僵尸。复活为 pending 从断点续跑（storyboard、
      // TTS、创作目录都有磁盘 checkpoint）。旧逻辑"只处理 >10min 且置 failed"：
      // 10min 内重启的任务永久卡死，>10min 的被判死不再重试——正是"重启后没法
      // 重新生成"的坑。顺带治愈被旧逻辑误判的 failed 行。
      const result = await this.taskRepo
        .createQueryBuilder()
        .update(VideoGenerationTask)
        .set({
          status: 'pending',
          stage: 'queued',
          attemptToken: null,
          progress: 0,
          errorMessage: null,
          errorCode: null,
        } as any)
        .where(
          "status = 'processing' OR (status = 'failed' AND errorMessage LIKE 'Server restarted during processing%')",
        )
        .execute();
      if (result.affected && result.affected > 0) {
        this.logger.warn(
          `Recovered ${result.affected} interrupted video task(s) to 'pending' for checkpoint resume`,
        );
      } else {
        this.logger.log('No interrupted video tasks to recover');
      }
    } catch (error: any) {
      this.logger.warn(`Failed to reset orphaned tasks: ${error?.message}`);
    }
  }

  private async logEnvironmentDiagnostics(): Promise<void> {
    const { exec, execFile } = await import('child_process');
    const checks: string[] = [];

    // Check FFmpeg
    const ffmpegCheck = await new Promise<string>((resolve) => {
      exec('ffmpeg -version', { timeout: 5000 }, (err, stdout) => {
        if (err) {
          resolve('NOT FOUND — install from https://ffmpeg.org/download.html');
        } else {
          const version = stdout.split('\n')[0]?.trim() || 'unknown version';
          resolve(`OK (${version})`);
        }
      });
    });
    checks.push(`FFmpeg: ${ffmpegCheck}`);

    // Check HyperFrames CLI
    const hyperframesCheck = await new Promise<string>((resolve) => {
      exec('npx hyperframes --version', { timeout: 10000 }, (err, stdout) => {
        if (err) {
          resolve('NOT FOUND — hyperframes CLI not available');
        } else {
          resolve(`OK (${stdout.trim().slice(0, 40)})`);
        }
      });
    });
    checks.push(`HyperFrames CLI: ${hyperframesCheck}`);

    // Check Remotion。渲染走 video-remotion 项目内的 CLI，不是 backend cwd 的
    // `npx remotion`；从 backend 目录执行 npx 永远找不到包，会把可用环境误报成缺失。
    const remotionDir = resolveRemotionProjectDir();
    const remotionCli = path.join(remotionDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    let remotionCliExists = true;
    try {
      await fs.access(remotionCli);
    } catch {
      remotionCliExists = false;
    }
    const remotionCheck = !remotionCliExists
      ? `NOT FOUND — ${remotionCli}`
      : await new Promise<string>((resolve) => {
          execFile(
            process.execPath,
            [remotionCli, '--version'],
            { timeout: 10000, cwd: remotionDir },
            (err, stdout) => {
              // remotion-cli 的 `--version` 打印版本后仍以退出码 1 结束，
              // 以 stdout 实际版本号为准，不能只看退出码。
              const versionLine = stdout
                .split('\n')
                .map((line) => line.trim())
                .find((line) => /^@remotion\/cli\s+\d+\.\d+\.\d+/.test(line));
              if (versionLine) {
                resolve(`OK (${versionLine.slice(0, 40)})`);
              } else if (err) {
                resolve(`NOT FOUND — ${remotionCli}`);
              } else {
                resolve(`OK (${stdout.trim().split('\n')[0].slice(0, 40)})`);
              }
            },
          );
        });
    checks.push(`Remotion CLI: ${remotionCheck}`);

    // Check storage directory
    const storageDir = path.join(process.cwd(), 'storage', 'lesson-videos');
    try {
      await fs.mkdir(storageDir, { recursive: true });
      await fs.access(storageDir);
      checks.push(`Storage dir: OK (${storageDir})`);
    } catch {
      checks.push(`Storage dir: NOT ACCESSIBLE (${storageDir})`);
    }

    // Check env config
    checks.push(`HYPERFRAMES_ENABLED=${process.env.HYPERFRAMES_ENABLED || '(default: true)'}`);
    checks.push(
      `HYPERFRAMES_CLI_COMMAND=${process.env.HYPERFRAMES_CLI_COMMAND || '(default: npx)'}`,
    );
    checks.push(`VIDEO_PROVIDER_BASE_URL=${process.env.VIDEO_PROVIDER_BASE_URL || '(not set)'}`);
    checks.push(
      `VIDEO_TASK_MAX_RETRIES=${this.maxRetries}, VIDEO_CACHE_TTL_HOURS=${this.cacheTtlHours}`,
    );

    this.logger.log(`[VideoDiagnostics] Environment check:\n  ${checks.join('\n  ')}`);
  }

  onModuleDestroy() {
    // 先放弃认领资格再停表：即便某个 tick 已经在跑，也不会在停机过程中再领新任务
    markWorkerInactive();
    if (this.queueTimer) {
      clearInterval(this.queueTimer);
      this.queueTimer = null;
    }
  }

  async enqueue(
    contentId: number,
    childId: number,
    force = false,
    renderEngine: VideoRenderEngine = 'auto',
    autoApprove = false,
    manager?: EntityManager,
  ): Promise<VideoGenerationTask> {
    const contentRepo = manager ? manager.getRepository(Content) : this.contentRepo;
    const taskRepo = manager ? manager.getRepository(VideoGenerationTask) : this.taskRepo;
    const content = await contentRepo.findOne({
      where: { id: contentId },
    });
    if (!content) throw new NotFoundException('Content not found');
    if (content.childId != null && content.childId !== childId) {
      throw new NotFoundException('Content not found');
    }

    const rawPayload = this.buildPackPayloadFromContent(content);
    const payload = rawPayload.__quickGenerate ? rawPayload : this.ensureWhiteboardPayload(
      this.syncVideoPayloadFromWatchScene(rawPayload),
    );
    const normalizedEngine = this.normalizeRenderEngine(renderEngine);
    const cacheKey = await this.computeCacheKey(content, payload, normalizedEngine);
    this.logger.log(
      `[enqueue] contentId=${contentId}, topic="${content.topic || ''}", title="${content.title || ''}", domain="${content.domain || ''}", engine=${normalizedEngine}, force=${force}`,
    );
    this.logger.debug(
      `[enqueue] payload summary: visualStory.scenes=${Array.isArray(payload?.visualStory?.scenes) ? payload.visualStory.scenes.length : 0}, videoLesson.shots=${Array.isArray(payload?.videoLesson?.shots) ? payload.videoLesson.shots.length : 0}, watchScene.scenes=${Array.isArray(payload?.watchScene?.scenes) ? payload.watchScene.scenes.length : 0}`,
    );
    if (!force && !manager) {
      const reusable = await this.findReusableTask(contentId, childId, cacheKey, normalizedEngine);
      if (reusable) {
        this.logger.log(
          `[enqueue] reusing existing task: taskId=${reusable.id}, status=${reusable.status}, progress=${reusable.progress}`,
        );
        return reusable;
      }
    }

    const task = taskRepo.create({
      uuid: randomUUID(),
      contentId,
      childId,
      provider: this.resolveProviderName(normalizedEngine),
      renderEngine: normalizedEngine,
      cacheKey,
      requestPayload: payload,
      status: 'pending',
      progress: 0,
      attemptCount: 0,
      // 家长主动发起的生成（如快速视频生成）可直接放行给孩子看，
      // 否则默认待审批（pending_approval），需家长在 child 端审批通过。
      approvalStatus: autoApprove ? 'approved' : 'pending_approval',
    });
    const saved = await taskRepo.save(task);
    this.logger.log(
      `Video task queued: taskId=${saved.id}, contentId=${contentId}, engine=${normalizedEngine}, cacheKey=${cacheKey.slice(0, 12)}...`,
    );
    return saved;
  }

  async getTask(contentId: number, taskId: number, childId: number): Promise<VideoGenerationTask> {
    const task = await this.taskRepo.findOne({
      where: { id: taskId, contentId, childId },
    });
    if (!task) throw new NotFoundException('Video task not found');
    return task;
  }

  async getLatestTask(contentId: number, childId: number): Promise<VideoGenerationTask | null> {
    return this.taskRepo.findOne({
      where: { contentId, childId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * 获取指定孩子的所有视频生成任务（按创建时间倒序）
   */
  async getTasksByChildId(childId: number, limit = 50, offset = 0): Promise<VideoGenerationTask[]> {
    return this.taskRepo.find({
      where: { childId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
  }

  /**
   * 查询所有 quick-generate 视频任务（按创建时间倒序）
   */
  async getQuickGenerateTasks(
    childId: number,
    limit = 50,
    offset = 0,
  ): Promise<Array<VideoGenerationTask & { title: string; topic: string; description: string }>> {
    const tasks = await this.taskRepo.find({
      where: { childId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
    if (!tasks.length) return tasks as any;
    const contents = await this.contentRepo.find({
      where: tasks.map((t) => ({ id: t.contentId })),
    });
    const byId = new Map(contents.map((c) => [c.id, c]));
    const text = (v: any) => (typeof v === 'string' ? v.trim() : '');
    return tasks.map((task) => {
      const content: any = byId.get(task.contentId);
      const payload: any = task.requestPayload || {};
      const req = payload.__quickGenerate || {};
      const topic = text(content?.topic) || text(req.topic) || text(payload.topic);
      const title = text(content?.title) || text(payload.title) || topic;
      const description =
        text(content?.subtitle) ||
        text(content?.content?.summary) ||
        text(content?.content?.description) ||
        text(payload.summary) ||
        text(payload.description) ||
        (topic && topic !== title ? topic : '');
      return Object.assign(task, { title, topic, description });
    });
  }

  /**
   * 出片耗时 p50/p75/p95、失败率、降级率与最近失败证据。
   * 只返回聚合值和失败摘要，不暴露其他孩子的请求内容。
   */
  async getRenderMetrics(days = 7): Promise<RenderMetrics> {
    const windowDays = Math.min(90, Math.max(1, Math.round(Number(days) || 7)));
    const tasks = await this.taskRepo.find({
      order: { createdAt: 'DESC' },
      take: 5000,
    });
    return computeRenderMetrics(tasks, { windowDays });
  }

  /**
   * 重试失败的任务：重置为 pending，清除错误信息，清除本地视频路径
   */
  async retryTask(taskId: number, childId: number, _force = true): Promise<VideoGenerationTask> {
    const task = await this.taskRepo.findOne({
      where: { id: taskId, childId },
    });
    if (!task) throw new NotFoundException('Video task not found');
    if (task.status !== 'failed') {
      throw new BadRequestException('Only failed tasks can be retried');
    }

    const existingPayload = task.requestPayload;
    /**
     * QA 判定"素材/代码层"缺陷（主体缺失、模板错误、版面问题）时，分镜本身
     * 就是错的：resume 同一份 storyboard 只会确定性复现同一个失败。这类重试
     * 必须重新创作分镜；其余失败（渲染超时、编码等）仍走断点续跑。
     */
    const verdict = (task.qaEvidence as any)?.verdict;
    const authoringBlockers = (Array.isArray(verdict?.issues) ? verdict.issues : []).filter(
      (issue: any) =>
        issue?.severity === 'blocker' &&
        (issue?.fixTarget === 'asset' || issue?.fixTarget === 'code'),
    );
    const canResume = task.errorCode !== 'qa_failed' || authoringBlockers.length === 0;
    if (!canResume && existingPayload && typeof existingPayload === 'object') {
      delete (existingPayload as Record<string, any>).__storyboard;
      delete (existingPayload as Record<string, any>).__storyboardQuality;
      this.logger.log(
        `Video task retry re-authors storyboard: taskId=${taskId}, authoringBlockers=${authoringBlockers.length}`,
      );
    }
    const hasPersistedStoryboard = canResume && Boolean(
      existingPayload?.__quickGenerate ||
      existingPayload?.__storyboard?.scenes?.length ||
      existingPayload?.visualStory?.scenes?.length ||
      existingPayload?.videoLesson?.shots?.length,
    );
    const content = hasPersistedStoryboard ? null : await this.contentRepo.findOne({
      where: { id: task.contentId },
    });
    if (!hasPersistedStoryboard && !content) throw new NotFoundException('Content not found');
    const payload = hasPersistedStoryboard
      ? existingPayload?.__quickGenerate ? existingPayload : this.ensureWhiteboardPayload(existingPayload)
      : this.ensureWhiteboardPayload(
        this.syncVideoPayloadFromWatchScene(this.buildPackPayloadFromContent(content)),
      );
    task.requestPayload = payload;
    task.cacheKey = hasPersistedStoryboard && task.cacheKey
      ? task.cacheKey
      : await this.computeCacheKey(
          content,
          payload,
          this.normalizeRenderEngine(task.renderEngine),
        );

    task.status = 'pending';
    task.stage = 'queued';
    task.progress = 0;
    task.errorMessage = null;
    task.errorCode = null;
    // Preserve attempt history; the next claim allocates a fresh budget and token.
    task.attemptToken = null;
    task.localVideoPath = null;
    task.sourceVideoUrl = null;
    task.providerTaskId = null;
    task.startedAt = null;
    task.completedAt = null;
    task.expiresAt = null;
    task.approvalStatus = 'pending_approval';
    task.rejectionReason = null;
    task.qaScore = null;
    task.qaPassed = null;
    task.qaRounds = 0;
    task.qaEvidence = null;
    task.actualEngine = null;
    await this.taskRepo.save(task);
    this.logger.log(`Video task retried: taskId=${taskId}, contentId=${task.contentId}`);
    return task;
  }

  async readVideoBuffer(task: VideoGenerationTask): Promise<Buffer> {
    if (task.status !== 'completed') {
      throw new NotFoundException('Video is not ready');
    }
    if (!task.localVideoPath) {
      throw new NotFoundException('Video file not found');
    }
    const resolvedPath = path.resolve(task.localVideoPath);
    return fs.readFile(resolvedPath);
  }

  private async updateTaskAttempt(
    task: VideoGenerationTask,
    patch: Record<string, any>,
  ): Promise<boolean> {
    if (!task.attemptToken) {
      const result = await this.taskRepo.update(task.id, patch);
      const updated = result?.affected !== 0;
      if (updated) Object.assign(task, patch);
      return updated;
    }
    const result = await this.taskRepo
      .createQueryBuilder()
      .update(VideoGenerationTask)
      .set(patch)
      .where('id = :id AND attemptToken = :attemptToken AND status = :status', {
        id: task.id,
        attemptToken: task.attemptToken,
        status: 'processing',
      })
      .execute();
    const updated = Boolean(result.affected);
    if (updated) Object.assign(task, patch);
    return updated;
  }

  private throwIfAborted(task: VideoGenerationTask): void {
    throwIfVideoAborted(this.attemptSignals.get(task)?.signal);
  }

  private logEvent(
    task: VideoGenerationTask,
    phase: string,
    fields: Record<string, unknown> = {},
  ): void {
    const startedAt = task.startedAt ? new Date(task.startedAt).getTime() : Date.now();
    this.logger.log(JSON.stringify({
      event: 'video_task',
      taskId: task.id,
      attemptToken: task.attemptToken || null,
      engine: task.renderEngine || null,
      phase,
      elapsedMs: Date.now() - startedAt,
      ...fields,
    }));
  }

  private videoErrorCode(error: any): string {
    if (isDeadlineError(error)) return 'deadline_exceeded';
    if (error instanceof VideoStageError) return error.code;
    if (
      error instanceof VideoQaGateError ||
      error instanceof ScienceFactGateError ||
      error instanceof VideoDeterministicGateError
    ) {
      return 'qa_failed';
    }
    if (error instanceof VideoPreflightError) {
      return 'preflight_failed';
    }
    if (error?.name === 'VideoPreflightError') return 'preflight_failed';
    return 'render_failed';
  }

  /**
   * 非归属进程的定时器会一直空转。限流后每 30 秒提示一次，让它"看得出来"，
   * 而不是静默到有人发现任务不动为止。
   */
  private warnWorkerInactive(): void {
    const now = Date.now();
    if (now - this.lastInactiveWarnAt < 30_000) return;
    this.lastInactiveWarnAt = now;
    this.logger.warn('本进程尚未取得端口归属，暂不认领出片任务（多实例启动的失败方应立即退出）');
  }

  private async processQueue(): Promise<void> {
    if (this.workerBusy) return;
    this.workerBusy = true;

    try {
      await this.processNextTask();
      this.cleanupTick += 1;
      if (this.cleanupTick % 120 === 0) {
        await this.maintainVideoCache();
      }
    } catch (error: any) {
      this.logger.warn(`Queue tick failed: ${error?.message || 'unknown'}`);
    } finally {
      this.workerBusy = false;
    }
  }

  private async processNextTask(): Promise<void> {
    /**
     * 身份闸门：只有绑定到 HTTP 端口的进程才有资格认领。
     *
     * 这一层是"定时器已经起来但本进程不该干活"的保险。定时器在 OnModuleInit
     * 里启动，而端口归属要等 listen 成功——中间这段窗口如果直接认领，抢端口
     * 失败的进程会先一步把任务标成 processing，然后带着任务一起消失。
     */
    if (!isWorkerActive()) {
      this.warnWorkerInactive();
      return;
    }

    //  newest-first：单 worker 串行渲染，家长/孩子正在预览的永远是最新生成的课。
    //  FIFO 会让新课排在十几分钟的旧积压后面（实测排队 5 分钟~1.5 小时），
    //  看起来像"点了预览才开始生成"。旧任务仍会在空闲时按新→旧补完。
    const pending = await this.taskRepo.findOne({
      where: { status: 'pending' },
      order: { createdAt: 'DESC' },
    });
    if (!pending) return;

    this.logger.log(
      `[processQueue] claiming taskId=${pending.id}, contentId=${pending.contentId}, engine=${pending.renderEngine}, attempt=${pending.attemptCount}`,
    );

    const attemptToken = randomUUID();
    const claimResult = await this.taskRepo
      .createQueryBuilder()
      .update(VideoGenerationTask)
      .set({
        status: 'processing',
        stage: 'storyboard',
        attemptToken,
        progress: 5,
        startedAt: new Date(),
        attemptCount: () => 'attemptCount + 1',
        qaScore: null,
        qaPassed: null,
        qaRounds: 0,
        qaEvidence: null,
        actualEngine: null,
      } as any)
      .where('id = :id AND status = :status', {
        id: pending.id,
        status: 'pending',
      })
      .execute();

    if (!claimResult.affected) {
      this.logger.warn(`[processQueue] taskId=${pending.id} claim failed (already taken)`);
      return;
    }

    const task = await this.taskRepo.findOne({ where: { id: pending.id } });
    if (!task) return;

    this.logger.log(`Video task processing: taskId=${task.id}, attempt=${task.attemptCount}`);

    try {
      const controller = new AbortController();
      this.attemptSignals.set(task, controller);
      const payload = task.requestPayload || {};
      this.logger.debug(
        `[processQueue] taskId=${task.id} payload: topic="${payload.topic || ''}", visualStory.scenes=${Array.isArray(payload?.visualStory?.scenes) ? payload.visualStory.scenes.length : 0}, videoLesson.shots=${Array.isArray(payload?.videoLesson?.shots) ? payload.videoLesson.shots.length : 0}`,
      );
      const { buffer: renderedBuffer, providerTaskId, sourceVideoUrl, audioStackApplied } =
        await this.withTaskDeadline((async () => {
          const preparedPayload = await this.prepareQuickVideoContent(task);
          this.throwIfAborted(task);
          return this.generateVideoBuffer(task, preparedPayload);
        })(), task, controller);
      this.throwIfAborted(task);
      // dynamic-remotion 已在自己的渲染路径里带着 cue 表跑过；其余引擎在这里补一次
      // 整片级声音栈与门禁，保证"任何引擎出的片"口径一致。
      const buffer = audioStackApplied
        ? renderedBuffer
        : await this.applyAudioStackAndGatesToBuffer(task, renderedBuffer);
      const stillOwnsAttempt = await this.updateTaskAttempt(task, {
        stage: 'finalizing',
        progress: 99,
      });
      if (!stillOwnsAttempt) throw new VideoAttemptSupersededError(task.id);
      const prepared = await this.prepareVideoToCache(task, buffer);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + this.cacheTtlHours * 3600 * 1000);
      const localPath = await this.publishPreparedVideo(task, prepared, {
        providerTaskId: providerTaskId || task.providerTaskId,
        sourceVideoUrl: sourceVideoUrl || task.sourceVideoUrl,
        completedAt: now,
        expiresAt,
      });
      this.logger.log(
        `Video task completed: taskId=${task.id}, size=${buffer.length} bytes, path=${localPath}, provider=${task.provider}`,
      );
    } catch (error: any) {
      this.attemptSignals.get(task)?.abort();
      // 超时和结构性质量失败不自动重排队：底层请求可能仍在跑，立即重领会造成
      // 同一任务两个并发渲染。交回给用户判定，重试会生成新的 attemptToken。
      const isDeadline = isDeadlineError(error);
      const isSuperseded = error instanceof VideoAttemptSupersededError;
      const isQaGateFailure = error instanceof VideoQaGateError;
      const isPreflightFailure = error instanceof VideoPreflightError;
      const isTerminalStageFailure =
        error instanceof VideoStageError &&
        (!error.retryable ||
          ['authoring_no_valid_candidate', 'authoring_timeout_with_candidate', 'authoring_failed', 'budget_exhausted', 'preflight_failed', 'qa_failed'].includes(error.code));
      const canRetry =
        !isDeadline &&
        !isSuperseded &&
        !isQaGateFailure &&
        !isPreflightFailure &&
        !isTerminalStageFailure &&
        (task.attemptCount || 0) <= this.maxRetries;
      const errorCode = this.videoErrorCode(error);
      await this.updateTaskAttempt(task, {
        status: canRetry ? 'pending' : 'failed',
        stage: canRetry ? 'queued' : 'failed',
        attemptToken: canRetry ? null : task.attemptToken,
        progress: 0,
        errorMessage: canRetry
          ? null
          : String(error?.message || 'video generation failed').slice(0, 500),
        errorCode: canRetry ? null : errorCode,
      } as any);
      this.logger.warn(
        `Video task ${canRetry ? 're-queued' : 'failed'}: taskId=${task.id}, attempt=${task.attemptCount}, maxRetries=${this.maxRetries}, errorCode=${errorCode}, message=${error?.message}`,
      );
      if (error?.stack) {
        this.logger.debug(
          `[processQueue] taskId=${task.id} error stack: ${String(error.stack).slice(0, 800)}`,
        );
      }
    }
  }

  /**
   * 给单个出片任务套总预算，超时抛出可识别的错误并取消当前尝试。
   * 底层 Promise 可能无法立即退出，但 attemptToken 会阻止它继续写回任务状态。
   */
  private async withTaskDeadline<T>(
    work: Promise<T>,
    task: VideoGenerationTask,
    controller: AbortController,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const budget = VideoBudget.fromTask(task, this.taskDeadlineMs);
    const remainingMs = budget.remainingMs();
    if (remainingMs <= 0) {
      controller.abort(new VideoDeadlineError(`video task ${task.id} deadline already exceeded`));
      throw new VideoDeadlineError(`video task ${task.id} deadline already exceeded`);
    }
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new VideoDeadlineError(
              `video task ${task.id} exceeded ${Math.round(this.taskDeadlineMs / 60000)}min deadline`,
            );
            controller.abort(err);
            reject(err);
          }, remainingMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async generateVideoBuffer(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<{
    buffer: Buffer;
    providerTaskId?: string | null;
    sourceVideoUrl?: string | null;
    audioStackApplied?: boolean;
  }> {
    // --- DSH fast path: skip the backend agent pipeline. The DSH headless
    // agent authors its own topic-specific storyboard, so running the backend
    // video-generator agent first would be a redundant (slow) double-LLM. ---
    if (this.normalizeRenderEngine(task.renderEngine) === 'dsh') {
      this.logger.log(
        '[generateVideoBuffer] taskId=' +
          task.id +
          ' engine=dsh: skipping agent pipeline, delegating to DSH',
      );
      return this.generateVideoBufferWithEngines(task, payload);
    }

    // --- 断点续跑：上一次尝试已把 storyboard 写回 requestPayload，重试跳过
    // 分镜阶段直接进渲染引擎（分镜 agent 是纯 LLM 开销，重跑没有新增信息）。 ---
    const persistedStoryboard = payload?.__storyboard;
    if (Array.isArray(persistedStoryboard?.scenes) && persistedStoryboard.scenes.length > 0) {
      this.logger.log(
        `[generateVideoBuffer] taskId=${task.id} resuming from persisted storyboard (${persistedStoryboard.scenes.length} scenes)`,
      );
      return this.generateVideoBufferWithEngines(task, payload);
    }

    // --- Course-pack fast path: 课程包 watch 步已带主题对齐的分镜场景（旁白、
    // 画面描述、动画模板齐全）时直接合成 storyboard 进渲染引擎。再跑一遍
    // video-generator agent 是双重 LLM：多花约 1 分钟，还可能把已对齐的课程内容改写跑偏。 ---
    const packStoryboard = this.buildStoryboardFromPackScenes(payload);
    if (packStoryboard) {
      this.logger.log(
        `[generateVideoBuffer] taskId=${task.id} course-pack scenes aligned (${packStoryboard.scenes.length} scenes), skipping storyboard agent`,
      );
      const enrichedPayload = this.enrichPayloadWithStoryboard(
        payload,
        packStoryboard,
        undefined,
        'course-pack',
      );
      return this.generateVideoBufferWithEngines(task, enrichedPayload);
    }

    // --- Agent-first path: use VideoGenerationAgentService when available ---
    if (this.videoGenerationAgent) {
      const topic = payload?.topic || '';
      if (topic) {
        this.logger.log(
          `[generateVideoBuffer] taskId=${task.id} using agent pipeline for topic="${topic}"`,
        );
        try {
          // Bump progress from 5 to 8 so the frontend knows the agent is running
          try {
            await this.updateTaskAttempt(task, { progress: 8, stage: 'storyboard' });
          } catch {}

          const agentResult = await this.videoGenerationAgent.generateViaAgent({
            topic,
            domain: payload?.domain,
            ageGroup: payload?.ageGroup,
            contentId: task.contentId,
            childId: task.childId,
            payload,
            signal: this.attemptSignals.get(task)?.signal,
            deadlineAt: this.storyboardDeadlineAt(task, payload),
          });

          this.logger.log(
            `[generateVideoBuffer] taskId=${task.id} agent completed: storyboard=${agentResult.storyboard ? 'yes' : 'no'}, qualityScore=${agentResult.qualityScore}, passed=${agentResult.qualityPassed}, toolCalls=${agentResult.toolCalls.length}, agentFiles=${agentResult.agentFiles.size}`,
          );

          // If the agent produced a storyboard, enrich the payload with it
          if (agentResult.storyboard) {
            const enrichedPayload = this.enrichPayloadWithStoryboard(
              payload,
              agentResult.storyboard,
              {
                passed: agentResult.qualityPassed,
                score: agentResult.qualityScore,
              },
              'agent',
            );
            // Attach agent-written files for dynamic-remotion to use
            if (agentResult.agentFiles.size > 0) {
              enrichedPayload.__agentFiles = Array.from(agentResult.agentFiles.entries()).map(
                ([name, content]) => ({ name, content }),
              );
            }
            // storyboard 断点：写回 requestPayload，重启/中断后的重试免跑分镜 agent
            try {
              await this.updateTaskAttempt(task, { requestPayload: enrichedPayload } as any);
            } catch {}
            // Fall through to render the enriched payload via existing engines
            return this.generateVideoBufferWithEngines(task, enrichedPayload);
          }
        } catch (error: any) {
          if (
            isDeadlineError(error) ||
            error instanceof VideoQaGateError ||
            error instanceof ScienceFactGateError ||
            error instanceof VideoPreflightError ||
            (error instanceof VideoStageError && !error.retryable)
          ) {
            throw error;
          }
          this.logger.warn(
            `[generateVideoBuffer] taskId=${task.id} agent pipeline failed, falling back: ${error?.message || 'unknown'}`,
          );
          // Fallback: use generateVideoData tool directly (no agent loop) to
          // produce a quick storyboard, then enrich payload for engine rendering
          try {
            const fallbackStoryboard = await this.videoGenerationAgent.generateFallbackStoryboard(
              topic,
              payload?.domain,
              payload?.ageGroup,
              this.attemptSignals.get(task)?.signal,
            );
            if (fallbackStoryboard) {
              this.logger.log(
                `[generateVideoBuffer] taskId=${task.id} fallback storyboard generated: ${fallbackStoryboard.scenes?.length || 0} scenes`,
              );
              const enrichedPayload = this.enrichPayloadWithStoryboard(
                payload,
                fallbackStoryboard,
                { passed: true, score: 70 },
                'fallback',
              );
              try {
                await this.updateTaskAttempt(task, { requestPayload: enrichedPayload } as any);
              } catch {}
              return this.generateVideoBufferWithEngines(task, enrichedPayload);
            }
          } catch (fallbackError: any) {
            if (
              isDeadlineError(fallbackError) ||
              fallbackError instanceof VideoQaGateError ||
              fallbackError instanceof ScienceFactGateError ||
              fallbackError instanceof VideoPreflightError
            ) {
              throw fallbackError;
            }
            this.logger.warn(
              `[generateVideoBuffer] taskId=${task.id} fallback storyboard also failed: ${fallbackError?.message || 'unknown'}`,
            );
          }
          // Fall through to legacy path
        }
      }
    }

    // --- Legacy path: direct engine rendering ---
    return this.generateVideoBufferWithEngines(task, payload);
  }

  /**
   * 分镜阶段的截止时间：任务截止 − 首选渲染引擎的预估 − 出片余量。
   * 与渲染前的 budget.assertRemaining 用同一套数字：分镜超过这个点结束，
   * 渲染一定会被预算检查拒掉（任务 912：分镜 28 分钟，只剩 115 秒）。
   */
  private storyboardDeadlineAt(task: VideoGenerationTask, payload: Record<string, any>): number {
    const budget = VideoBudget.fromTask(task, this.taskDeadlineMs);
    const firstEngine =
      this.resolveEngineOrder(this.normalizeRenderEngine(task.renderEngine), payload)[0] ?? 'dynamic-remotion';
    return budget.deadlineAt - engineBudgetEstimate(firstEngine) - FINAL_OUTPUT_RESERVE_MS;
  }

  /** Enrich the render payload with agent-generated storyboard data */
  private enrichPayloadWithStoryboard(
    payload: Record<string, any>,
    storyboard: any,
    quality?: { passed: boolean; score: number },
    /**
     * 分镜从哪来。QA 证据要它：课程包快路径、分镜代理、兜底分镜三条路的
     * 生成期校验完全不同，不知道来源就无法判断"分镜层的改动有没有生效"。
     * 不传时沿用 payload 里已有的值（QA 参数修复轮）。
     */
    source?: 'agent' | 'course-pack' | 'fallback',
  ): Record<string, any> {
    assertTopicSpecificScienceFacts(
      { scenes: Array.isArray(storyboard.scenes) ? storyboard.scenes : [] },
      storyboard.topic || payload.topic || '',
    );
    const scenes = Array.isArray(storyboard.scenes) ? storyboard.scenes : [];

    // 画板闸门：非法/贴出安全区的 figure 在进入预检前摘掉。
    // 分镜工具已经摘过一次；课程包与兜底分镜不走工具，这里兜住所有来源，
    // 否则预检会为一张画板把整片判死，而同幕的关系图/演出本可继续渲染。
    const droppedFigures = dropUnrenderableFigures(
      scenes,
      storyboard.visualTheme?.accentColor || payload.visualTheme?.accentColor,
    );
    if (droppedFigures.length) {
      this.logger.warn(
        `[enrichPayloadWithStoryboard] dropped ${droppedFigures.length} unrenderable figure(s): ` +
          droppedFigures
            .map((item) => `scene-${item.sceneIndex + 1}(${item.reason})`)
            .join(', '),
      );
    }

    // 群像闸门：count 与旁白数字绑定不成立就摘掉（画面退回单演员），不丢幕。
    // 与画板同一口径：工具、课程包、缓存分镜、兜底分镜进入渲染前都过这里。
    const droppedEnsembles = dropInvalidEnsembles(scenes, payload?.ageGroup);
    if (droppedEnsembles.length) {
      this.logger.warn(
        `[enrichPayloadWithStoryboard] dropped ${droppedEnsembles.length} invalid actor count(s): ` +
          droppedEnsembles
            .map((item) => `scene-${item.sceneIndex + 1}(${item.reasons.join(',')})`)
            .join(', '),
      );
    }

    const enriched = {
      ...payload,
      topic: payload.topic || storyboard.topic,
      __storyboard: storyboard,
      __storyboardQuality: quality || null,
      ...(source || payload.__storyboardSource
        ? { __storyboardSource: source || payload.__storyboardSource }
        : {}),
      visualStory: {
        scenes: scenes.map((scene: any) => ({
          scene: scene.title || `场景${scene.sequence}`,
          imagePrompt:
            scene.visualDescription || `${storyboard.topic}场景：${scene.title}，卡通教育风格`,
          narration: scene.narration || '',
          onScreenText: scene.onScreenText || scene.concept || '',
          durationSec: scene.durationSec || 6,
          animationTemplate: scene.animationTemplate?.id || undefined,
          animationParams: scene.animationTemplate?.params || {},
          ...(scene.performance ? { performance: scene.performance } : {}),
          ...(scene.interaction ? { interaction: scene.interaction } : {}),
          ...(scene.props ? { props: scene.props } : {}),
          ...(scene.figure ? { figure: scene.figure } : {}),
          ...(scene.sceneGraph ? { sceneGraph: scene.sceneGraph } : {}),
          ...(scene.beats ? { beats: scene.beats } : {}),
        })),
        style: storyboard.visualTheme?.mood || 'colorful-educational',
      },
      videoLesson: {
        title: storyboard.title || payload.title,
        durationSec: storyboard.totalDurationSec || 0,
        shots: scenes.map((scene: any) => ({
          shot: scene.title || `片段${scene.sequence}`,
          visualPrompt: scene.visualDescription || scene.visualPrompt || '',
          narration: scene.narration || '',
          caption: (scene.onScreenText || scene.title || '').slice(0, 12),
          durationSec: scene.durationSec || 6,
          animationTemplate: scene.animationTemplate?.id || undefined,
          animationParams: scene.animationTemplate?.params || {},
        })),
      },
    };
    return this.ensureWhiteboardPayload(enriched);
  }

  /** 课程包场景 → storyboard：字段映射与 enrichPayloadWithStoryboard 互逆，渲染层无感。 */
  private buildStoryboardFromPackScenes(payload: Record<string, any>): Record<string, any> | null {
    const topic = this.toText(payload?.topic);
    if (!topic) return null;

    const visualScenes = Array.isArray(payload?.visualStory?.scenes)
      ? payload.visualStory.scenes
      : [];
    const watchScenes = Array.isArray(payload?.watchScene?.scenes) ? payload.watchScene.scenes : [];
    const source = this.isVideoContentAligned(topic, visualScenes)
      ? visualScenes
      : this.isVideoContentAligned(topic, watchScenes)
        ? watchScenes
        : [];
    if (source.length === 0) return null;

    const capped = source.slice(0, 12);
    const scenes = capped.map((raw: any, index: number) => {
      const title = this.toText(raw?.scene || raw?.title, `场景${index + 1}`);
      const template = raw?.animationTemplate;
      return {
        id: `scene-${index + 1}`,
        sequence: index + 1,
        title,
        concept: this.toText(raw?.onScreenText, title),
        narration: this.toText(raw?.narration),
        onScreenText: this.toText(raw?.onScreenText),
        visualDescription: this.toText(
          raw?.imagePrompt || raw?.visualDescription || raw?.visualPrompt,
          `${topic}教学场景：${title}，卡通教育风格`,
        ),
        durationSec: this.toInt(raw?.durationSec, 12, 4, 30),
        transitionToNext: 'fade',
        emphasis: this.toText(
          raw?.emphasis,
          index === 0 ? 'intro' : index === capped.length - 1 ? 'summary' : 'core-concept',
        ),
        ...(template
          ? {
              animationTemplate:
                typeof template === 'string'
                  ? { id: template, params: raw?.animationParams || {} }
                  : template,
            }
          : {}),
        ...(raw?.beats ? { beats: raw.beats } : {}),
        ...(raw?.figure ? { figure: raw.figure } : {}),
        ...(raw?.sceneGraph ? { sceneGraph: raw.sceneGraph } : {}),
        // 动作意图必须原样带过去。这里曾经只透传 figure/sceneGraph，
        // 于是 LLM 在 visualStory 里写的 interaction 被静默丢弃，
        // 整片只能靠 deriveInteractionFromText 的正则从旁白里猜动作——
        // 猜得出是运气，猜不出就退回静态构图。prompt 教了、装配层也接了，
        // 中间这一环断了等于全都没接上。
        // performance 是同一类字段的新契约（一幕多动作），漏透传的后果一模一样。
        ...(raw?.performance ? { performance: raw.performance } : {}),
        ...(raw?.interaction ? { interaction: raw.interaction } : {}),
        // 道具声明同理：上面两行已经把"漏透传"这件事踩过两次。分镜在
        // visualStory.scenes 里写了 props，装配层也接了（resolveLessonPropArt），
        // 中间这一环不断，孩子手里的洒水壶才画得出来。
        ...(raw?.props ? { props: raw.props } : {}),
        // 音色角色也要透传：TTS 在后端合成，丢在这里就退回旁白音色。
        ...(raw?.voiceRole ? { voiceRole: raw.voiceRole } : {}),
      };
    });

    // 全程无旁白的场景序列交给 agent 路径补写，避免渲染出默片。
    if (!scenes.some((scene) => scene.narration)) return null;

    // “文字对齐”不等于“画面可渲染”。快速课程经常只给 imagePrompt/旁白，
    // 没有 figure/sceneGraph/performance/interaction/props；直接走快路径会把这些
    // 场景交给通用角色模板，出现“旁白讲蜗牛、画面只有小兔”的 blocker。
    // 快路径只接收已经声明视觉结构的分镜；缺结构的场景必须经过分镜代理补画，
    // 不能用一个更便宜的字符串映射冒充视觉编排。
    const missingVisualStructure = capped
      .map((raw: any, index: number) => ({
        index,
        title: this.toText(raw?.scene || raw?.title, `场景${index + 1}`),
        raw,
      }))
      .filter(({ raw }) => !this.hasExplicitPackVisualStructure(raw))
      .map(({ index, title }) => `${index + 1}:${title}`);
    if (missingVisualStructure.length > 0) {
      this.logger.warn(
        `[buildStoryboardFromPackScenes] topic="${topic}" 跳过快路径：` +
          `${missingVisualStructure.length}/${capped.length} 幕缺少显式视觉结构（${missingVisualStructure.join(', ')}）`,
      );
      return null;
    }

    return {
      title: this.toText(payload?.title, `${topic} 视频讲解`),
      topic,
      domain: this.toText(payload?.domain, 'science'),
      totalDurationSec: scenes.reduce((sum, scene) => sum + scene.durationSec, 0),
      sceneCount: scenes.length,
      scenes,
      visualTheme: { primaryPalette: 'colorful', accentColor: '#00B4D8', mood: 'playful' },
      narrativeArc: `${topic}：导入 → 讲解 → 小结`,
    };
  }

  /** 课程包是否已经明确声明了渲染器可消费的视觉结构，而非只有一句 imagePrompt。 */
  private hasExplicitPackVisualStructure(raw: Record<string, any>): boolean {
    const template =
      typeof raw?.animationTemplate === 'string'
        ? raw.animationTemplate
        : raw?.animationTemplate?.id || raw?.visual?.templateId;
    if (
      template === ART_WHITEBOARD_TEMPLATE_ID ||
      template === MATH_WHITEBOARD_TEMPLATE_ID ||
      template === SCIENCE_WHITEBOARD_TEMPLATE_ID ||
      raw?.sceneRole === 'art-explanation' ||
      raw?.sceneRole === 'math-whiteboard-explain' ||
      raw?.sceneRole === 'science-whiteboard-process'
    ) {
      return true;
    }
    const figureShapes = Array.isArray(raw?.figure?.shapes) ? raw.figure.shapes : [];
    const graphNodes = Array.isArray(raw?.sceneGraph?.nodes) ? raw.sceneGraph.nodes : [];
    const actions = Array.isArray(raw?.performance?.actions) ? raw.performance.actions : [];
    const actors = Array.isArray(raw?.interaction?.actors) ? raw.interaction.actors : [];
    const props = Array.isArray(raw?.props)
      ? raw.props.filter((prop: any) => prop && typeof prop === 'object' && prop.id && prop.label)
      : [];
    return (
      figureShapes.length > 0 ||
      graphNodes.length >= 2 ||
      actions.length > 0 ||
      actors.length > 0 ||
      props.length > 0
    );
  }

  /**
   * 把"真正到达渲染器的分镜"记回内容行，供课程详情展示。
   *
   * 只写派生键，且不推进 updatedAt：作者字段（videoLesson / visualStory / 标题等）与作者版本
   * 正是 cacheKey 的种子，出片链路自己的产物不能反过来改写它——否则每次生成都会让下一次入队
   * 算出新 key，已完成的任务永远复用不到自己。读者侧由 withRenderedContentView 取派生视图。
   */
  private async persistStoryboardToContent(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<void> {
    const contentId = Number(task.contentId);
    const view = buildRenderedContentView(payload);
    if (
      !Number.isFinite(contentId) ||
      contentId <= 0 ||
      payload?.__contentSource !== 'quick_generate' ||
      payload?.__contentType !== 'video_lesson' ||
      !view
    ) {
      return;
    }

    try {
      const content = await this.contentRepo.findOne({ where: { id: contentId } });
      if (!content) return;

      const raw =
        typeof content.content === 'string' ? this.tryParseJson(content.content) : content.content;
      const previous = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      const patch = {
        content: { ...previous, ...view },
        // 派生写回不是作者修订：显式带上原值，TypeORM 就不会自动把 updatedAt 推到当前时间。
        updatedAt: content.updatedAt,
      };
      if (task.attemptToken) {
        await this.contentRepo
          .createQueryBuilder()
          .update(Content)
          .set(patch)
          .where('id = :contentId', { contentId })
          .andWhere(
            'EXISTS (SELECT 1 FROM video_generation_tasks vt ' +
              'WHERE vt.id = :taskId AND vt.attemptToken = :attemptToken ' +
              'AND vt.status = :status)',
            { taskId: task.id, attemptToken: task.attemptToken, status: 'processing' },
          )
          .execute();
      } else {
        await this.contentRepo.update(contentId, patch);
      }
      this.logger.log(
        `[persistStoryboardToContent] contentId=${contentId}, scenes=${view[RENDERED_VISUAL_STORY_KEY]?.scenes?.length ?? 0}`,
      );
    } catch (error: any) {
      // A render checkpoint is still usable when course persistence fails. Keep
      // the failure visible instead of discarding an otherwise valid video.
      this.logger.warn(
        `[persistStoryboardToContent] contentId=${contentId} failed: ${error?.message || 'unknown'}`,
      );
    }
  }

  private async generateVideoBufferWithEngines(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<{
    buffer: Buffer;
    providerTaskId?: string | null;
    sourceVideoUrl?: string | null;
    /** 该引擎是否已经在自己的渲染路径里跑过声音栈与门禁（只有 dynamic-remotion） */
    audioStackApplied?: boolean;
  }> {
    payload = this.ensureWhiteboardPayload(this.ensureTopicAlignedVideoPayload(payload));
    await this.updateTaskAttempt(task, {
      stage: 'assets',
      progress: Math.max(8, task.progress || 0),
    });
    await this.persistStoryboardToContent(task, payload);
    const requestedEngine = this.normalizeRenderEngine(task.renderEngine);
    const engineOrder = this.resolveEngineOrder(requestedEngine, payload);
    const errors: string[] = [];
    let engineAttempts = 0;
    const budget = VideoBudget.fromTask(task, this.taskDeadlineMs);

    this.logger.log(
      `[generateVideoBuffer] taskId=${task.id}, requestedEngine=${requestedEngine}, engineOrder=[${engineOrder.join(',')}], topic="${payload?.topic || ''}"`,
    );

    for (const engine of engineOrder) {
      this.throwIfAborted(task);
      if (engine === 'agent-remotion' && !this.agentRemotion?.isAvailable) continue;
      if (engineAttempts >= 2) {
        throw new VideoStageError('render_failed', `fallback chain stopped after one fallback: ${errors.join(' | ')}`);
      }
      budget.assertRemaining(engineBudgetEstimate(engine) + FINAL_OUTPUT_RESERVE_MS, `engine ${engine}`);
      engineAttempts += 1;
      this.logEvent(task, 'engine_start', { engine, remainingMs: budget.remainingMs(), estimateMs: engineBudgetEstimate(engine) });
      this.logger.log(`[generateVideoBuffer] taskId=${task.id} trying engine: ${engine}`);
      await this.updateTaskAttempt(task, { stage: engine === 'agent-remotion' ? 'authoring' : 'rendering' });
      const engineStart = Date.now();
      try {
        if (engine === 'agent-remotion') {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName('agent-remotion'),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const buffer = await this.generateByAgentRemotion(task, payload);
          if (buffer) {
            this.logger.log(
              `[generateVideoBuffer] taskId=${task.id} engine=${engine} succeeded in ${Date.now() - engineStart}ms, size=${buffer.length}`,
            );
            return { buffer, providerTaskId: null, sourceVideoUrl: null };
          }
          errors.push('agent-remotion returned empty buffer');
          this.logger.warn(
            `[generateVideoBuffer] taskId=${task.id} engine=${engine} unavailable/empty after ${Date.now() - engineStart}ms, falling back`,
          );
          continue;
        }

        if (engine === 'dynamic-remotion') {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName('dynamic-remotion'),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const buffer = await this.generateByDynamicRemotion(task, payload);
          if (buffer) {
            this.logger.log(
              `[generateVideoBuffer] taskId=${task.id} engine=${engine} succeeded in ${Date.now() - engineStart}ms, size=${buffer.length}, dynamicRemotion=true`,
            );
            return { buffer, providerTaskId: null, sourceVideoUrl: null, audioStackApplied: true };
          }
          errors.push('dynamic-remotion returned empty buffer');
          this.logger.warn(
            `[generateVideoBuffer] taskId=${task.id} engine=${engine} returned empty buffer after ${Date.now() - engineStart}ms, dynamicRemotion=false`,
          );
          continue;
        }

        if (engine === 'hyperframes') {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName('hyperframes'),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const buffer = await this.generateByHyperframes(task, payload);
          if (buffer) {
            this.logger.log(
              `[generateVideoBuffer] taskId=${task.id} engine=${engine} succeeded in ${Date.now() - engineStart}ms, size=${buffer.length}`,
            );
            return { buffer, providerTaskId: null, sourceVideoUrl: null };
          }
          errors.push('hyperframes returned empty buffer');
          this.logger.warn(
            `[generateVideoBuffer] taskId=${task.id} engine=${engine} returned empty buffer after ${Date.now() - engineStart}ms`,
          );
          continue;
        }

        if (engine === 'dsh') {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName('dsh'),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const dshBuffer = await this.dshBridge.renderWithDsh(task, payload);
          if (dshBuffer) {
            this.logger.log(
              '[generateVideoBuffer] taskId=' +
                task.id +
                ' engine=' +
                engine +
                ' succeeded in ' +
                (Date.now() - engineStart) +
                'ms, size=' +
                dshBuffer.length,
            );
            return { buffer: dshBuffer, providerTaskId: null, sourceVideoUrl: null };
          }
          errors.push('dsh returned empty buffer');
          this.logger.warn(
            '[generateVideoBuffer] taskId=' +
              task.id +
              ' engine=' +
              engine +
              ' returned empty buffer, falling back',
          );
          continue;
        }

        if (engine === BLENDER_ENGINE) {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName(BLENDER_ENGINE),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const blenderBuffer = await this.generateByBlender3D(task, payload, budget);
          if (blenderBuffer) {
            this.logger.log(
              `[generateVideoBuffer] taskId=${task.id} engine=${engine} succeeded in ${Date.now() - engineStart}ms, size=${blenderBuffer.length}`,
            );
            return { buffer: blenderBuffer, providerTaskId: null, sourceVideoUrl: null };
          }
          throw new VideoStageError(
            'blender_render_failed',
            'blender-3d returned empty buffer',
            false,
          );
        }

        if (engine === 'remotion') {
          await this.updateTaskAttempt(task, {
            provider: this.resolveProviderName('remotion'),
            renderEngine: task.renderEngine || requestedEngine,
          } as any);
          const remotionBuffer = await this.generateByRemotion(task, payload);
          if (remotionBuffer) {
            this.logger.log(
              `[generateVideoBuffer] taskId=${task.id} engine=${engine} succeeded in ${Date.now() - engineStart}ms, size=${remotionBuffer.length}`,
            );
            return {
              buffer: remotionBuffer,
              providerTaskId: null,
              sourceVideoUrl: null,
            };
          }
          errors.push('remotion returned empty buffer');
          this.logger.warn(
            `[generateVideoBuffer] taskId=${task.id} engine=${engine} returned empty buffer after ${Date.now() - engineStart}ms`,
          );
          continue;
        }
      } catch (error: any) {
        this.logEvent(task, 'engine_failed', {
          engine,
          elapsedMs: Date.now() - engineStart,
          remainingMs: budget.remainingMs(),
          errorCode: this.videoErrorCode(error),
        });
        if (isDeadlineError(error)) throw error;
        // 显式 blender-3d 不进入通用后备链：失败就是失败，只有方法内部在
        // BLENDER_FALLBACK=remotion 时才会记录 degradedTo 并显式回退。
        if (requestedEngine === BLENDER_ENGINE) throw error;
        if (
          error instanceof VideoStageError &&
          (!error.retryable ||
            ['authoring_no_valid_candidate', 'authoring_timeout_with_candidate', 'authoring_failed', 'budget_exhausted', 'preflight_failed', 'qa_failed'].includes(error.code))
        ) {
          throw error;
        }
        if (
          error instanceof VideoQaGateError ||
          error instanceof ScienceFactGateError ||
          error instanceof VideoPreflightError
        ) {
          throw error;
        }
        const reason = `${engine}: ${error?.message || 'unknown'}`;
        errors.push(reason);
        this.logger.warn(
          `[generateVideoBuffer] taskId=${task.id} engine=${engine} failed after ${Date.now() - engineStart}ms: ${reason}`,
        );
      }
    }

    // 显式 blender-3d 的失败不能落进第三方或本地 2D 兜底：那会把"3D 渲染失败"
    // 伪装成一次成功出片。若配置了 BLENDER_FALLBACK=remotion，generateByBlender3D
    // 已在内部完成回退并记录 degradedTo。
    if (requestedEngine === BLENDER_ENGINE) {
      throw new VideoStageError(
        'render_failed',
        `blender-3d failed without fallback: ${errors.join(' | ') || 'unknown error'}`,
      );
    }

    // Keep previous fallback chain for compatibility.
    const thirdPartyEnabled = this.isThirdPartyEnabled() && engineAttempts < 2;
    if (thirdPartyEnabled) {
      budget.assertRemaining(engineBudgetEstimate('third-party') + FINAL_OUTPUT_RESERVE_MS, 'third-party');
      engineAttempts += 1;
      this.logger.log(`[generateVideoBuffer] taskId=${task.id} trying third-party provider`);
      try {
        await this.updateTaskAttempt(task, {
          provider: this.resolveProviderName('auto'),
        } as any);
        const thirdParty = await this.generateByThirdParty(task, payload);
        return thirdParty;
      } catch (error: any) {
        if (isDeadlineError(error)) throw error;
        if (
          error instanceof VideoStageError &&
          (!error.retryable ||
            ['authoring_no_valid_candidate', 'authoring_timeout_with_candidate', 'authoring_failed', 'budget_exhausted', 'preflight_failed', 'qa_failed'].includes(error.code))
        ) {
          throw error;
        }
        const reason = `third-party: ${error?.message || 'unknown'}`;
        errors.push(reason);
        this.logger.warn(`Third-party video generation failed: ${reason}`);
      }
    }

    if (engineAttempts >= 2) {
      throw new VideoStageError('render_failed', `all allowed engines failed: ${errors.join(' | ')}`);
    }
    budget.assertRemaining(5 * 60 * 1000, 'local fallback');
    engineAttempts += 1;
    this.logEvent(task, 'engine_start', { engine: 'local-fallback', remainingMs: budget.remainingMs() });
    this.logger.log(`[generateVideoBuffer] taskId=${task.id} trying local fallback`);
    const localBuffer = await this.aiService.renderTeachingVideoFromPack(payload);
    if (localBuffer) {
      await this.updateTaskAttempt(task, {
        provider: this.resolveProviderName('auto'),
      } as any);
      this.logger.log(
        `[generateVideoBuffer] taskId=${task.id} local fallback succeeded, size=${localBuffer.length}`,
      );
      return {
        buffer: localBuffer,
        providerTaskId: task.providerTaskId,
        sourceVideoUrl: null,
      };
    }

    this.logger.error(
      `[generateVideoBuffer] taskId=${task.id} ALL engines failed: [${errors.join(' | ')}]`,
    );
    throw new Error(`TEACHING_VIDEO_UNAVAILABLE: ${errors.join(' | ') || 'all engines failed'}`);
  }

  private async generateByHyperframes(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<Buffer | null> {
    const topic = payload?.topic || '';
    if (!topic) {
      this.logger.warn(`[generateByHyperframes] taskId=${task.id} skipped: no topic in payload`);
      return null;
    }
    this.logger.log(
      `[generateByHyperframes] taskId=${task.id} starting render, topic="${topic}", domain="${payload?.domain || 'unknown'}"`,
    );
    return this.hyperframesRender.renderLessonVideo(
      task,
      payload,
      async (percent: number) => {
        try {
          await this.updateTaskAttempt(task, {
            progress: Math.max(10, Math.min(95, percent)),
          });
        } catch {}
      },
      this.attemptSignals.get(task)?.signal,
    );
  }

  private attemptOutputPath(task: VideoGenerationTask, suffix: string): string {
    const attempt = task.attemptToken || `${task.id}-${task.attemptCount || 0}`;
    return path.join(this.storageDir, `${task.cacheKey}-${attempt}-${suffix}`);
  }

  private assertRemainingBudget(task: VideoGenerationTask): void {
    const startedAt = task.startedAt ? new Date(task.startedAt).getTime() : Date.now();
    const remainingMs = this.taskDeadlineMs - (Date.now() - startedAt);
    const minimumMs = this.toInt(
      process.env.VIDEO_QA_REPAIR_MIN_BUDGET_MS,
      2 * 60 * 1000,
      30 * 1000,
      this.taskDeadlineMs,
    );
    if (remainingMs < minimumMs) {
      throw new VideoQaGateError(
        `insufficient budget for QA repair: remaining=${Math.max(0, Math.round(remainingMs / 1000))}s required=${Math.round(minimumMs / 1000)}s`,
      );
    }
  }

  /**
   * 修复轮采纳：LLM 复述同一个问题必然换措辞，按 issue 文本认"新 blocker"
   * 会把真实减少 blocker 的修法当成回退丢掉（58 号 blocker 9→7、分数 56→61，
   * 仅因措辞不同被弃）。以幕为单位比较 blocker 数量：任一幕变多才拒绝，
   * 总分不降即采纳。
   */
  private shouldAdoptRepair(original: VisualQaVerdict, repaired: VisualQaVerdict): boolean {
    if (repaired.passed && !original.passed) return true;
    if (repaired.score < original.score) return false;
    return this.blockerGainedScenes(original, repaired).length === 0;
  }

  private blockerGainedScenes(original: VisualQaVerdict, repaired: VisualQaVerdict): string[] {
    const count = (verdict: VisualQaVerdict) => {
      const counts = new Map<string, number>();
      for (const issue of verdict.issues) {
        if (issue.severity !== 'blocker') continue;
        counts.set(issue.sceneId, (counts.get(issue.sceneId) || 0) + 1);
      }
      return counts;
    };
    const before = count(original);
    const after = count(repaired);
    const gained: string[] = [];
    for (const [sceneId, n] of after) {
      if (n > (before.get(sceneId) || 0)) {
        gained.push(`${sceneId}:${before.get(sceneId) || 0}→${n}`);
      }
    }
    return gained;
  }

  private qaGateMode(): 'off' | 'warn' | 'block' {
    const mode = String(process.env.VIDEO_QA_GATE || 'block')
      .trim()
      .toLowerCase();
    return mode === 'off' || mode === 'warn' ? mode : 'block';
  }

  private isQaVerdictAccepted(verdict: VisualQaVerdict | null, engine: string): boolean {
    return verdict?.passed === true && (
      engine !== 'agent-remotion' || !verdict.issues.some((issue) => issue.severity === 'major')
    );
  }

  private enforceQaGate(verdict: VisualQaVerdict | null, engine: string): void {
    const mode = this.qaGateMode();
    if (mode === 'off') return;
    if (!verdict) {
      throw new VideoQaGateError(`${engine} QA returned no verdict`);
    }
    if (!this.isQaVerdictAccepted(verdict, engine)) {
      const majorCount = engine === 'agent-remotion'
        ? verdict.issues.filter((issue) => issue.severity === 'major').length
        : 0;
      const message = `${engine} QA failed: score=${verdict.score}, issues=${verdict.issues.length}${majorCount ? `, majors=${majorCount}` : ''}`;
      if (mode === 'block') throw new VideoQaGateError(message);
      this.logger.warn(`[QA gate warn] ${message}`);
    }
  }

  /**
   * dynamic 路径的契约证据（方案 §9.1）。装配期已经把每幕的契约核对与仲裁决定
   * 写进 scene.contract；这里汇总进 qaEvidence，QA 不通过时能分清是哪一层：
   * 没写契约、写了被丢、模板让位，还是道具画不出来落成了占位件/几何降级。
   */
  private collectContractEvidence(
    manifest: any,
    verdict?: any,
    payload?: Record<string, any>,
  ): {
    storyboardSource: string;
    contractCoverage: Array<{
      scene: string;
      declared: boolean;
      problems: Array<{ code?: string; detail?: string }>;
      hints: string[];
    }>;
    arbitration: Array<{ scene: string; template: string; decision: string; reason?: string; origin?: string }>;
    degradations: string[];
    generation: Array<{
      scene: string;
      subjectGaps?: string[];
      templateDropped?: string[];
      figureDropped?: string[];
      actorCountDropped?: string[];
      droppedActions?: string[];
    }>;
    blockerLayers: Array<{ scene: string; issue: string; candidateLayers: string[] }>;
  } {
    const scenes: any[] = Array.isArray(manifest?.props?.scenes) ? manifest.props.scenes : [];
    const contractCoverage: Array<{
      scene: string;
      declared: boolean;
      problems: Array<{ code?: string; detail?: string }>;
      hints: string[];
    }> = [];
    const arbitration: Array<{ scene: string; template: string; decision: string; reason?: string }> = [];
    const degradations: string[] = [];
    const generation: Array<{
      scene: string;
      subjectGaps?: string[];
      templateDropped?: string[];
      figureDropped?: string[];
      actorCountDropped?: string[];
      droppedActions?: string[];
    }> = [];
    /** 每幕命中了哪些层的信号：blocker 的候选归因，由证据决定，不解析 QA 文本 */
    const layersByScene = new Map<string, Set<string>>();
    const mark = (sceneId: string, layer: string) => {
      const set = layersByScene.get(sceneId) ?? new Set<string>();
      set.add(layer);
      layersByScene.set(sceneId, set);
    };
    const declaredOnly = new Set<string>();
    scenes.forEach((scene, index) => {
      const sceneId = `scene-${index + 1}`;
      const label = `${sceneId}:${this.safeString(scene?.title).slice(0, 12)}`;
      const contract = scene?.contract;
      contractCoverage.push({
        scene: label,
        declared: !!contract,
        problems: Array.isArray(contract?.problems) ? contract.problems : [],
        hints: Array.isArray(contract?.hints) ? contract.hints : [],
      });
      if (Array.isArray(contract?.problems) && contract.problems.length) mark(sceneId, 'contract');
      if (contract?.arbitration) {
        arbitration.push({ scene: label, ...contract.arbitration });
        const reason = this.safeString(contract.arbitration.reason);
        if (contract.arbitration.origin === 'payload-index') {
          // 模板不是本幕分镜写的，是按序号从课程包借来的：分镜与课程包幕数不同时会错位
          mark(sceneId, 'template-misaligned');
        } else if (contract.arbitration.decision === 'yield' && !/already has an action performance/.test(reason)) {
          // 演出接管不算模板层问题：画面由演出负责，blocker 归渲染层
          mark(sceneId, 'template');
        }
      }
      // §6.4 的几何降级（找不到空腔、尖端不够、几何缺失）必须逐幕带出去，
      // 否则 QA 低分时只剩"分数低"，分不清是模型没写还是画不出来。
      for (const entry of Array.isArray(contract?.degradations) ? contract.degradations : []) {
        if (typeof entry === 'string' && entry) {
          degradations.push(`${label}:${entry}`);
          mark(sceneId, 'contract');
        }
      }
      for (const prop of Array.isArray(scene?.props) ? scene.props : []) {
        if (prop?.art?.source === 'placeholder') {
          degradations.push(`prop:placeholder:${this.safeString(prop.label || prop.id)}`);
          mark(sceneId, 'asset');
        }
      }
      const notes = scene?.generationNotes;
      if (notes && typeof notes === 'object') {
        const entry = {
          scene: label,
          ...(Array.isArray(notes.subjectGaps) && notes.subjectGaps.length
            ? { subjectGaps: notes.subjectGaps }
            : {}),
          ...(Array.isArray(notes.templateDropped) && notes.templateDropped.length
            ? { templateDropped: notes.templateDropped }
            : {}),
          ...(Array.isArray(notes.figureDropped) && notes.figureDropped.length
            ? { figureDropped: notes.figureDropped }
            : {}),
          ...(Array.isArray(notes.actorCountDropped) && notes.actorCountDropped.length
            ? { actorCountDropped: notes.actorCountDropped }
            : {}),
          ...(Array.isArray(notes.droppedActions) && notes.droppedActions.length
            ? { droppedActions: notes.droppedActions }
            : {}),
        };
        if (Object.keys(entry).length > 1) {
          generation.push(entry);
          mark(sceneId, 'storyboard');
        }
      }
      // 分镜声明了要画的东西（道具/演出），上游却没有任何信号：画面缺了就是渲染/素材层没兑现
      const declaredSomething =
        (Array.isArray(scene?.props) && scene.props.length > 0) || !!scene?.interaction;
      if (declaredSomething && !layersByScene.has(sceneId)) declaredOnly.add(sceneId);
    });
    const blockerLayers: Array<{ scene: string; issue: string; candidateLayers: string[] }> = [];
    for (const perScene of Array.isArray(verdict?.perScene) ? verdict.perScene : []) {
      const sceneId = this.safeString(perScene?.sceneId);
      for (const issue of Array.isArray(perScene?.issues) ? perScene.issues : []) {
        if (issue?.severity !== 'blocker') continue;
        blockerLayers.push({
          scene: sceneId,
          issue: this.safeString(issue.issue).slice(0, 120),
          // 没有任何证据信号：声明齐全 → render（声明了但没画出来）；否则 unexplained，留给人看
          candidateLayers: [
            ...(layersByScene.get(sceneId) ??
              new Set([declaredOnly.has(sceneId) ? 'render' : 'unexplained'])),
          ],
        });
      }
    }
    return {
      storyboardSource: this.safeString(payload?.__storyboardSource) || 'unknown',
      contractCoverage,
      arbitration,
      degradations,
      generation,
      blockerLayers,
    };
  }

  private safeString(value: unknown): string {
    return typeof value === 'string' ? value : '';
  }

  private async generateByDynamicRemotion(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<Buffer | null> {
    const topic = payload?.topic || '';
    const storyboard = payload?.__storyboard;
    const quality = payload?.__storyboardQuality;

    if (!this.videoGenerationAgent) {
      this.logger.warn(
        `[generateByDynamicRemotion] taskId=${task.id} skipped: videoGenerationAgent unavailable`,
      );
      return null;
    }
    if (!topic || !storyboard) {
      this.logger.warn(
        `[generateByDynamicRemotion] taskId=${task.id} skipped: missing topic or storyboard`,
      );
      return null;
    }
    if (quality && quality.passed === false && Number(quality.score || 0) < 70) {
      this.logger.warn(
        `[generateByDynamicRemotion] taskId=${task.id} skipped: storyboard quality not passed score=${quality.score}`,
      );
      return null;
    }

    const preflightErrors = this.videoGenerationAgent.preflightStoryboard(storyboard, payload);
    if (preflightErrors.length > 0) {
      throw new VideoPreflightError(
        `dynamic-remotion preflight failed: ${preflightErrors.slice(0, 4).join(' | ')}`,
      );
    }
    // 模板与场景/主题不符只让那一幕不用该模板（渲染仲裁负责），这里留诊断日志
    const templateYields = this.videoGenerationAgent.auditNativeTemplateFit?.(storyboard, payload) || [];
    if (templateYields.length > 0) {
      this.logger.log(
        `[generateByDynamicRemotion] taskId=${task.id} native templates yielding: ${templateYields.join(' | ')}`,
      );
    }

    this.logger.log(
      `[generateByDynamicRemotion] taskId=${task.id} generating dynamic Remotion composition, topic="${topic}", domain="${payload?.domain || 'unknown'}"`,
    );

    // Reconstruct agent files Map from enriched payload
    const agentFilesEntries: Array<{ name: string; content: string }> = payload?.__agentFiles || [];
    const agentFiles = new Map<string, string>(
      agentFilesEntries.map((entry) => [entry.name, entry.content]),
    );

    const manifest = await this.videoGenerationAgent.generateRemotionComposition(
      storyboard,
      payload,
      agentFiles,
    );
    let activeManifest = manifest;
    const outputPath = this.attemptOutputPath(task, 'dynamic-remotion.mp4');
    await fs.mkdir(this.storageDir, { recursive: true });

    const onProgress = async (percent: number) => {
      try {
        await this.updateTaskAttempt(task, {
          progress: Math.max(10, Math.min(95, percent)),
        });
      } catch {}
    };

    let sceneTimeline: SceneTimelineEntry[] | undefined;
    let cueSheet: AudioCueSheet | undefined;
    try {
      const rendered = await this.remotionRender.renderGeneratedComposition(
        task,
        manifest,
        outputPath,
        onProgress,
        this.attemptSignals.get(task)?.signal,
      );
      sceneTimeline = rendered.timeline;
      cueSheet = rendered.cueSheet;
    } catch (error: any) {
      const failureKind = this.classifyRemotionFailure(error);
      this.logger.warn(
        `[generateByDynamicRemotion] taskId=${task.id} render failed kind=${failureKind}: ${error?.message || 'unknown'}`,
      );

      // 内置模板是唯一渲染路径，画面代码不由 LLM 产出，因此「让 AI 重写 TSX」
      // 既不会改变产物、又会多花一轮模型调用。这里改为用同一模板重建一次清单
      // 再渲染，用来吸收 bundle/缓存类的偶发失败。
      const canRetry = failureKind !== 'environment';
      if (!canRetry) {
        throw error;
      }

      this.logger.log(
        `[generateByDynamicRemotion] taskId=${task.id} retrying with rebuilt manifest`,
      );
      const rebuiltManifest = await this.videoGenerationAgent.generateRemotionComposition(
        storyboard,
        payload,
      );
      const rebuilt = await this.remotionRender.renderGeneratedComposition(
        task,
        rebuiltManifest,
        outputPath,
        onProgress,
        this.attemptSignals.get(task)?.signal,
      );
      sceneTimeline = rebuilt.timeline;
      cueSheet = rebuilt.cueSheet;
      this.logger.log(`[generateByDynamicRemotion] taskId=${task.id} rebuild retry succeeded`);
    }

    try {
      await this.updateTaskAttempt(task, { actualEngine: 'dynamic-remotion' });
    } catch {}

    // 视觉验收：抽帧送 vision 评审；不达标做 ≤1 轮参数修复重渲。
    // 默认拦截未达标成片；显式 VIDEO_QA_GATE=warn 才保留仅记录后放行。
    if (this.visualQa?.isConfigured && this.qaGateMode() !== 'off') {
      await this.updateTaskAttempt(task, { stage: 'qa' });
      const ageGroup = payload?.ageGroup === '3-4' ? '3-4' : '5-6';
      try {
        let activeStoryboard = storyboard;
        let qaRounds = 0;
        let verdict = await this.reviewRenderedVideo(
          task,
          payload,
          activeStoryboard,
          outputPath,
          0,
          sceneTimeline,
        );
        if (verdict && !verdict.passed && this.paramRepair) {
          this.assertRemainingBudget(task);
          try {
            await this.updateTaskAttempt(task, { stage: 'repair' });
            const repaired = await this.paramRepair.repair(activeStoryboard, verdict, ageGroup);
            if (repaired) {
              qaRounds = 1;
              const repairedStoryboard = { ...activeStoryboard, scenes: repaired.scenes };
              const repairedPayload = this.enrichPayloadWithStoryboard(payload, repairedStoryboard, {
                passed: false,
                score: verdict.score,
              });
              this.logger.log(
                `[generateByDynamicRemotion] taskId=${task.id} QA score=${verdict.score} not passed, param-repair round 1 re-render`,
              );
              const repairedManifest = await this.videoGenerationAgent.generateRemotionComposition(
                repairedStoryboard,
                repairedPayload,
                agentFiles,
              );
              const repairedOutputPath = this.attemptOutputPath(
                task,
                'dynamic-remotion-repaired.mp4',
              );
              const repairedRender = await this.remotionRender.renderGeneratedComposition(
                task,
                repairedManifest,
                repairedOutputPath,
                onProgress,
                this.attemptSignals.get(task)?.signal,
              );
              const repairedTimeline = repairedRender.timeline;
              const repairedVerdict = await this.reviewRenderedVideo(
                task,
                repairedPayload,
                repairedStoryboard,
                repairedOutputPath,
                1,
                repairedTimeline,
              );
              if (repairedVerdict && this.shouldAdoptRepair(verdict, repairedVerdict)) {
                await fs.rm(outputPath, { force: true });
                await fs.rename(repairedOutputPath, outputPath);
                activeStoryboard = repairedStoryboard;
                activeManifest = repairedManifest;
                sceneTimeline = repairedTimeline;
                // cue 表必须跟着被采纳的那份成片走：修复轮重定时过拍与锚点。
                cueSheet = repairedRender.cueSheet;
                verdict = repairedVerdict;
                await this.updateTaskAttempt(task, { requestPayload: repairedPayload } as any);
                await this.persistStoryboardToContent(task, repairedPayload);
                this.logger.log(
                  `[generateByDynamicRemotion] taskId=${task.id} adopted repaired QA score=${verdict.score}`,
                );
              } else {
                await fs.rm(repairedOutputPath, { force: true });
                const gained = repairedVerdict
                  ? this.blockerGainedScenes(verdict, repairedVerdict)
                  : [];
                this.logger.warn(
                  `[generateByDynamicRemotion] taskId=${task.id} discarded repaired candidate score=${repairedVerdict?.score ?? 'unknown'} original=${verdict.score} blockersGained=[${gained.join(', ') || '-'}]`,
                );
              }
            }
          } catch (repairError: any) {
            // 取消/超时不是"修复失败"，必须原样上抛让任务停下
            if (isDeadlineError(repairError) || repairError instanceof VideoStageError) {
              throw repairError;
            }
            // 修复候选的失败不能连累原片：re-enrich 的科学事实闸门、重渲、复审
            // 任何一步出错，都退回"原片 + 原 verdict"由门禁裁决。
            await fs.rm(this.attemptOutputPath(task, 'dynamic-remotion-repaired.mp4'), { force: true });
            this.logger.warn(
              `[generateByDynamicRemotion] taskId=${task.id} repair round skipped (original verdict stands): ${repairError?.message || repairError}`,
            );
          }
        }
        if (verdict) {
          await this.updateTaskAttempt(task, {
            qaScore: verdict.score,
            qaPassed: verdict.passed,
            qaRounds,
            qaEvidence: {
              verdict,
              ...this.collectContractEvidence(activeManifest, verdict, payload),
            },
          });
        }
        this.enforceQaGate(verdict, 'dynamic-remotion');
      } catch (error: any) {
        if (
          error instanceof VideoQaGateError ||
          error instanceof ScienceFactGateError ||
          this.qaGateMode() === 'block'
        ) {
          if (error instanceof ScienceFactGateError) throw error;
          throw error instanceof VideoQaGateError
            ? error
            : new VideoQaGateError(
                `dynamic-remotion QA gate error: ${error?.message || 'unknown'}`,
              );
        }
        this.logger.warn(
          `[generateByDynamicRemotion] taskId=${task.id} QA gate error (release original): ${error?.message || error}`,
        );
      }
    }

    // 声音栈 + 确定性门禁：只读成片、不改画面（视频流逐字节不变），因此放在视觉 QA 之后，
    // 只对最终会被采纳的那份成片做一次。
    await this.applyAudioStackAndGates(task, outputPath, cueSheet);

    // Render finished — bump progress to 98 to reduce the window where frontend sees 95%
    try {
      await this.updateTaskAttempt(task, { progress: 98 });
    } catch {}

    this.throwIfAborted(task);
    const buffer = await fs.readFile(outputPath);
    try {
      await fs.unlink(outputPath);
    } catch {}
    return buffer;
  }

  /**
   * 声音栈与确定性门禁。
   *
   * 顺序有讲究：ASR 回环必须跑在**混音之前**那份旁白-only 成片上——配乐与拟音会干扰
   * Whisper，也会把"旁白有没有念错"变成"混音听不听得清"。所以先暂存成片，混音只替换
   * outputPath 的音频，暂存的那份仍是纯旁白。
   *
   * 失败一律降级：声音栈出错保留原片并写 degradedTo/reason；只有 block 模式的门禁才让任务失败。
   */
  private async applyAudioStackAndGates(
    task: VideoGenerationTask,
    filmPath: string,
    cueSheet: AudioCueSheet | undefined,
  ): Promise<void> {
    const stack = this.audioStack;
    const gates = this.deterministicGates;
    if (!stack || !gates) return;

    const audioOn = stack.isConfigured;
    if (!audioOn && !gates.hasEnabledGates()) return;

    const signal = this.attemptSignals.get(task)?.signal;
    let sheet = cueSheet;
    if (!sheet) {
      // 引擎没给 cue 表（固定 remotion / agent-remotion / hyperframes / dsh / 第三方）：
      // 母带、配乐铺底、响度与黑场只需要成片时长，探测得到就照跑；需要 cue 或旁白
      // 时间轴的门禁由门禁服务记 skipped。探测不到就整段跳过——不拿猜的时长去铺底。
      let timing: Awaited<ReturnType<typeof probeFilmTiming>> = null;
      try {
        timing = await probeFilmTiming(filmPath, signal);
      } catch (error: any) {
        if (isDeadlineError(error)) throw error;
        this.logger.warn(
          `[audioStack] taskId=${task.id} film timing probe failed: ${error?.message || error}`,
        );
      }
      if (!timing) {
        this.logger.warn(
          `[audioStack] taskId=${task.id} skipped: no cue sheet and film timing unavailable`,
        );
        return;
      }
      sheet = buildFilmLevelCueSheet(timing);
      this.logger.log(
        `[audioStack] taskId=${task.id} no cue sheet from engine: film-level audio stack/gates (fps=${timing.fps}, frames=${timing.durationFrames})`,
      );
    }

    const label = `task-${task.id}`;
    const staging = audioOn || gates.needsWorker() ? await stack.stage(filmPath, label) : null;
    const audio: AudioMixOutcome = { applied: false, reason: audioOn ? 'not-run' : 'disabled' };

    try {
      if (audioOn && staging) {
        try {
          Object.assign(audio, await stack.mix({ staging, cueSheet: sheet, filmPath, label, signal }));
        } catch (error: any) {
          // 取消/超时不是"声音栈失败"，必须让任务停下。
          if (isDeadlineError(error)) throw error;
          audio.reason = String(error?.message || error);
          audio.degradedTo = 'no-audio-stack';
          if (error instanceof AudioJobError) audio.jobId = error.jobId;
          this.logger.warn(
            `[audioStack] taskId=${task.id} degraded to no-audio-stack: ${audio.reason}`,
          );
        }
      }

      try {
        const evidence = await gates.run({ cueSheet: sheet, staging, filmPath, audio, signal });
        await this.persistAudioGateEvidence(task, audio, evidence);
      } catch (error: any) {
        if (error instanceof VideoDeterministicGateError) {
          await this.persistAudioGateEvidence(task, audio, error.evidence);
        }
        throw error;
      }
    } finally {
      await stack.release(staging);
    }
  }

  /**
   * 给"引擎自己在渲染路径里没跑过声音栈"的成片补上声音栈与门禁。
   *
   * dynamic-remotion 在自己的生成方法里带着 cue 表跑过一次；其余引擎（固定 remotion /
   * agent-remotion / hyperframes / dsh / 第三方 / 本地兜底）没有 cue 表，走这里：
   * 落一份临时成片 → 整片级声音栈与门禁 → 读回。成片字节数不大，多一次读写换
   * "所有引擎同一条口径"，比在六个引擎分支里各接一次更不容易漏。
   */
  private async applyAudioStackAndGatesToBuffer(
    task: VideoGenerationTask,
    buffer: Buffer,
  ): Promise<Buffer> {
    const stack = this.audioStack;
    const gates = this.deterministicGates;
    if (!stack || !gates) return buffer;
    if (!stack.isConfigured && !gates.hasEnabledGates()) return buffer;

    const filmPath = this.attemptOutputPath(task, 'audio-stack.mp4');
    await fs.mkdir(this.storageDir, { recursive: true });
    await fs.writeFile(filmPath, buffer);
    try {
      await this.applyAudioStackAndGates(task, filmPath, undefined);
      return await fs.readFile(filmPath);
    } finally {
      await fs.rm(filmPath, { force: true }).catch(() => {});
    }
  }

  private async persistAudioGateEvidence(
    task: VideoGenerationTask,
    audio: AudioMixOutcome,
    evidence?: DeterministicGatesEvidence | null,
  ): Promise<void> {
    const result = audio.result;
    try {
      await this.updateTaskAttempt(task, {
        qaEvidence: {
          ...((task.qaEvidence as any) || {}),
          audio: {
            applied: audio.applied,
            ...(audio.degradedTo ? { degradedTo: audio.degradedTo } : {}),
            ...(audio.reason ? { reason: audio.reason } : {}),
            ...(audio.jobId ? { jobId: audio.jobId } : {}),
            ...(result
              ? {
                  videoStreamUnchanged: result.video?.unchanged === true,
                  mastering: result.mastering,
                  cueSummary: result.cueSummary,
                  music: result.music,
                  foley: result.foley,
                  // 素材出处随证据留档：配乐/拟音是渲染时合成的，没有第三方录音。
                  credits: result.credits,
                  warnings: result.warnings,
                }
              : {}),
          },
          ...(evidence ? { deterministicGates: evidence } : {}),
        },
      } as any);
    } catch (error: any) {
      this.logger.warn(
        `[audioStack] taskId=${task.id} failed to persist audio evidence: ${error?.message || error}`,
      );
    }
  }

  /** agent-remotion 引擎：创作闭环 + 全量渲染 + 终检 QA（按真实时间轴抽帧）。 */
  private async generateByAgentRemotion(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<Buffer | null> {
    const topic = payload?.topic || '';
    const storyboard = payload?.__storyboard;

    if (!this.agentRemotion?.isAvailable) {
      this.logger.warn(
        `[generateByAgentRemotion] taskId=${task.id} skipped: agent engine unavailable (experimental: set VIDEO_AGENT_REMOTION=on, AI_HOST_TOOLS_ENABLED=true, authorize task root, and configure LLM)`,
      );
      return null;
    }
    if (!topic || !storyboard) {
      this.logger.warn(
        `[generateByAgentRemotion] taskId=${task.id} skipped: missing topic or storyboard`,
      );
      return null;
    }

    const preflightErrors = this.videoGenerationAgent.preflightStoryboard(storyboard, payload, {
      requireExplicitVisual: false,
      validateNativeTemplates: false,
    });
    if (preflightErrors.length > 0) {
      throw new VideoPreflightError(
        `agent-remotion preflight failed: ${preflightErrors.join(' | ')}`,
      );
    }

    const outputPath = this.attemptOutputPath(task, 'agent-remotion.mp4');
    await fs.mkdir(this.storageDir, { recursive: true });
    const onProgress = async (percent: number) => {
      try {
        await this.updateTaskAttempt(task, {
          stage: 'rendering',
          progress: Math.max(10, Math.min(95, percent)),
        });
      } catch {}
    };

    const { stillsRounds, sceneTimeline, candidateEvidence } = await this.agentRemotion.renderToVideo(
      task,
      payload,
      outputPath,
      onProgress,
      this.attemptSignals.get(task)?.signal,
    );

    try {
      await this.updateTaskAttempt(task, { actualEngine: 'agent-remotion' });
    } catch {}

    // 终检：创作闭环已在 stills 层修过 ≤2 轮，这里只评审记录，不做参数修复
    // （bespoke 代码无法用 beats 参数修复面改）。默认拦截未达标成片。
    if (this.visualQa?.isConfigured && this.qaGateMode() !== 'off') {
      await this.updateTaskAttempt(task, { stage: 'qa' });
      const budget = VideoBudget.fromTask(task, this.taskDeadlineMs);
      budget.assertRemaining(3 * 60 * 1000, 'final QA');
      const qaSignal = AbortSignal.any([
        ...(this.attemptSignals.get(task)?.signal ? [this.attemptSignals.get(task)!.signal] : []),
        AbortSignal.timeout(3 * 60 * 1000),
      ]);
      try {
        const verdict = await this.reviewRenderedVideo(
          task,
          payload,
          storyboard,
          outputPath,
          0,
          sceneTimeline,
          { startSec: 0, transitionSec: 0 },
          qaSignal,
        );
        if (verdict) {
          await this.agentRemotion.recordFinalVerdict(candidateEvidence, verdict);
          await this.updateTaskAttempt(task, {
            qaScore: verdict.score,
            qaPassed: this.isQaVerdictAccepted(verdict, 'agent-remotion'),
            qaRounds: stillsRounds,
            qaEvidence: { ...candidateEvidence, verdict },
          });
        }
        this.enforceQaGate(verdict, 'agent-remotion');
      } catch (error: any) {
        if (isDeadlineError(error)) throw error;
        if (
          error instanceof VideoQaGateError ||
          error instanceof ScienceFactGateError ||
          this.qaGateMode() === 'block'
        ) {
          if (error instanceof ScienceFactGateError) throw error;
          throw error instanceof VideoQaGateError
            ? error
            : new VideoQaGateError(`agent-remotion QA gate error: ${error?.message || 'unknown'}`);
        }
        this.logger.warn(
          `[generateByAgentRemotion] taskId=${task.id} QA gate error (release original): ${error?.message || error}`,
        );
      }
    }

    try {
      await this.updateTaskAttempt(task, { progress: 98 });
    } catch {}

    this.throwIfAborted(task);
    const buffer = await fs.readFile(outputPath);
    try {
      await fs.unlink(outputPath);
    } catch {}
    return buffer;
  }

  private async reviewRenderedVideo(
    task: VideoGenerationTask,
    payload: Record<string, any>,
    storyboard: Record<string, any>,
    videoPath: string,
    round: number,
    timeline?: SceneTimelineEntry[],
    timing: { startSec: number; transitionSec: number } = { startSec: 0, transitionSec: 0 },
    signal?: AbortSignal,
  ): Promise<VisualQaVerdict | null> {
    throwIfVideoAborted(signal);
    if (!this.visualQa) return null;
    const storyboardScenes: Array<Record<string, any>> = Array.isArray(storyboard?.scenes)
      ? storyboard.scenes
      : [];
    if (storyboardScenes.length === 0) return null;
    // 成片页数可能多于分镜场景数：TopicVideo 会在分镜后追加 reading/writing/practice 补充页。
    // 以前只按分镜场景数循环，最后几页（实测正是标题溢出和 [object Object] 所在的页）从未被抽帧审查。
    // 时间轴里多出来的页按它自己的旁白/标题补成审查对象。
    const scenes: Array<Record<string, any>> =
      timeline && timeline.length > storyboardScenes.length
        ? [
            ...storyboardScenes,
            ...timeline.slice(storyboardScenes.length).map((entry, offset) => ({
              title: entry.title || `补充页${offset + 1}`,
              narration: entry.narration,
              onScreenText: entry.onScreenText,
              durationSec: entry.durationSec,
            })),
          ]
        : storyboardScenes;

    const qaRoot = path.join(this.visualQa.qaDir(task.id), `round-${round}`);
    // task id 在本地重置数据库后可能复用；先清本轮旧证据，避免把上一轮
    // verdict/多余帧误当成当前成片的验收结果。
    await fs.rm(qaRoot, { recursive: true, force: true });
    const inputs: SceneQaInput[] = [];
    let cursorSec = timing.startSec;
    const sampledScenes = scenes.map((scene: Record<string, any>, i: number) => {
      const actual = timeline?.[i];
      const durationSec = actual
        ? Math.max(1, actual.durationSec)
        : Math.max(4, Math.min(18, Number(scene.durationSec) || 6));
      const agentRemotion = task.actualEngine === 'agent-remotion' || task.renderEngine === 'agent-remotion';
      const scienceSummary = payload?.domain === 'science' && i === scenes.length - 1;
      // 每场至少 3 帧：2 帧会把"字幕分页"误判成"后半句缺失"，也会让只出现一瞬的主体
      // 被判缺席。多一帧的视觉调用成本远低于一次 14 分钟的错误重渲。
      const sampleCount = 3;
      const baseTimes = this.visualQa!.sceneSampleTimes(cursorSec, durationSec, sampleCount);
      // 分镜短拍（如 1 秒的"果汁"）落在均匀抽帧之间就会被判成"没被强调"：
      // 按 plan 的每拍中点补采，focus 去重后最多 4 个。
      const planTimes = (agentRemotion ? actual?.beatSamplesSec || [] : [])
        .map((offset: number) => cursorSec + offset)
        .filter((time: number) => time > cursorSec && time < cursorSec + durationSec);
      const extraTimes = scienceSummary
        ? this.narrationClauseSampleTimes(cursorSec, durationSec, String(scene.narration || ''))
        : [];
      // 契约关键帧与渲染引擎无关：状态切换、最后一格/最后一个部位都落在
      // 均匀帧之间，不补抽就等于验收从未看过它。
      const contractTimes = (actual?.contractSamplesSec || [])
        .map((offset) => cursorSec + offset)
        .filter((time) => time > cursorSec && time < cursorSec + durationSec);
      const times = [...new Set([...baseTimes, ...planTimes, ...extraTimes, ...contractTimes].map((time) => Math.round(time * 1e6) / 1e6))]
        .sort((a, b) => a - b);
      cursorSec += Math.max(1, durationSec - timing.transitionSec);
      return {
        scene,
        index: i,
        actual,
        durationSec,
        times,
      };
    });
    const reviewedScenes = await this.mapWithConcurrency(
      sampledScenes,
      this.toInt(process.env.VIDEO_QA_FRAME_CONCURRENCY, 2, 1, 4),
      async ({ scene, index, actual, times }) => {
        const frames = await this.visualQa!.extractFrames(
          videoPath,
          times,
          path.join(qaRoot, `scene-${index + 1}`),
          signal,
        );
        return {
          sceneId: `scene-${index + 1}`,
          title: actual?.title || scene.title,
          narration: actual?.narration || String(scene.narration || scene.title || ''),
          onScreenText: actual?.onScreenText || scene.onScreenText,
          frames,
        };
      },
    );
    inputs.push(...reviewedScenes);

    return this.visualQa.reviewVideo({
      topic: payload?.topic || storyboard?.topic || '',
      domain: payload?.domain || storyboard?.domain,
      ageGroup: payload?.ageGroup,
      scenes: inputs,
      persistDir: qaRoot,
      signal,
    });
  }

  private narrationClauseSampleTimes(startSec: number, durationSec: number, narration: string): number[] {
    const clauses = narration.split(/[，。！？；,.!?;]/)
      .map((part) => part.trim())
      .filter(Boolean);
    const weights = clauses.map((clause) => Math.max(1, clause.length));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let cursorWeight = 0;
    return weights.map((weight) => {
      const time = startSec + durationSec * (cursorWeight + weight / 2) / Math.max(1, totalWeight);
      cursorWeight += weight;
      return time;
    });
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await mapper(items[index]);
      }
    });
    await Promise.all(workers);
    return results;
  }

  private classifyRemotionFailure(error: unknown): RemotionFailureKind {
    const message = error instanceof Error ? error.message : String(error || '');
    const stack = error instanceof Error ? error.stack || '' : '';
    const lower = `${message}\n${stack}`.toLowerCase();

    if (
      lower.includes('browserexecutable') ||
      lower.includes('browser executable') ||
      lower.includes('chrome/chromium') ||
      lower.includes('chromium') ||
      lower.includes('chrome') ||
      lower.includes('spawn failed') ||
      lower.includes('enoent') ||
      lower.includes('remotion cli not found') ||
      lower.includes('timeout')
    ) {
      return 'environment';
    }

    if (
      lower.includes('generatedlesson') ||
      lower.includes('root.tsx') ||
      lower.includes('index.ts') ||
      lower.includes('.tsx') ||
      lower.includes('typescript') ||
      lower.includes('typeerror') ||
      lower.includes('syntaxerror') ||
      lower.includes('unexpected token') ||
      lower.includes('failed to compile') ||
      lower.includes('module not found') ||
      lower.includes('does not provide an export') ||
      lower.includes('invalid hook call') ||
      lower.includes('element type is invalid')
    ) {
      return 'generated-code';
    }

    return 'unknown';
  }

  private ensureWhiteboardPayload(payload: Record<string, any>): Record<string, any> {
    const normalized = ensureTeachingWhiteboards(ensureArtWhiteboardDemo(payload));
    const storyboardScenes = Array.isArray(normalized?.__storyboard?.scenes)
      ? normalized.__storyboard.scenes
      : [];
    const visualScenes = Array.isArray(normalized?.visualStory?.scenes)
      ? normalized.visualStory.scenes
      : [];
    if (storyboardScenes.length === 0 || storyboardScenes.length !== visualScenes.length) {
      return normalized;
    }

    let changed = false;
    const scenes = storyboardScenes.map((storyboardScene: Record<string, any>, index: number) => {
      const visualScene = visualScenes[index];
      // 三维动作幕由 Blender 接管，不是白板。白板归一化会重建 scene，
      // 只保留白板字段，把声明的 action3d 丢掉，资格判定就看不到这一幕。
      if (declaredAction3D(storyboardScene) || declaredAction3D(visualScene)) {
        return storyboardScene;
      }
      const visualIsTeachingWhiteboard = this.isTeachingWhiteboardScene(visualScene);
      const storyboardIsTeachingWhiteboard = this.isTeachingWhiteboardScene(storyboardScene);
      const templateId = (scene: Record<string, any>) =>
        this.toText(
          scene?.visual?.templateId,
          this.toText(scene?.animationTemplate?.id, this.toText(scene?.animationTemplate)),
        );
      const isStructuredTemplate = [templateId(visualScene), templateId(storyboardScene)].some(
        (id) =>
          /^(?:math\.|art\.whiteboard-demo$|science\.(?:concept-card|whiteboard-process)$)/.test(
            id,
          ),
      );
      if (!visualIsTeachingWhiteboard && !storyboardIsTeachingWhiteboard && !isStructuredTemplate)
        return storyboardScene;
      changed = true;
      // visualStory 一侧已由 ensureTeachingWhiteboards 清过；这里处理分镜一侧（科学课走这条）
      const narrationReplaced = narrationRewritten(this.toText(storyboardScene?.narration), visualScene);
      const next: Record<string, any> = {
        ...(narrationReplaced ? stripNarrationBoundDeclarations(storyboardScene) : storyboardScene),
        title: this.toText(visualScene?.title, storyboardScene?.title),
        concept: this.toText(visualScene?.onScreenText, storyboardScene?.concept),
        narration: this.toText(visualScene?.narration, storyboardScene?.narration),
        onScreenText: this.toText(visualScene?.onScreenText, storyboardScene?.onScreenText),
        caption: this.toText(visualScene?.caption, storyboardScene?.caption),
        visualDescription: this.toText(
          visualScene?.visualDescription || visualScene?.visualPrompt || visualScene?.imagePrompt,
          storyboardScene?.visualDescription,
        ),
        durationSec: this.toInt(visualScene?.durationSec, 12, 4, 30),
        animationTemplate: visualScene?.animationTemplate,
        animationParams: visualScene?.animationParams || {},
      };
      if (storyboardIsTeachingWhiteboard && !visualIsTeachingWhiteboard) {
        delete next.sceneRole;
      }
      if (isStructuredTemplate && visualScene?.visual) next.visual = visualScene.visual;
      return next;
    });
    if (!changed) return normalized;
    return {
      ...normalized,
      __storyboard: {
        ...normalized.__storyboard,
        scenes,
        totalDurationSec: scenes.reduce(
          (sum: number, scene: Record<string, any>) =>
            sum + this.toInt(scene?.durationSec, 12, 4, 30),
          0,
        ),
      },
    };
  }

  private ensureTopicAlignedVideoPayload(payload: Record<string, any>): Record<string, any> {
    const topic = this.toText(payload?.topic);
    if (!topic) return payload;

    const shots = Array.isArray(payload?.videoLesson?.shots) ? payload.videoLesson.shots : [];
    if (shots.length === 0 || this.isVideoContentAligned(topic, shots)) {
      return payload;
    }

    const watchScenes = Array.isArray(payload?.watchScene?.scenes) ? payload.watchScene.scenes : [];
    const visualScenes = Array.isArray(payload?.visualStory?.scenes)
      ? payload.visualStory.scenes
      : [];

    const alignedScenes = this.isVideoContentAligned(topic, visualScenes)
      ? visualScenes
      : this.isVideoContentAligned(topic, watchScenes)
        ? watchScenes
        : [];

    const replacementShots =
      alignedScenes.length > 0
        ? this.mapScenesToVideoShots(topic, alignedScenes)
        : this.buildTopicAlignedFallbackShots(payload);

    if (replacementShots.length === 0) {
      return payload;
    }

    this.logger.warn(
      `[ensureTopicAlignedVideoPayload] Replaced off-topic videoLesson shots for topic="${topic}". oldShots=${shots.length}, newShots=${replacementShots.length}`,
    );

    return {
      ...payload,
      videoLesson: {
        ...(payload.videoLesson || {}),
        title: `${topic} 视频讲解`,
        durationSec: replacementShots.reduce(
          (sum, shot) => sum + this.toInt(shot.durationSec, 12, 4, 30),
          0,
        ),
        shots: replacementShots,
      },
    };
  }

  private mapScenesToVideoShots(topic: string, scenes: any[]): Array<Record<string, any>> {
    return scenes.slice(0, 8).map((scene, index) => ({
      shot: this.toText(scene?.scene || scene?.title, `${topic}片段${index + 1}`),
      visualPrompt: this.toText(
        scene?.imagePrompt || scene?.visualDescription,
        `${topic}教学场景，卡通教育风格`,
      ),
      narration: this.toText(scene?.narration, `我们继续学习${topic}。`),
      caption: this.toText(
        scene?.caption || scene?.onScreenText || scene?.title || scene?.scene,
        topic,
      ).slice(0, 18),
      durationSec: this.toInt(scene?.durationSec, 12, 6, 24),
    }));
  }

  private buildTopicAlignedFallbackShots(payload: Record<string, any>): Array<Record<string, any>> {
    const topic = this.toText(payload?.topic);
    const ageGroup =
      payload?.ageGroup === '3-4' || payload?.ageGroup === '5-6' ? payload.ageGroup : '5-6';
    const domain = this.normalizeCourseDomain(payload?.domain);
    const seed = getCoursePackCurriculumSeed({ topic, ageGroup, domain });
    const terms = this.extractVideoTopicTerms(topic);
    const specificTerms = terms.filter((term) => !this.isBroadTopicTerm(term));
    const units = Array.from(
      new Set([...specificTerms, ...(seed?.teachingUnits || []), ...terms]),
    ).slice(0, 4);

    const teachingUnits = units.length > 0 ? units : [topic];
    const intro = {
      shot: '主题导入',
      visualPrompt: `老师展示${topic}的学习卡片，卡通课堂，明亮色彩`,
      narration: seed?.summary || `小朋友，今天我们来认识${topic}。请仔细看一看它有哪些重要特点。`,
      caption: topic,
      durationSec: 10,
    };
    const body = teachingUnits.map((unit) => {
      const fact = seed?.unitFacts?.[unit];
      return {
        shot: `${unit}讲解`,
        visualPrompt: `${topic}中的${unit}知识点，卡通教育风格，重点突出`,
        narration: fact
          ? `现在观察${unit}。${unit}是${fact}。请你跟老师说一说这个特点。`
          : `现在观察${unit}。它和${topic}密切相关，请你找一找画面里的重点。`,
        caption: unit,
        durationSec: 12,
      };
    });
    const review = {
      shot: '复习总结',
      visualPrompt: `${topic}总结画面，小朋友和老师一起复习重点`,
      narration: `今天我们学习了${topic}。请你说一说自己记住的一个特点，再讲给家人听。`,
      caption: '复习重点',
      durationSec: 12,
    };

    return [intro, ...body, review].slice(0, 6);
  }

  private isVideoContentAligned(topic: string, items: any[]): boolean {
    if (!Array.isArray(items) || items.length === 0) return false;
    const terms = this.extractVideoTopicTerms(topic);
    if (terms.length === 0) return true;
    const specificTerms = terms.filter((term) => !this.isBroadTopicTerm(term));
    const requiredTerms = specificTerms.length > 0 ? specificTerms : terms;
    const body = items
      .map((item) =>
        [
          item?.shot,
          item?.title,
          item?.scene,
          item?.caption,
          item?.onScreenText,
          item?.narration,
          item?.visualPrompt,
          item?.imagePrompt,
          item?.visualDescription,
        ]
          .map((value) => this.toText(value))
          .filter(Boolean)
          .join(' '),
      )
      .join(' ');

    return requiredTerms.some((term) => body.includes(term));
  }

  private extractVideoTopicTerms(topic: string): string[] {
    const source = this.toText(topic);
    const knownTerms = [
      '动物',
      '老虎',
      '狮子',
      '猫',
      '狗',
      '兔',
      '鸟',
      '鱼',
      '四季',
      '春天',
      '夏天',
      '秋天',
      '冬天',
      '植物',
      '水果',
      '数字',
      '形状',
      '颜色',
    ];
    const rawTerms = source.match(/[\u4e00-\u9fff]{1,8}/g) || [];
    return Array.from(
      new Set([
        ...rawTerms
          .map((term) =>
            term
              .replace(/^(认识|学习|了解|观察)/, '')
              .replace(/(课程|主题|内容|世界|朋友)$/, '')
              .trim(),
          )
          .filter((term) => term.length >= 2 && term.length <= 8),
        ...knownTerms.filter((term) => source.includes(term)),
      ]),
    );
  }

  private isBroadTopicTerm(term: string): boolean {
    return ['动物', '学习', '认识', '课程', '主题', '内容'].includes(term);
  }

  private normalizeCourseDomain(
    value: any,
  ): 'language' | 'math' | 'science' | 'art' | 'social' | undefined {
    const domain = this.toText(value);
    return ['language', 'math', 'science', 'art', 'social'].includes(domain)
      ? (domain as any)
      : undefined;
  }

  /**
   * 单任务成本门禁：按所有 Blender 幕的总帧数、采样数和宽度估算渲染时长，
   * 再按 GPU 等价单价折算金额。估算只用于启动前拦截，不作为性能承诺。
   */
  private estimateBlenderTaskCost(
    plan: BlenderScenePlan,
    slides: any[],
    samples: number,
    size: { width: number; height: number },
  ) {
    const frames = plan.blenderScenes.reduce((sum, decision) => {
      const slide = slides[decision.sceneIndex];
      const slideFrames = Math.max(24, Math.round(Number(slide?.durationFrames) || 0) || 24);
      return sum + resolveBlenderJobFrames(slideFrames, decision.action.durationFrames);
    }, 0);
    const model = resolveBlenderCostModel(process.env);
    const estimate = estimateBlenderCost({
      frames,
      samples,
      width: size.width,
      height: size.height,
    }, model);
    return {
      ...estimate,
      gate: evaluateBlenderCostGate(estimate, model),
      limits: {
        maxTaskCostUsd: model.maxTaskCostUsd,
        maxRenderSec: model.maxRenderSec,
      },
    };
  }

  /**
   * blender-3d 混合成片：资格判定 → Job 校验 → worker 渲染 → 序列帧校验 →
   * Remotion 合成 → 现有 QA。顺序与方案 §8.3 一致。
   *
   * 这里刻意不把 worker 失败交给通用后备链：显式 3D 任务失败必须是失败。
   * 只有 `BLENDER_FALLBACK=remotion` 时才显式回退，并把 degradedTo 与原因
   * 写进 qaEvidence。
   */
  private async generateByBlender3D(
    task: VideoGenerationTask,
    payload: Record<string, any>,
    budget: VideoBudget,
  ): Promise<Buffer | null> {
    if (!this.blenderEnabled()) {
      throw new VideoStageError(
        'blender_unavailable',
        'blender-3d is disabled; set VIDEO_BLENDER_ENABLED=true on a worker-enabled deployment',
        false,
      );
    }
    const topic = payload?.topic || '';
    if (!topic) {
      throw new VideoStageError('preflight_failed', 'blender-3d requires a topic', false);
    }
    const storyboard = Array.isArray(payload?.__storyboard?.scenes)
      ? payload.__storyboard
      : this.buildStoryboardFromPackScenes(payload) || { scenes: [] };
    const plan = this.planBlenderScenes(storyboard);
    if (plan.errors.length > 0) {
      throw new VideoStageError(
        'preflight_failed',
        `blender-3d preflight failed: ${plan.errors.slice(0, 4).join(' | ')}`,
        false,
      );
    }
    if (!plan.hasBlenderScenes) {
      throw new VideoStageError(
        'preflight_failed',
        'blender-3d task has no scene with a supported action3d template',
        false,
      );
    }

    const quality = resolveBlenderQuality(process.env.BLENDER_RENDER_QUALITY);
    const preset = BLENDER_QUALITY_PRESETS[quality];
    const size = resolveBlenderOutputSize(quality);
    const samples = resolveBlenderSamples(quality);
    const renderEngine = resolveBlenderRenderEngine(process.env.BLENDER_RENDER_ENGINE) || preset.engine;
    const signal = this.attemptSignals.get(task)?.signal;
    const evidence: Record<string, any> = {
      engine: BLENDER_ENGINE,
      mode: 'hybrid',
      quality,
      renderEngine,
      samples,
      width: size.width,
      height: size.height,
      maxScenes: Math.max(1, Math.round(Number(process.env.BLENDER_MAX_SCENES || 2) || 2)),
      decisions: plan.decisions.map((decision) => ({
        sceneId: decision.sceneId,
        sceneIndex: decision.sceneIndex,
        source: decision.source,
        reason: decision.reason,
        ...(decision.source === 'blender' ? { templateId: decision.templateId } : {}),
      })),
      scenes: [] as Array<Record<string, any>>,
    };
    const stagedDirs: string[] = [];
    let inputProps: Record<string, any> | null = null;
    let client: BlenderWorkerClient | null = null;
    let outputPath: string | null = null;

    try {
      client = BlenderWorkerClient.fromEnv();
      const health = await client.health(signal);
      if (!health || typeof health !== 'object' || !health.version) {
        throw new BlenderWorkerError(
          'blender_unavailable',
          'blender worker health response is missing version',
          true,
        );
      }
      evidence.worker = {
        version: health.version,
        blenderVersion: health.blenderVersion,
        urlHost: (() => {
          try {
            return new URL(String(process.env.BLENDER_WORKER_URL || '')).host;
          } catch {
            return 'unknown';
          }
        })(),
      };
      await this.persistBlenderEvidence(task, evidence);

      const resolved = await this.remotionRender.resolveBlenderLesson(payload, storyboard, plan);
      inputProps = resolved.inputProps;
      const slides = Array.isArray(inputProps?.slides) ? inputProps.slides : [];
      const costEstimate = this.estimateBlenderTaskCost(plan, slides, samples, size);
      evidence.costEstimate = costEstimate;
      await this.persistBlenderEvidence(task, evidence);
      if (!costEstimate.gate.allowed) {
        throw new VideoStageError(
          'blender_budget_exhausted',
          `blender cost gate: ${costEstimate.gate.reason}`,
          false,
        );
      }
      const total = plan.blenderScenes.length;
      for (let position = 0; position < total; position += 1) {
        this.throwIfAborted(task);
        const decision = plan.blenderScenes[position];
        const slide = slides[decision.sceneIndex];
        if (!slide) {
          throw new VideoStageError(
            'preflight_failed',
            `blender scene ${decision.sceneId} has no matching lesson slide`,
            false,
          );
        }
        const slideFrames = Math.max(24, Math.round(Number(slide.durationFrames) || 0) || 24);
        const jobFrames = resolveBlenderJobFrames(slideFrames, decision.action.durationFrames);
        const job = this.buildBlenderSceneJob(task, decision, jobFrames, quality);
        const estimateMs = blenderJobEstimateMs(
          job.output.durationFrames,
          job.render.samples,
          job.output.width,
        );
        if (budget.remainingMs() < estimateMs + FINAL_OUTPUT_RESERVE_MS) {
          throw new VideoStageError(
            'blender_budget_exhausted',
            `blender job ${job.jobId} needs ~${Math.ceil(estimateMs / 1000)}s, only ${Math.ceil(budget.remainingMs() / 1000)}s remains (reserve ${Math.ceil(FINAL_OUTPUT_RESERVE_MS / 1000)}s)`,
            false,
          );
        }
        const progressBase = 10 + Math.floor((position / total) * 60);
        const progressSpan = Math.max(4, Math.floor(60 / total));
        this.logEvent(task, 'blender_job_start', {
          jobId: job.jobId,
          sceneId: decision.sceneId,
          templateId: job.templateId,
          frames: job.output.durationFrames,
          slideFrames,
          samples: job.render.samples,
          estimateMs,
          remainingMs: budget.remainingMs(),
        });
        await this.updateTaskAttempt(task, {
          stage: 'rendering',
          progress: progressBase,
        });
        await client.createJob(job, signal);
        const result = await client.waitForJob(job.jobId, {
          signal,
          timeoutMs: Math.max(30_000, budget.remainingMs() - FINAL_OUTPUT_RESERVE_MS),
          onProgress: (progress) => {
            const mapped =
              progressBase + Math.floor((progress.percent / 100) * progressSpan);
            void this.updateTaskAttempt(task, {
              progress: Math.max(10, Math.min(70, mapped)),
            }).catch(() => undefined);
          },
        });
        const framesDir = await client.resolveArtifactPath(result.framesDir);
        const manifest = await client.readManifest(job.jobId);
        const maxArtifactBytes =
          this.toInt(process.env.BLENDER_MAX_ARTIFACT_MB, 1536, 50, 8192) * 1024 * 1024;
        if (manifest.totalBytes > maxArtifactBytes) {
          throw new BlenderWorkerError(
            'blender_budget_exhausted',
            `blender artifact ${Math.round(manifest.totalBytes / 1024 / 1024)}MB exceeds limit ${Math.round(maxArtifactBytes / 1024 / 1024)}MB`,
            false,
          );
        }
        await verifyBlenderArtifact(manifest, {
          framesDir,
          expected: {
            jobId: job.jobId,
            templateId: job.templateId as BlenderTemplateId,
            assetSetVersion: job.assetSetVersion,
            width: job.output.width,
            height: job.output.height,
            durationFrames: job.output.durationFrames,
            samples: job.render.samples,
            seed: job.render.seed,
          },
        });
        if (
          result.frameCount !== manifest.frameCount ||
          result.width !== manifest.width ||
          result.height !== manifest.height ||
          result.sequenceSha256 !== manifest.sequenceSha256
        ) {
          throw new VideoStageError(
            'blender_render_failed',
            `worker result does not match manifest for ${job.jobId}`,
            false,
          );
        }
        const stagedDir = await this.remotionRender.stageBlenderFrames(
          job.jobId,
          framesDir,
          manifest.frameCount,
        );
        stagedDirs.push(stagedDir);
        slides[decision.sceneIndex] = {
          ...slide,
          blenderFrames: {
            dir: stagedDir,
            frameCount: manifest.frameCount,
            framePattern: manifest.framePattern,
            fps: manifest.fps,
            templateId: job.templateId,
            jobId: job.jobId,
            sequenceSha256: manifest.sequenceSha256,
          },
        };
        const sceneEvidence = {
          sceneId: decision.sceneId,
          sceneIndex: decision.sceneIndex,
          templateId: job.templateId,
          jobId: job.jobId,
          frameCount: manifest.frameCount,
          width: manifest.width,
          height: manifest.height,
          samples: manifest.samples,
          renderEngine: manifest.engine,
          quality: job.render.quality,
          blenderVersion: manifest.blenderVersion,
          workerVersion: manifest.workerVersion || health.version,
          sequenceSha256: manifest.sequenceSha256,
          keyFrames: manifest.keyFrames,
          totalBytes: manifest.totalBytes,
          elapsedSec: manifest.elapsedSec,
          stagedDir,
        };
        evidence.scenes.push(sceneEvidence);
        await this.persistBlenderEvidence(task, evidence);
        this.logEvent(task, 'blender_job_done', {
          jobId: job.jobId,
          sceneId: decision.sceneId,
          frames: manifest.frameCount,
          elapsedSec: manifest.elapsedSec,
          totalBytes: manifest.totalBytes,
        });
      }

      outputPath = this.attemptOutputPath(task, 'blender-remotion.mp4');
      await fs.mkdir(this.storageDir, { recursive: true });
      await this.updateTaskAttempt(task, { stage: 'rendering', progress: 72 });
      await this.remotionRender.renderComposition(
        resolved.compositionId,
        inputProps,
        outputPath,
        async (percent: number) => {
          try {
            await this.updateTaskAttempt(task, {
              progress: Math.max(72, Math.min(95, 72 + Math.round(percent * 0.23))),
            });
          } catch {}
        },
        signal,
      );
      this.throwIfAborted(task);
      const buffer = await fs.readFile(outputPath);
      await this.updateTaskAttempt(task, { actualEngine: BLENDER_ENGINE });
      evidence.sceneSources = this.buildSceneSourceEvidence(plan, slides);
      evidence.composed = true;
      await this.persistBlenderEvidence(task, evidence);

      if (this.visualQa?.isConfigured && this.qaGateMode() !== 'off') {
        await this.updateTaskAttempt(task, { stage: 'qa', progress: 96 });
        try {
          const verdict = await this.reviewRenderedVideo(
            task,
            payload,
            storyboard,
            outputPath,
            0,
            buildSceneTimeline(slides),
            topicVideoQaTiming(inputProps),
            signal,
          );
          if (verdict) {
            await this.updateTaskAttempt(task, {
              qaScore: verdict.score,
              qaPassed: verdict.passed,
              qaRounds: 0,
            });
          }
          await this.persistBlenderEvidence(task, { ...evidence, verdict: verdict || null });
          this.enforceQaGate(verdict, BLENDER_ENGINE);
        } catch (error: any) {
          if (
            error instanceof VideoQaGateError ||
            error instanceof ScienceFactGateError ||
            this.qaGateMode() === 'block'
          ) {
            throw error;
          }
          this.logger.warn(
            `[generateByBlender3D] taskId=${task.id} QA warn-only error: ${error?.message || 'unknown'}`,
          );
        }
      } else {
        await this.persistBlenderEvidence(task, evidence);
      }

      try {
        await fs.unlink(outputPath);
      } catch {}
      return buffer;
    } catch (error: any) {
      evidence.failure = {
        code: error instanceof BlenderWorkerError ? error.code : this.videoErrorCode(error),
        message: String(error?.message || error || 'blender render failed').slice(0, 1000),
        at: new Date().toISOString(),
        attemptToken: task.attemptToken || null,
      };
      await this.persistBlenderEvidence(task, evidence);
      if (isDeadlineError(error)) throw error;
      if (this.blenderFallbackEnabled() && this.isBlenderWorkerFailure(error)) {
        const reason = String(error?.message || 'unknown').slice(0, 300);
        try {
          budget.assertRemaining(
            engineBudgetEstimate('remotion') + FINAL_OUTPUT_RESERVE_MS,
            'blender -> remotion fallback',
          );
        } catch {
          throw new VideoStageError(
            'blender_budget_exhausted',
            `blender failed (${reason}); no budget left for the explicit remotion fallback`,
            false,
          );
        }
        await this.persistBlenderEvidence(task, {
          ...evidence,
          degradedTo: 'remotion',
          degradeReason: reason,
          failedAt: new Date().toISOString(),
        });
        this.logEvent(task, 'blender_fallback', { to: 'remotion', reason });
        this.logger.warn(
          `[generateByBlender3D] taskId=${task.id} explicit fallback to remotion: ${reason}`,
        );
        try {
          const fallbackBuffer = await this.generateByRemotion(task, payload);
          if (fallbackBuffer) {
            await this.updateTaskAttempt(task, {
              actualEngine: 'remotion',
              qaEvidence: {
                ...((task.qaEvidence as any) || {}),
                degradedFrom: BLENDER_ENGINE,
                degradedTo: 'remotion',
                degradeReason: reason,
              },
            } as any);
            return fallbackBuffer;
          }
        } catch (fallbackError: any) {
          throw new VideoStageError(
            'blender_render_failed',
            `blender failed (${reason}); remotion fallback also failed: ${fallbackError?.message || 'unknown'}`,
            false,
          );
        }
      }
      throw this.toBlenderStageError(error);
    } finally {
      if (outputPath) {
        await fs.unlink(outputPath).catch(() => undefined);
      }
      if (inputProps) {
        await this.remotionRender.cleanupNarrationFiles(inputProps).catch(() => undefined);
      }
      for (const dir of stagedDirs) {
        await this.remotionRender.cleanupStagedBlenderFrames(dir).catch(() => undefined);
      }
    }
  }

  private planBlenderScenes(storyboard: { scenes?: unknown[] }): BlenderScenePlan {
    return new BlenderEligibilityPlanner().plan(storyboard);
  }

  private buildBlenderSceneJob(
    task: VideoGenerationTask,
    decision: BlenderPlannedScene,
    slideFrames: number,
    quality: BlenderQuality,
  ): BlenderJobInput {
    const token = String(task.attemptToken || task.uuid || 'attempt')
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 8);
    const jobId = `t${task.id}-a${task.attemptCount || 0}-${token || 'x'}-s${decision.sceneIndex + 1}`;
    return buildBlenderJob({
      jobId,
      sceneId: decision.sceneId,
      action: decision.action,
      durationFrames: Math.min(240, Math.max(24, Math.round(slideFrames))),
      quality,
      samples: resolveBlenderSamples(quality),
    });
  }

  private blenderFallbackEnabled(): boolean {
    return (
      String(process.env.BLENDER_FALLBACK || 'off')
        .trim()
        .toLowerCase() === 'remotion'
    );
  }

  private blenderEnabled(): boolean {
    const value = String(process.env.VIDEO_BLENDER_ENABLED || 'false')
      .trim()
      .toLowerCase();
    return value === '1' || value === 'true' || value === 'on';
  }

  private isBlenderWorkerFailure(error: unknown): boolean {
    if (error instanceof BlenderWorkerError) return true;
    return (
      error instanceof VideoStageError &&
      ['blender_unavailable', 'blender_render_failed', 'blender_budget_exhausted', 'blender_job_invalid'].includes(
        error.code,
      )
    );
  }

  private toBlenderStageError(error: unknown): unknown {
    if (isDeadlineError(error)) return error;
    if (
      error instanceof VideoQaGateError ||
      error instanceof ScienceFactGateError ||
      error instanceof VideoPreflightError
    ) {
      return error;
    }
    if (error instanceof VideoStageError) return error;
    if (error instanceof BlenderWorkerError) {
      if (error.code === 'blender_job_invalid') {
        return new VideoStageError('preflight_failed', error.message, false);
      }
      return new VideoStageError(error.code, error.message, error.retryable);
    }
    return new VideoStageError(
      'blender_render_failed',
      String((error as any)?.message || error || 'blender render failed'),
      false,
    );
  }

  private async persistBlenderEvidence(
    task: VideoGenerationTask,
    blender: Record<string, any>,
  ): Promise<void> {
    try {
      await this.updateTaskAttempt(task, {
        qaEvidence: {
          ...((task.qaEvidence as any) || {}),
          blender,
        },
      } as any);
    } catch (error: any) {
      this.logger.warn(
        `[blender] taskId=${task.id} failed to persist evidence: ${error?.message || error}`,
      );
    }
  }

  /**
   * 汇总最终 slides 的真实出图来源。blenderFrames 只有在 worker 成功并
   * stage 之后才会挂到 slide 上，所以这里记录的是成片实际来源，而不是计划。
   */
  private buildSceneSourceEvidence(
    plan: BlenderScenePlan,
    slides: Array<Record<string, any>>,
  ): Array<Record<string, any>> {
    return plan.decisions.map((decision) => {
      const slide = slides[decision.sceneIndex] || {};
      const blenderFrames = slide?.blenderFrames || null;
      const source = blenderFrames ? 'blender-3d' : 'remotion';
      return {
        sceneId: decision.sceneId,
        sceneIndex: decision.sceneIndex,
        plannedSource: decision.source,
        source,
        reason: decision.reason,
        ...(typeof slide?.title === 'string' && slide.title ? { title: slide.title } : {}),
        ...(source === 'blender-3d' && decision.source === 'blender'
          ? {
              templateId: decision.templateId,
              jobId: blenderFrames.jobId,
              frameCount: blenderFrames.frameCount,
            }
          : {}),
        ...(Number.isFinite(Number(slide?.durationFrames)) && Number(slide.durationFrames) > 0
          ? { durationFrames: Math.round(Number(slide.durationFrames)) }
          : {}),
      };
    });
  }

  private async generateByRemotion(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<Buffer | null> {
    const topic = payload?.topic || '';
    if (!topic) {
      this.logger.warn(`[generateByRemotion] taskId=${task.id} skipped: no topic in payload`);
      return null;
    }
    this.logger.log(
      `[generateByRemotion] taskId=${task.id} resolving composition, topic="${topic}", ageGroup="${payload?.ageGroup || 'unknown'}"`,
    );

    const { compositionId, inputProps } = await this.remotionRender.resolveComposition(
      payload,
      payload?.ageGroup,
    );
    this.logger.log(
      `[generateByRemotion] taskId=${task.id} resolved compositionId=${compositionId}, slides=${Array.isArray(inputProps?.slides) ? inputProps.slides.length : 'N/A'}`,
    );

    try {
      const outputPath = this.attemptOutputPath(task, 'remotion.mp4');
      await fs.mkdir(this.storageDir, { recursive: true });

      this.logger.log(
        `[generateByRemotion] taskId=${task.id} spawning remotion render, compositionId=${compositionId}, outputPath=${outputPath}`,
      );
      await this.remotionRender.renderComposition(
        compositionId,
        inputProps,
        outputPath,
        async (percent: number) => {
          try {
            await this.updateTaskAttempt(task, {
              progress: Math.max(10, Math.min(95, percent)),
            });
          } catch {}
        },
        this.attemptSignals.get(task)?.signal,
      );

      this.throwIfAborted(task);
      const buffer = await fs.readFile(outputPath);
      this.logger.log(
        `[generateByRemotion] taskId=${task.id} render complete, buffer=${buffer.length} bytes`,
      );

      await this.updateTaskAttempt(task, { actualEngine: 'remotion' });
      if (this.visualQa?.isConfigured && this.qaGateMode() !== 'off') {
        await this.updateTaskAttempt(task, { stage: 'qa' });
        try {
          const storyboard = Array.isArray(payload?.__storyboard?.scenes)
            ? payload.__storyboard
            : { scenes: Array.isArray(inputProps?.slides) ? inputProps.slides : [] };
          const verdict = await this.reviewRenderedVideo(
            task,
            payload,
            storyboard,
            outputPath,
            0,
            buildSceneTimeline(Array.isArray(inputProps?.slides) ? inputProps.slides : []),
            compositionId === 'TopicVideo'
              ? topicVideoQaTiming(inputProps)
              : { startSec: 0, transitionSec: 0 },
          );
          if (verdict) {
            await this.updateTaskAttempt(task, {
              qaScore: verdict.score,
              qaPassed: verdict.passed,
              qaRounds: 0,
            });
          }
          this.enforceQaGate(verdict, 'remotion');
        } catch (error: any) {
          if (
            error instanceof VideoQaGateError ||
            error instanceof ScienceFactGateError ||
            this.qaGateMode() === 'block'
          ) {
            if (error instanceof ScienceFactGateError) throw error;
            throw error instanceof VideoQaGateError
              ? error
              : new VideoQaGateError(`remotion QA gate error: ${error?.message || 'unknown'}`);
          }
          this.logger.warn(
            `[generateByRemotion] taskId=${task.id} QA warn-only error: ${error?.message || 'unknown'}`,
          );
        }
      }

      // Cleanup intermediate file
      try {
        await fs.unlink(outputPath);
      } catch {}
      return buffer;
    } catch (error: any) {
      this.logger.warn(
        `[generateByRemotion] taskId=${task.id} render failed: ${error?.message || 'unknown'}`,
      );
      throw error;
    } finally {
      // Cleanup temporary narration MP3 files
      await this.remotionRender.cleanupNarrationFiles(inputProps);
    }
  }

  private async generateByThirdParty(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Promise<{
    buffer: Buffer;
    providerTaskId?: string | null;
    sourceVideoUrl?: string | null;
  }> {
    const createUrl = this.resolveProviderUrl(
      process.env.VIDEO_PROVIDER_CREATE_PATH || '/v1/video/tasks',
    );
    const createBody = this.buildProviderCreateBody(task, payload);

    const signal = this.attemptSignals.get(task)?.signal;
    const createRes = await this.fetchWithTimeout(
      createUrl,
      {
        method: 'POST',
        headers: this.buildProviderHeaders(),
        body: JSON.stringify(createBody),
      },
      this.providerRequestTimeoutMs,
      signal,
    );
    if (!createRes.ok) {
      throw new Error(`provider create failed: ${createRes.status}`);
    }

    const createJson = await this.safeParseJson(createRes);
    const directVideoUrl = this.pickFirstString(createJson, this.createVideoUrlPaths);
    if (directVideoUrl) {
      const buffer = await this.downloadRemoteVideo(directVideoUrl, signal);
      return { buffer, providerTaskId: null, sourceVideoUrl: directVideoUrl };
    }

    const providerTaskId = this.pickFirstString(createJson, this.createTaskIdPaths);
    if (!providerTaskId) {
      throw new Error('provider taskId missing');
    }

    task.providerTaskId = providerTaskId;
    await this.updateTaskAttempt(task, { providerTaskId });

    const statusPathTemplate = process.env.VIDEO_PROVIDER_STATUS_PATH || '/v1/video/tasks/{taskId}';
    for (let i = 0; i < this.providerPollMaxTimes; i++) {
      this.throwIfAborted(task);
      await this.sleep(this.providerPollIntervalMs, signal);
      const statusPath = statusPathTemplate.replace('{taskId}', encodeURIComponent(providerTaskId));
      const statusUrl = this.resolveProviderUrl(statusPath);
      const statusRes = await this.fetchWithTimeout(
        statusUrl,
        {
          method: 'GET',
          headers: this.buildProviderHeaders(),
        },
        this.providerRequestTimeoutMs,
        signal,
      );
      if (!statusRes.ok) continue;

      const statusJson = await this.safeParseJson(statusRes);
      const providerStatus = this.normalizeProviderStatus(
        this.pickFirstString(statusJson, this.statusStatePaths),
      );

      const providerProgress = this.pickFirstNumber(statusJson, this.statusProgressPaths);
      if (Number.isFinite(providerProgress)) {
        await this.updateTaskAttempt(task, {
          progress: Math.max(10, Math.min(95, Math.trunc(providerProgress))),
        });
      }

      if (providerStatus === 'failed') {
        const errMsg =
          this.pickFirstString(statusJson, this.statusErrorPaths) || 'provider task failed';
        throw new Error(errMsg);
      }

      if (providerStatus === 'completed') {
        const url = this.pickFirstString(statusJson, this.statusVideoUrlPaths);
        if (!url) throw new Error('provider completed without video url');
        const buffer = await this.downloadRemoteVideo(url, signal);
        return { buffer, providerTaskId, sourceVideoUrl: url };
      }
    }

    throw new Error('provider polling timeout');
  }

  private async downloadRemoteVideo(url: string, signal?: AbortSignal): Promise<Buffer> {
    const downloadUrl = this.assertSafeDownloadUrl(url);
    const response = await this.fetchWithTimeout(
      downloadUrl,
      { method: 'GET' },
      this.downloadTimeoutMs,
      signal,
    );
    if (!response.ok) throw new Error(`download video failed: ${response.status}`);

    const contentLength = Number(response.headers.get('content-length') || '');
    if (Number.isFinite(contentLength) && contentLength > this.downloadMaxBytes) {
      throw new Error(`download video too large: ${contentLength} bytes`);
    }

    const arr = await response.arrayBuffer();
    const buffer = Buffer.from(arr);
    if (buffer.length > this.downloadMaxBytes) {
      throw new Error(`download video exceeds limit: ${buffer.length} bytes`);
    }
    return buffer;
  }

  private async prepareVideoToCache(
    task: VideoGenerationTask,
    buffer: Buffer,
  ): Promise<PreparedVideoCacheFile> {
    await fs.mkdir(this.storageDir, { recursive: true });
    const tempPath = this.attemptOutputPath(task, 'cache-publish.mp4');
    try {
      await fs.writeFile(tempPath, buffer);
      // Normalize full-range yuvj420p to browser-compatible limited-range yuv420p.
      // Transcode only this attempt's temporary file, never the shared cache path.
      const playablePath = await this.dshBridge.ensureBrowserCompatible(tempPath);
      if (playablePath !== tempPath) {
        try {
          await fs.unlink(tempPath);
        } catch (error: any) {
          this.logger.warn(
            `Failed to remove redundant original video ${tempPath}: ${error?.message || error}`,
          );
        }
      }
      return {
        tempPath: playablePath,
        targetPath: path.join(
          this.storageDir,
          `${task.cacheKey}${/\.compat\.mp4$/i.test(playablePath) ? '.compat.mp4' : '.mp4'}`,
        ),
      };
    } catch (error) {
      await fs.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  private async publishPreparedVideo(
    task: VideoGenerationTask,
    prepared: PreparedVideoCacheFile,
    metadata: {
      providerTaskId?: string | null;
      sourceVideoUrl?: string | null;
      completedAt: Date;
      expiresAt: Date;
    },
  ): Promise<string> {
    if (!task.attemptToken) throw new VideoAttemptSupersededError(task.id);
    try {
      this.throwIfAborted(task);
      await this.taskRepo.manager.transaction(async (manager) => {
        // Use a fenced update instead of saving the stale pre-render snapshot, which
        // could overwrite QA/engine fields written during this attempt. The UPDATE
        // holds the DB write lock until commit, so ownership cannot change while
        // the file is promoted; affected=0 must leave the shared cache untouched.
        const result = await manager
          .createQueryBuilder()
          .update(VideoGenerationTask)
          .set({
            status: 'completed',
            stage: 'completed',
            progress: 100,
            providerTaskId: metadata.providerTaskId,
            sourceVideoUrl: metadata.sourceVideoUrl,
            localVideoPath: prepared.targetPath,
            errorMessage: null,
            errorCode: null,
            completedAt: metadata.completedAt,
            expiresAt: metadata.expiresAt,
            approvalStatus: task.approvalStatus || 'pending_approval',
          } as any)
          .where('id = :id AND attemptToken = :attemptToken AND status = :status', {
            id: task.id,
            attemptToken: task.attemptToken,
            status: 'processing',
          })
          .execute();
        if (!result.affected) throw new VideoAttemptSupersededError(task.id);
        await fs.rename(prepared.tempPath, prepared.targetPath);
        await this.writeFilmCredits(task, prepared.targetPath);
      });
      return prepared.targetPath;
    } catch (error) {
      await fs.rm(prepared.tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  /**
   * 逐片 CREDITS 跟着成片落盘。写失败只告警：出处文本已经在任务证据里（qaEvidence.audio.credits），
   * 不能因为一个旁挂文件写不进去就让已经渲染好的成片发布失败。
   */
  private async writeFilmCredits(task: VideoGenerationTask, filmPath: string): Promise<void> {
    const creditsPath = filmCreditsPath(filmPath);
    const credits = normalizeFilmCredits((task.qaEvidence as any)?.audio?.credits);
    try {
      if (!credits) {
        // 这一版成片没走声音栈：同 cacheKey 路径上若留着上一版的 CREDITS，就是一份与成片不符的署名。
        await fs.rm(creditsPath, { force: true });
        return;
      }
      await fs.writeFile(creditsPath, credits, 'utf8');
    } catch (error: any) {
      this.logger.warn(
        `[audioStack] taskId=${task.id} failed to write film credits: ${error?.message || error}`,
      );
    }
  }

  /**
   * 补齐缺失的 CREDITS：这份成片可能是在旁挂文件落地之前发布的，但它的证据里有出处在。
   * 已存在就什么都不做；补写失败只告警，不能因此影响缓存维护节拍。
   */
  private async ensureFilmCredits(task: VideoGenerationTask): Promise<void> {
    const credits = normalizeFilmCredits((task.qaEvidence as any)?.audio?.credits);
    if (!credits || !task.localVideoPath) return;
    const creditsPath = filmCreditsPath(path.resolve(task.localVideoPath));
    try {
      await fs.access(creditsPath);
      return;
    } catch {}
    try {
      await fs.writeFile(creditsPath, credits, 'utf8');
    } catch (error: any) {
      this.logger.warn(
        `[audioStack] taskId=${task.id} failed to backfill film credits: ${error?.message || error}`,
      );
    }
  }

  /** 缓存维护节拍：回收过期成片（含旁挂 CREDITS），并给仍在有效期内的成片补齐 CREDITS。 */
  private async maintainVideoCache(): Promise<void> {
    const now = new Date();
    const completed = await this.taskRepo.find({
      where: { status: 'completed' },
    });
    for (const task of completed) {
      if (!task.expiresAt || task.expiresAt > now) {
        await this.ensureFilmCredits(task);
        continue;
      }
      if (task.localVideoPath) {
        const resolved = path.resolve(task.localVideoPath);
        try {
          await fs.unlink(resolved);
        } catch {}
        try {
          await fs.unlink(filmCreditsPath(resolved));
        } catch {}
        // 历史任务把 .compat.mp4 存进 localVideoPath，对应的原始渲染文件
        // （<cacheKey>.mp4）已无人引用、也不会被上面的删除覆盖，这里一并回收。
        if (/\.compat\.mp4$/i.test(resolved)) {
          const original = resolved.replace(/\.compat\.mp4$/i, '.mp4');
          try {
            await fs.unlink(original);
          } catch {}
          try {
            await fs.unlink(filmCreditsPath(original));
          } catch {}
        }
      }
      await this.taskRepo.delete(task.id);
    }
  }

  private async findReusableTask(
    contentId: number,
    childId: number,
    cacheKey: string,
    renderEngine: VideoRenderEngine,
  ): Promise<VideoGenerationTask | null> {
    const task = await this.taskRepo.findOne({
      where: { contentId, childId, cacheKey, renderEngine },
      order: { createdAt: 'DESC' },
    });
    if (!task) return null;

    // 降级产物不能当缓存复用：cacheKey 声称"声音栈已生效"，这份成片却可能根本没有母带。
    if ((task.qaEvidence as any)?.audio?.degradedTo) return null;

    if (task.status === 'completed') {
      const isExpired = !task.expiresAt || task.expiresAt <= new Date();
      if (!isExpired && task.localVideoPath) {
        try {
          await fs.access(path.resolve(task.localVideoPath));
          return task;
        } catch {}
      }
    }

    if (task.status === 'processing' || task.status === 'pending') {
      return task;
    }

    if (task.status === 'failed' && (task.attemptCount || 0) <= this.maxRetries) {
      task.status = 'pending';
      task.errorMessage = null;
      task.progress = 0;
      return this.taskRepo.save(task);
    }

    return null;
  }

  /**
   * Older lessons only had scene-beat edits written to watch.scene, while the
   * renderer reads visualStory/videoLesson. Sync the current preview text by
   * index before computing the cache key so regeneration never replays stale
   * narration from those legacy fields.
   */
  private syncVideoPayloadFromWatchScene(payload: Record<string, any>): Record<string, any> {
    const watchScenes = Array.isArray(payload?.watchScene?.scenes) ? payload.watchScene.scenes : [];
    if (watchScenes.length === 0) return payload;

    const syncBeats = (beats: any[], textKey: 'onScreenText' | 'caption') =>
      beats.map((beat: any, index: number) => {
        const source = watchScenes[index];
        if (!source) return beat;
        const updated = { ...beat };
        const narration = this.toText(source.narration);
        const onScreenText = this.toText(source.onScreenText || source.title);
        if (narration) updated.narration = narration;
        if (onScreenText) {
          updated[textKey] = onScreenText;
          updated[textKey === 'caption' ? 'onScreenText' : 'caption'] = onScreenText;
        }
        return updated;
      });

    const visualScenes = Array.isArray(payload?.visualStory?.scenes)
      ? payload.visualStory.scenes
      : [];
    const shots = Array.isArray(payload?.videoLesson?.shots) ? payload.videoLesson.shots : [];

    return {
      ...payload,
      ...(visualScenes.length > 0
        ? {
            visualStory: {
              ...payload.visualStory,
              scenes: syncBeats(visualScenes, 'onScreenText'),
            },
          }
        : {}),
      ...(shots.length > 0
        ? {
            videoLesson: {
              ...payload.videoLesson,
              shots: syncBeats(shots, 'caption'),
            },
          }
        : {}),
    };
  }

  private buildPackPayloadFromContent(content: Content): Record<string, any> {
    const raw =
      typeof content.content === 'string' ? this.tryParseJson(content.content) : content.content;
    const lesson = raw && typeof raw === 'object' ? raw : {};
    if (content.source === 'quick_generate' && lesson.__quickGenerate) {
      return { __quickGenerate: lesson.__quickGenerate };
    }
    const steps = Array.isArray((lesson as any).steps) ? (lesson as any).steps : [];

    // New format: has structured steps with modules
    if (steps.length > 0) {
      return this.buildPayloadFromSteps(lesson, content, steps);
    }

    // video_lesson format（quick-generate 产物）：直接带 videoLesson.shots / visualStory.scenes
    const videoLesson = (lesson as any).videoLesson;
    const visualStory = (lesson as any).visualStory;
    if (
      (videoLesson && typeof videoLesson === 'object') ||
      (visualStory && typeof visualStory === 'object')
    ) {
      return {
        title: content.title || lesson.title || '',
        topic: content.topic || lesson.topic || '',
        domain: lesson.domain || content.domain || undefined,
        summary: lesson.summary || content.subtitle || '',
        ageGroup: lesson.ageGroup || content.ageRange || undefined,
        videoLesson: videoLesson || {},
        visualStory: visualStory || {},
        __contentSource: (content as any).source || '',
        __contentType: content.contentType || '',
      };
    }

    // Legacy format: flat content[] array — derive video data from it
    return this.buildPayloadFromLegacyContent(lesson, content);
  }

  private buildPayloadFromSteps(
    lesson: Record<string, any>,
    content: Content,
    steps: any[],
  ): Record<string, any> {
    const stepModule = (id: string) => {
      const item = steps.find((s: any) => s?.id === id);
      return item?.module && typeof item.module === 'object' ? item.module : {};
    };

    const watch = stepModule('watch');
    const listen = stepModule('listen');
    const read = stepModule('read');
    const write = stepModule('write');
    const practice = stepModule('practice');
    const assess = stepModule('assess');
    const domain = lesson.domain || content.domain || undefined;

    return {
      title: content.title || lesson.title || `${content.topic || '课程'} 全方位学习课`,
      topic: content.topic || lesson.topic || '',
      domain,
      summary: lesson.summary || content.subtitle || '',
      ageGroup: lesson.ageGroup || content.ageRange || undefined,
      watchScene: watch.scene || null,
      visualStory: watch.visualStory || {},
      videoLesson: watch.videoLesson || {},
      modules: {
        listening: listen.listening || {},
        reading: read.reading || {},
        writing: write.writing || {},
        ...(write.drawing ? { drawing: write.drawing } : {}),
        ...(write.roleplay ? { roleplay: write.roleplay } : {}),
        ...(write.experiment ? { experiment: write.experiment } : {}),
        game: practice.game || {},
        quiz: assess.quiz || {},
      },
    };
  }

  private buildPayloadFromLegacyContent(
    lesson: Record<string, any>,
    content: Content,
  ): Record<string, any> {
    const contentItems = Array.isArray(lesson.content) ? lesson.content : [];
    const domain = lesson.domain || content.domain || 'language';
    const topic = content.topic || lesson.name || '';

    // 1. Convert legacy story/lesson text into visualStory scenes (paragraph-aware)
    const scenes = this.buildLegacyScenes(contentItems, domain, topic);

    // 2. Build interactive scenes from questions
    const quizScenes = this.buildQuizScenesFromLegacy(contentItems, topic);
    const allScenes = [...scenes, ...quizScenes].slice(0, 12);

    // 3. Extract keywords from lesson content for reading module
    const keywords = contentItems
      .flatMap((item: any) => (Array.isArray(item.keywords) ? item.keywords : []))
      .slice(0, 12)
      .map((k: any) => String(k));

    // 4. Extract questions for quiz module
    const questions = contentItems
      .flatMap((item: any) => (Array.isArray(item.questions) ? item.questions : []))
      .slice(0, 8);

    // 5. Extract game items for matching pairs
    const gamePairs = this.extractGamePairsFromLegacy(contentItems);

    return {
      title: content.title || lesson.name || `${topic} 全方位学习课`,
      topic,
      domain,
      summary: Array.isArray(lesson.objectives)
        ? lesson.objectives.join('；')
        : content.subtitle || '',
      ageGroup: lesson.ageRange || content.ageRange || undefined,
      watchScene: null,
      visualStory: allScenes.length > 0 ? { scenes: allScenes, style: 'colorful-educational' } : {},
      videoLesson: this.buildLegacyVideoLesson(contentItems, topic),
      modules: {
        listening: {},
        reading: keywords.length > 0 ? { keywords, goal: `学习${topic}的关键词语` } : {},
        writing: {},
        game: gamePairs.length > 0 ? { matchingPairs: gamePairs } : {},
        quiz: questions.length > 0 ? { questions, title: `${topic}小测验` } : {},
      },
    };
  }

  /** Split legacy story text into paragraph-aware scenes with enriched metadata */
  private buildLegacyScenes(
    contentItems: any[],
    domain: string,
    topic: string,
  ): Record<string, any>[] {
    return contentItems
      .filter((item: any) => item.type === 'story' || item.type === 'lesson')
      .flatMap((item: any) => {
        const text = item.text || item.title || '';
        // Split by paragraphs first, then fall back to sentence boundaries
        let segments = text.split(/\n\n|\n/).filter((s: string) => s.trim().length > 5);
        if (segments.length < 2) {
          segments = text.split(/[。！？]/).filter((s: string) => s.trim().length > 3);
        }

        return segments.slice(0, 8).map((segment: string, idx: number) => {
          const trimmed = segment.trim();
          const characters = this.extractCharactersFromText(trimmed);
          const items = this.extractItemsFromText(trimmed);
          const keyPhrase = this.extractKeyPhrase(trimmed, topic);
          const templateId =
            suggestTemplateByDomain(domain, trimmed) ||
            suggestTemplateByDomain(domain, topic) ||
            undefined;

          return {
            scene: item.title || `${topic}·场景${idx + 1}`,
            imagePrompt: `${topic}场景：${trimmed.slice(0, 50)}，卡通教育风格，明亮色彩`,
            narration:
              trimmed.endsWith('。') || trimmed.endsWith('！') || trimmed.endsWith('？')
                ? trimmed
                : `${trimmed}。`,
            onScreenText: keyPhrase,
            durationSec: Math.max(8, Math.min(18, trimmed.length / 4)),
            animationTemplate: templateId,
            animationParams: {
              bgType: this.inferLegacyBgType(trimmed),
              characters: characters.length > 0 ? characters : ['老师', '小朋友'],
              items: items.length > 0 ? items : undefined,
            },
          };
        });
      });
  }

  /** Convert quiz questions into interactive "thinking" scenes */
  private buildQuizScenesFromLegacy(contentItems: any[], _topic: string): Record<string, any>[] {
    const questions = contentItems
      .flatMap((item: any) => (Array.isArray(item.questions) ? item.questions : []))
      .slice(0, 3);

    return questions
      .map((q: any, idx: number) => {
        const questionText = String(q?.q || q?.question || '').trim();
        if (!questionText) return null;

        return {
          scene: `小问题${idx + 1}`,
          imagePrompt: `思考时间：${questionText.slice(0, 30)}，小朋友在思考，问号气泡`,
          narration: `小朋友，动动小脑筋想一想：${questionText}`,
          onScreenText: `🤔 ${questionText.slice(0, 12)}`,
          durationSec: 10,
          animationTemplate: 'language.story-scene',
          animationParams: {
            bgType: 'indoor',
            characters: ['小朋友'],
            items: ['问号', '书本'],
          },
        };
      })
      .filter(Boolean);
  }

  /** Extract character names from text using Chinese keyword detection */
  private extractCharactersFromText(text: string): string[] {
    const characterPatterns: [RegExp, string][] = [
      [/(猫|小猫|猫咪)/, '小猫'],
      [/(狗|小狗|狗狗)/, '小狗'],
      [/(鸟|小鸟)/, '小鸟'],
      [/(鱼|小鱼)/, '小鱼'],
      [/(兔|小兔|兔子)/, '小兔子'],
      [/(鸡|小鸡|母鸡|公鸡)/, '小鸡'],
      [/(鸭|小鸭)/, '小鸭'],
      [/(猪|小猪)/, '小猪'],
      [/(牛|奶牛)/, '奶牛'],
      [/(羊|小羊)/, '小羊'],
      [/(马|小马)/, '小马'],
      [/(熊|小熊|熊猫)/, '小熊'],
      [/(老师|教师)/, '老师'],
      [/(小朋友|孩子|宝宝)/, '小朋友'],
      [/(爸爸|妈妈|家人)/, '爸爸妈妈'],
    ];

    const found: string[] = [];
    for (const [regex, label] of characterPatterns) {
      if (regex.test(text) && !found.includes(label)) found.push(label);
    }
    return found.slice(0, 6);
  }

  /** Extract visual items/objects from text */
  private extractItemsFromText(text: string): string[] {
    const itemPatterns: [RegExp, string][] = [
      [/(太阳)/, '太阳'],
      [/(月亮)/, '月亮'],
      [/(星星)/, '星星'],
      [/(花|花朵|樱花)/, '花'],
      [/(树|树木|大树)/, '树'],
      [/(草|小草)/, '草'],
      [/(水|河|海|湖)/, '水'],
      [/(云|白云)/, '云'],
      [/(雨|下雨)/, '雨'],
      [/(雪|下雪)/, '雪'],
      [/(风|大风)/, '风'],
      [/(苹果)/, '苹果'],
      [/(香蕉)/, '香蕉'],
      [/(西瓜)/, '西瓜'],
      [/(蝴蝶)/, '蝴蝶'],
      [/(蜜蜂)/, '蜜蜂'],
      [/(蚂蚁)/, '蚂蚁'],
      [/(球|皮球)/, '球'],
      [/(书|书本)/, '书'],
      [/(笔|铅笔|画笔)/, '笔'],
      [/(积木)/, '积木'],
      [/(气球)/, '气球'],
    ];

    const found: string[] = [];
    for (const [regex, label] of itemPatterns) {
      if (regex.test(text) && !found.includes(label)) found.push(label);
    }
    return found.slice(0, 6);
  }

  /** Extract the most representative short phrase from text for on-screen display */
  private extractKeyPhrase(text: string, topic: string): string {
    // Try to find a quoted phrase
    const quoted = text.match(/[""']([^""']{2,12})[""']/);
    if (quoted?.[1]) return quoted[1];

    // Try to find a colon-labeled key fact
    const colon = text.match(/([^\u4e00-\u9fff]?)([\u4e00-\u9fff]{2,8})[:：]/);
    if (colon?.[2]) return colon[2];

    // Fall back to first meaningful Chinese phrase
    const phrases = text.match(/[\u4e00-\u9fff]{2,12}/g) || [];
    const meaningful = phrases.find((p) => !['小朋友', '我们', '一起', '看看', '今天'].includes(p));
    return meaningful?.slice(0, 12) || topic.slice(0, 12) || '学习中';
  }

  /** Build videoLesson shots from legacy content */
  private buildLegacyVideoLesson(contentItems: any[], topic: string): Record<string, any> {
    const storyItems = contentItems.filter(
      (item: any) => item.type === 'story' || item.type === 'lesson',
    );
    if (storyItems.length === 0) return {};

    const shots = storyItems.slice(0, 6).map((item: any, idx: number) => {
      const text = String(item.text || item.title || '').trim();
      const firstSentence = text.split(/[。！？]/)[0]?.trim() || text.slice(0, 60);
      return {
        shot: item.title || `片段${idx + 1}`,
        narration: firstSentence.length > 60 ? `${firstSentence.slice(0, 57)}...` : firstSentence,
        caption: (item.title || firstSentence).slice(0, 12),
        durationSec: Math.max(8, Math.min(18, firstSentence.length / 4)),
      };
    });

    return shots.length > 0
      ? {
          title: `${topic}动画课`,
          durationSec: shots.reduce((s: number, sh: any) => s + (sh.durationSec || 10), 0),
          shots,
        }
      : {};
  }

  /** Extract matching pairs from legacy game content blocks */
  private extractGamePairsFromLegacy(contentItems: any[]): Array<{ left: string; right: string }> {
    const gameBlocks = contentItems.filter(
      (item: any) => item.type === 'game' || item.type === 'activity',
    );
    const pairs: Array<{ left: string; right: string }> = [];

    for (const block of gameBlocks) {
      const examples = Array.isArray(block.examples) ? block.examples : [];
      for (const ex of examples) {
        if (ex && typeof ex === 'object') {
          const entries = Object.entries(ex).slice(0, 4);
          for (const [key, value] of entries) {
            if (key && value) {
              pairs.push({
                left: String(key).slice(0, 12),
                right: String(value).slice(0, 12),
              });
            }
          }
        }
      }

      const categories = Array.isArray(block.categories) ? block.categories : [];
      for (const cat of categories.slice(0, 4)) {
        if (typeof cat === 'string' && cat.includes(':')) {
          const [left, right] = cat.split(':').map((s) => s.trim());
          if (left && right) pairs.push({ left: left.slice(0, 12), right: right.slice(0, 12) });
        }
      }
    }

    return pairs.slice(0, 8);
  }

  /** Infer background type from text content */
  private inferLegacyBgType(text: string): string {
    if (/(夜|晚上|星星|月亮|黑夜|睡觉)/.test(text)) return 'night';
    if (/(春|花开|发芽|播种)/.test(text)) return 'spring';
    if (/(夏|热|太阳大|游泳|西瓜)/.test(text)) return 'summer';
    if (/(秋|落叶|丰收|果实)/.test(text)) return 'autumn';
    if (/(冬|雪|冷|棉袄)/.test(text)) return 'winter';
    if (/(教室|课堂|室内|家|房间|厨房)/.test(text)) return 'indoor';
    return 'day';
  }

  private async computeCacheKey(
    content: Content,
    payload: Record<string, any>,
    engine?: VideoRenderEngine,
  ): Promise<string> {
    const hasWhiteboard = this.payloadHasWhiteboard(payload);
    const whiteboardAssetHashes = hasWhiteboard
      ? await this.hashWhiteboardSourceAssets(payload)
      : {};
    const visualStyleIds = this.visualStyleCacheIds(payload);
    const seed = JSON.stringify({
      contentId: content.id,
      updatedAt: content.updatedAt || '',
      payload,
      // 源图路径不变但文件内容改变时，也必须重新出片。
      whiteboardAssetHashes,
      // 通用页改为按主体解析图片，不能复用旧的序号图标成片。
      slideItemVersion: 2,
      // 渲染器版本进 key：同一份分镜换了渲染语法（2D → 3D 舞台）必须重新出片
      rendererVersion: hasWhiteboard
        ? `${RENDERER_SCHEMA_VERSION}+${WHITEBOARD_RENDERER_VERSION}+${ART_WHITEBOARD_RENDERER_VERSION}+${TEACHING_WHITEBOARD_RENDERER_VERSION}`
        : RENDERER_SCHEMA_VERSION,
      // 声音栈与确定性门禁同样改产物：开关、版本、门禁模式任何一项变化都重新出片。
      audioStack: {
        version: AUDIO_STACK_VERSION,
        enabled: this.audioStack?.isConfigured === true,
        music: String(process.env.VIDEO_MUSIC || 'on').trim().toLowerCase() !== 'off',
        foley: String(process.env.VIDEO_FOLEY || 'on').trim().toLowerCase() !== 'off',
      },
      deterministicGates: {
        version: DETERMINISTIC_QA_VERSION,
        modes: this.deterministicGates?.modes() ?? null,
      },
      // 字幕停留改的是配音本身（页间插静音）与场景时长：开关或算法一变，
      // 同一份分镜的成片就不同，必须重新出片。
      subtitleHold: {
        version: SUBTITLE_HOLD_VERSION,
        enabled: String(process.env.SUBTITLE_HOLD ?? 'on').trim().toLowerCase() !== 'off',
      },
      // 风格规格变了素材就要重画：只有声明了非默认风格才加维度，
      // 未声明或只用默认风格时 seed 与改造前逐字一致（旧缓存不失效）。
      ...(visualStyleIds.length > 0
        ? {
            visualStyle: {
              version: VISUAL_STYLE_VERSION,
              ids: visualStyleIds,
            },
          }
        : {}),
      // 只有 Blender 任务加入这组维度：模板、资产、质量、分辨率、worker 版本
      // 任何一项变化都必须重新渲染序列帧，不能复用旧的 2D/3D MP4。
      ...(engine === BLENDER_ENGINE
        ? {
            blender: blenderCacheSeed({
              templateIds: this.blenderCacheTemplateIds(payload),
            }),
          }
        : {}),
    });
    return createHash('sha1').update(seed).digest('hex');
  }

  /**
   * 声明了非默认视觉风格的 id + 版本（去重排序）。
   * 与 blenderCacheTemplateIds 一样同时看原始分镜与 watchScene 兜底。
   */
  private visualStyleCacheIds(
    payload: Record<string, any>,
  ): Array<{ id: string; version: string }> {
    const scenes = [
      ...(Array.isArray(payload?.__storyboard?.scenes) ? payload.__storyboard.scenes : []),
      ...this.effectiveWatchScenes(payload),
    ];
    const ids = new Set<string>();
    for (const scene of scenes) {
      const raw = scene?.styleId ?? scene?.visual?.styleId;
      const id = normalizeVisualStyleId(raw);
      if (!id || id === DEFAULT_VISUAL_STYLE_ID) continue;
      ids.add(id);
    }
    return Array.from(ids)
      .sort()
      .map((id) => ({ id, version: VISUAL_STYLES[id as keyof typeof VISUAL_STYLES].version }));
  }

  /** 缓存 key 只关心会用到的模板集合，不读取 worker 实时状态。 */
  private blenderCacheTemplateIds(payload: Record<string, any>): string[] {
    const scenes = [
      ...(Array.isArray(payload?.__storyboard?.scenes) ? payload.__storyboard.scenes : []),
      ...this.effectiveWatchScenes(payload),
    ];
    const ids = new Set<string>();
    for (const scene of scenes) {
      const declared = declaredAction3D(scene);
      const motion = String(declared?.action3d?.motion || '')
        .trim()
        .toLowerCase();
      if (!motion) continue;
      const templateIds = templateIdsForMotion(motion);
      // 未登记的 motion 仍要进 key：分镜改动作后必须重新出片，不能复用旧序列帧。
      if (templateIds.length === 0) ids.add(`unknown-motion:${motion.slice(0, 40)}`);
      for (const templateId of templateIds) ids.add(templateId);
    }
    return Array.from(ids).sort();
  }

  private effectiveWatchScenes(payload?: Record<string, any>): Record<string, any>[] {
    if (!payload || typeof payload !== 'object') return [];
    if (Array.isArray(payload.watchScene?.scenes) && payload.watchScene.scenes.length > 0) {
      return payload.watchScene.scenes;
    }
    if (Array.isArray(payload.visualStory?.scenes) && payload.visualStory.scenes.length > 0) {
      return payload.visualStory.scenes;
    }
    return [];
  }

  private isTeachingWhiteboardScene(scene: Record<string, any>): boolean {
    const id = this.toText(
      scene?.visual?.templateId,
      this.toText(scene?.animationTemplate?.id, this.toText(scene?.animationTemplate)),
    );
    return (
      id === MATH_WHITEBOARD_TEMPLATE_ID ||
      id === SCIENCE_WHITEBOARD_TEMPLATE_ID ||
      scene?.sceneRole === 'math-whiteboard-explain' ||
      scene?.sceneRole === 'science-whiteboard-process'
    );
  }

  private isWhiteboardScene(scene: Record<string, any>): boolean {
    const id = this.toText(
      scene?.visual?.templateId,
      this.toText(scene?.animationTemplate?.id, this.toText(scene?.animationTemplate)),
    );
    return (
      this.isTeachingWhiteboardScene(scene) ||
      id === WHITEBOARD_TEMPLATE_ID ||
      id === ART_WHITEBOARD_TEMPLATE_ID
    );
  }

  private whiteboardParamsForScene(scene: Record<string, any>): Record<string, any> {
    const params = scene?.visual?.templateParams || scene?.animationParams;
    return params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  }

  private async hashWhiteboardSourceAssets(
    payload: Record<string, any>,
  ): Promise<Record<string, string>> {
    const sources = new Set<string>();
    for (const scene of this.effectiveWatchScenes(payload)) {
      if (!this.isWhiteboardScene(scene)) continue;
      const sourceImage = this.toText(this.whiteboardParamsForScene(scene).sourceImage);
      if (sourceImage) sources.add(sourceImage);
    }

    const remotionDir = resolveRemotionProjectDir();
    const backendPublicDir = path.resolve(__dirname, '../../../public');
    const hashes: Record<string, string> = {};
    for (const sourceImage of sources) {
      try {
        const sourcePath = resolveWhiteboardSourcePath(sourceImage, remotionDir, backendPublicDir);
        const buffer = await fs.readFile(sourcePath);
        hashes[sourceImage] = createHash('sha1').update(buffer).digest('hex');
      } catch (error: any) {
        hashes[sourceImage] = `unavailable:${error?.message || 'unknown error'}`;
      }
    }
    return hashes;
  }

  private payloadHasWhiteboard(payload?: Record<string, any>): boolean {
    return this.effectiveWatchScenes(payload).some((scene) => this.isWhiteboardScene(scene));
  }

  private resolveProviderName(engine: RenderAttemptEngine): string {
    if (engine === 'agent-remotion') {
      return 'remotion-agent';
    }
    if (engine === 'dynamic-remotion') {
      return 'remotion-dynamic';
    }
    if (engine === 'hyperframes') {
      return String(process.env.HYPERFRAMES_PROVIDER_NAME || 'hyperframes').trim();
    }
    if (engine === 'remotion') {
      return 'remotion';
    }
    if (engine === 'dsh') {
      return 'dsh';
    }
    if (engine === BLENDER_ENGINE) {
      return 'blender-3d';
    }
    return String(process.env.VIDEO_PROVIDER_NAME || 'third_party').trim();
  }

  private normalizeRenderEngine(value: unknown): VideoRenderEngine {
    return normalizeRenderEngineValue(value);
  }

  private resolveEngineOrder(
    engine: VideoRenderEngine,
    payload?: Record<string, any>,
  ): RenderAttemptEngine[] {
    const base = this.baseEngineOrder(engine);
    const hasWhiteboard = this.payloadHasWhiteboard(payload);
    // 白板必须走 TopicVideo 原生模板；dynamic/agent 生成的组件不认识白板契约。
    // 显式 agent/dsh/hyperframes 仍然尊重调用方，只有 auto 和 remotion 调整顺序。
    if (hasWhiteboard && (engine === 'auto' || engine === 'remotion')) {
      return ['remotion', ...base.filter((item) => item !== 'remotion')];
    }
    // 连续镜头（默认 renderMode）只有 TopicVideo 原生模板实现：dynamic-remotion
    // 的内嵌 stage 模板没有 ContinuousScene，主体真动永远不生效，成片回退
    // 图标圆圈+素材缺失占位（2027-01-02 线上鲨鱼课实测）。连续模式下
    // remotion 必须排第一，dynamic 只作失败兜底；显式指定引擎仍尊重调用方。
    if ((engine === 'auto' || engine === 'remotion')
      && String(process.env.VIDEO_RENDER_MODE || '').trim().toLowerCase() !== 'slides') {
      return ['remotion', ...base.filter((item) => item !== 'remotion')];
    }
    // 显式指定引擎时尊重调用方；只有 auto 才为了 3D 幕调整顺序
    if (engine !== 'auto') return base;
    if (!this.shouldPreferBuiltInTemplate(payload)) return base;
    // 3D 动作幕（滑梯/拍球）只有内置模板演得出来：agent 引擎是让模型自己写一份
    // GeneratedLesson.tsx，它不知道 action3d 的存在。不把 dynamic-remotion 提前，
    // 3D 分支在默认配置下永远不会被走到（默认顺序里 agent-remotion 排第一）。
    return ['dynamic-remotion', ...base.filter((item) => item !== 'dynamic-remotion')];
  }

  /**
   * 分镜里是否有需要三维演出的幕。
   * 判据用 scene-interaction 的 hasThreeMotionCue，与分镜推导共用同一套正则，
   * 避免"分镜判成 3D、引擎却走 agent"的空转。
   */
  private shouldPreferBuiltInTemplate(payload?: Record<string, any>): boolean {
    if (
      String(process.env.VIDEO_3D_STAGE ?? 'on')
        .trim()
        .toLowerCase() === 'off'
    )
      return false;
    const scenes = Array.isArray(payload?.__storyboard?.scenes) ? payload.__storyboard.scenes : [];
    return scenes.some((scene: Record<string, any>) => {
      const text = `${scene?.visualDescription || ''} ${scene?.narration || ''}`;
      return hasThreeMotionCue(text) !== null;
    });
  }

  private baseEngineOrder(engine: VideoRenderEngine): RenderAttemptEngine[] {
    return baseEngineOrderFor(engine);
  }

  private isThirdPartyEnabled(): boolean {
    const baseUrl = String(process.env.VIDEO_PROVIDER_BASE_URL || '').trim();
    const mode = String(process.env.VIDEO_PROVIDER_MODE || 'hybrid')
      .trim()
      .toLowerCase();
    return !!baseUrl && mode !== 'off' && mode !== 'local_only';
  }

  private resolveProviderUrl(relativePath: string): string {
    const baseUrl = String(process.env.VIDEO_PROVIDER_BASE_URL || '').trim();
    if (!baseUrl) throw new Error('VIDEO_PROVIDER_BASE_URL not configured');
    return new URL(relativePath, baseUrl).toString();
  }

  private buildProviderHeaders(): Record<string, string> {
    const apiKey = String(process.env.VIDEO_PROVIDER_API_KEY || '').trim();
    return {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...this.extraProviderHeaders,
    };
  }

  private buildProviderCreateBody(
    task: VideoGenerationTask,
    payload: Record<string, any>,
  ): Record<string, any> {
    const mode = String(process.env.VIDEO_PROVIDER_CREATE_BODY_MODE || 'generic')
      .trim()
      .toLowerCase();

    if (mode === 'raw_payload') {
      return payload;
    }
    if (mode === 'wrapped_payload') {
      const inputKey =
        String(process.env.VIDEO_PROVIDER_CREATE_INPUT_KEY || 'input').trim() || 'input';
      return {
        [inputKey]: payload,
        metadata: {
          contentId: task.contentId,
          childId: task.childId,
          cacheKey: task.cacheKey,
        },
      };
    }

    return {
      title: payload.title,
      topic: payload.topic,
      summary: payload.summary,
      watchScene: payload.watchScene || null,
      visualStory: payload.visualStory || {},
      videoLesson: payload.videoLesson || {},
      modules: payload.modules || {},
      metadata: {
        contentId: task.contentId,
        childId: task.childId,
        cacheKey: task.cacheKey,
      },
    };
  }

  private assertSafeDownloadUrl(rawUrl: string): string {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('invalid download url');
    }

    const protocol = parsed.protocol.toLowerCase();
    const allowHttp = this.allowHttpDownload;
    if (protocol !== 'https:' && !(allowHttp && protocol === 'http:')) {
      throw new Error(`download protocol not allowed: ${protocol}`);
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) {
      throw new Error('download host missing');
    }

    if (this.downloadHostAllowlist.length > 0) {
      const allowed = this.downloadHostAllowlist.some((item) => {
        const normalized = item.toLowerCase();
        return hostname === normalized || hostname.endsWith(`.${normalized}`);
      });
      if (!allowed) {
        throw new Error(`download host not in allowlist: ${hostname}`);
      }
    }

    if (!this.allowPrivateDownloadHosts && this.isPrivateHost(hostname)) {
      throw new Error(`download host is private or local: ${hostname}`);
    }

    return parsed.toString();
  }

  private isPrivateHost(hostname: string): boolean {
    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname === '0.0.0.0') {
      return true;
    }

    if (
      hostname === '::1' ||
      hostname.startsWith('fe80:') ||
      hostname.startsWith('fc') ||
      hostname.startsWith('fd')
    ) {
      return true;
    }

    const v4 = hostname.split('.').map((part) => Number(part));
    if (v4.length === 4 && v4.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      const [a, b] = v4;
      if (a === 10 || a === 127 || a === 0) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
    }

    return false;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    parentSignal?: AbortSignal,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = parentSignal
      ? AbortSignal.any([parentSignal, controller.signal])
      : controller.signal;
    try {
      return await fetch(url, { ...init, signal });
    } catch (error: any) {
      if (error?.name === 'AbortError') {
        throw new Error(`request timeout (${timeoutMs}ms)`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private normalizeProviderStatus(statusRaw?: string): ProviderStatus {
    const status = String(statusRaw || '')
      .trim()
      .toLowerCase();
    if (!status) return 'unknown';
    if (['queued', 'pending', 'waiting'].includes(status)) return 'queued';
    if (['running', 'processing', 'in_progress', 'started', 'progress'].includes(status))
      return 'processing';
    if (['completed', 'done', 'success', 'succeeded', 'finished'].includes(status))
      return 'completed';
    if (['failed', 'error', 'canceled', 'cancelled', 'timeout'].includes(status)) return 'failed';
    return 'unknown';
  }

  private pickFirstString(source: any, paths: string[]): string | null {
    for (const keyPath of paths) {
      const value = this.readPath(source, keyPath);
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  }

  private pickFirstNumber(source: any, paths: string[]): number | null {
    for (const keyPath of paths) {
      const value = this.readPath(source, keyPath);
      const number = Number(value);
      if (Number.isFinite(number)) return number;
    }
    return null;
  }

  private readPath(source: any, keyPath: string): any {
    return String(keyPath)
      .split('.')
      .reduce(
        (acc: any, key: string) => (acc && typeof acc === 'object' ? acc[key] : undefined),
        source,
      );
  }

  private resolvePathList(envKey: string, fallback: string[]): string[] {
    const parsed = this.parseCsv(process.env[envKey]);
    return parsed.length > 0 ? parsed : fallback;
  }

  private parseCsv(value: any): string[] {
    if (typeof value !== 'string') return [];
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => !!item);
  }

  private parseHeaderMap(raw: any): Record<string, string> {
    if (typeof raw !== 'string' || !raw.trim()) return {};
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};

      return Object.entries(parsed).reduce(
        (acc, [key, value]) => {
          const headerKey = String(key || '').trim();
          if (!headerKey) return acc;
          acc[headerKey] = String(value ?? '');
          return acc;
        },
        {} as Record<string, string>,
      );
    } catch {
      this.logger.warn('VIDEO_PROVIDER_EXTRA_HEADERS_JSON is not valid JSON');
      return {};
    }
  }

  private tryParseJson(text: string): Record<string, any> | null {
    if (!text || typeof text !== 'string') return null;
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  private async safeParseJson(response: Response): Promise<Record<string, any>> {
    try {
      const body = await response.json();
      return body && typeof body === 'object' ? body : {};
    } catch {
      return {};
    }
  }

  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const error = new Error('video task cancelled');
        error.name = 'VideoTaskDeadlineError';
        reject(error);
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        const error = new Error('video task cancelled');
        error.name = 'VideoTaskDeadlineError';
        reject(error);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  private toInt(value: any, fallback: number, min: number, max: number): number {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(num)));
  }

  private toText(value: any, fallback = ''): string {
    if (value == null) return fallback;
    const text = String(value).replace(/\s+/g, ' ').trim();
    return text || fallback;
  }

  private toBool(value: any, fallback: boolean): boolean {
    if (value == null) return fallback;
    const normalized = String(value).trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
    if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
    return fallback;
  }
}
