import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash, randomUUID } from 'crypto';
import { AgentExecutorService } from '../../agent-framework/agents/agent-executor.service';
import { ToolRegistryService } from '../../agent-framework/tools/tool-registry.service';
import { hostToolsEnabled } from '../../agent-framework/tools/host-tool-policy';
import { LlmClientService } from '../../agent-framework/llm/llm-client.service';
import { extractJsonObject, type AgentContext, type LlmMessage } from '../../agent-framework/core';
import { videoAuthorDefinition } from '../../agent-framework/agents/definitions/video-author.agent';
import { readCompleteStillsEvidence, validateCandidateFrames } from '../../agent-framework/tools/impl/render-stills';
import type { VideoStoryboard } from '../../agent-framework/tools/impl/generate-video-content';
import type { VideoGenerationTask } from '../../database/entities/video-generation-task.entity';
import { RemotionRenderService } from './remotion-render.service';
import { resolveVoiceForRole } from './video/voice-roles';
import { buildSceneTimeline, RENDERED_QA_VERSION, type SceneTimelineEntry, type VisualQaVerdict } from './visual-qa.service';
import { VideoGenerationAgentService } from './video-generation-agent.service';
import {
  AUTHOR_CONTRACT_TS,
  AUTHOR_GENERATED_LESSON_TSX,
  AUTHOR_INDEX_TS,
  AUTHOR_MOTION_HELPERS_TS,
  AUTHOR_PART_FOCUS_TSX,
  AUTHOR_SAFE_TEXT_TSX,
  AUTHOR_SCENE_CHROME_TSX,
  AUTHOR_SCIENCE_STAGE_TSX,
  buildAuthorRootTsx,
  validateAuthorSource,
  validateAuthorTaskDir,
  type AuthorLessonProps,
  type AuthorScene,
} from './video/author-contract';
import { compileLessonPlans, SCENE_PLAN_VERSION, summarizeScenePlans } from './video/scene-plan';
import type { ScenePlan, ScenePlanMetrics } from './video/scene-plan';
import { VISUAL_LEXICON } from './video/visual-lexicon';
import { VERB_PRIMITIVES } from './video/transform-primitives';
import {
  AGENT_MIN_BUDGET_MS,
  FINAL_OUTPUT_RESERVE_MS,
  VideoBudget,
  VideoStageError,
  isDeadlineError,
  throwIfVideoAborted,
} from './video-reliability';

export type AuthorCandidateEvidence = {
  taskDir: string;
  candidateId: string;
  sourceHash: string;
  propsHash: string;
  scenePlan: ScenePlanMetrics;
};

type AuthorCandidate = {
  id: string;
  sourceHash: string;
  propsHash: string;
  authorVersion: string;
  contractErrors: string[];
  frames: string[];
  score: number | null;
  passed: boolean | null;
  blockers: number;
  majors: number;
  verdict?: VisualQaVerdict;
  finalVerdict?: VisualQaVerdict;
  /** 生成 finalVerdict 时的终检抽帧口径版本；与 RENDERED_QA_VERSION 不一致即视为过期证据。 */
  finalQaVersion?: number;
  stillsRounds: number;
  createdAt: string;
};

type AuthorCheckpoint = {
  version: 2;
  propsHash: string;
  authorVersion: string;
  best: AuthorCandidate;
  candidates: AuthorCandidate[];
  stillsRounds: number;
};

const AUTHOR_PIPELINE_POLICY = [
  'manual-render-stills:deny',
  'visual-qa-budget:remaining-35pct-min-120s',
  'checkpoint-frames:final-qa-threepoints-plus-semantic-risk',
  'science-starter:validate-before-author',
].join('\n');

/**
 * 视觉语法（素材词典 + 动作词表）的内容签名。§9.7.8.4 要求这两张数据表的变化
 * 必须让旧候选失效：数据变了 → 同一份 props 该画出不同的画面，旧候选不再代表
 * 当前语法。用内容哈希而不是手写版本号，避免"改了词典忘了升版本"的静默失效。
 */
const VISUAL_GRAMMAR_SIGNATURE = createHash('sha1')
  .update(JSON.stringify(VISUAL_LEXICON))
  .update(JSON.stringify(VERB_PRIMITIVES.map((rule) => [rule.primitive, rule.pattern.source, rule.pattern.flags])))
  .digest('hex')
  .slice(0, 12);

const AUTHOR_VERSION = createHash('sha1')
  .update(
    [
      AUTHOR_PIPELINE_POLICY,
      `scene-plan:v${SCENE_PLAN_VERSION}`,
      `visual-grammar:${VISUAL_GRAMMAR_SIGNATURE}`,
      videoAuthorDefinition.buildSystemPrompt({
        ageGroup: '5-6',
        conversationId: 'version',
        messages: [],
        depth: 0,
        metadata: {},
      }),
      AUTHOR_CONTRACT_TS,
      AUTHOR_MOTION_HELPERS_TS,
      AUTHOR_PART_FOCUS_TSX,
      AUTHOR_SAFE_TEXT_TSX,
      AUTHOR_SCENE_CHROME_TSX,
      AUTHOR_SCIENCE_STAGE_TSX,
      AUTHOR_GENERATED_LESSON_TSX,
      AUTHOR_INDEX_TS,
    ].join('\n'),
  )
  .digest('hex');

const AUTHOR_ASSET_POLICY = 'local' as const;
const LEASE_TTL_MS = 90_000;
const CHECKPOINT_TTL_MS = 72 * 60 * 60 * 1000;

@Injectable()
export class AgentRemotionService {
  private readonly logger = new Logger(AgentRemotionService.name);
  private readonly authorTimeoutMs = this.intEnv(
    'AGENT_REMOTION_TIMEOUT_MS',
    10 * 60 * 1000,
    60_000,
    30 * 60 * 1000,
  );
  private readonly authorMaxTokens = this.intEnv('LLM_AUTHOR_MAX_TOKENS', 32000, 4096, 128000);

  constructor(
    private readonly executor: AgentExecutorService,
    private readonly toolRegistry: ToolRegistryService,
    private readonly llmClient: LlmClientService,
    private readonly remotionRender: RemotionRenderService,
    private readonly videoGenerationAgent: VideoGenerationAgentService,
  ) {}

  get isAvailable(): boolean {
    // 实验开关：默认关闭，显式 VIDEO_AGENT_REMOTION=on 才启用（见 docs/design/ai-course-video-quality-analysis.md §5.1）
    return (
      String(process.env.VIDEO_AGENT_REMOTION || '').trim().toLowerCase() === 'on' &&
      hostToolsEnabled() &&
      this.llmClient.isConfigured
    );
  }

  async renderToVideo(
    task: VideoGenerationTask,
    payload: Record<string, any>,
    outputPath: string,
    onProgress?: (percent: number) => void,
    signal?: AbortSignal,
  ): Promise<{
    stillsRounds: number;
    sceneTimeline: SceneTimelineEntry[];
    candidateEvidence: AuthorCandidateEvidence;
  }> {
    throwIfVideoAborted(signal);
    const topic = String(payload?.topic || '');
    const storyboard = payload?.__storyboard as VideoStoryboard | undefined;
    if (!topic || !Array.isArray(storyboard?.scenes) || !storyboard.scenes.length) {
      throw new VideoStageError('preflight_failed', 'agent-remotion: missing topic or storyboard', false);
    }

    const budget = VideoBudget.fromTask(task, this.intEnv('VIDEO_TASK_DEADLINE_MS', 30 * 60 * 1000, 60_000, 90 * 60 * 1000));
    const authorBudgetMs = budget.authorBudgetMs(this.authorTimeoutMs);
    if (authorBudgetMs < AGENT_MIN_BUDGET_MS) {
      throw new VideoStageError(
        'budget_exhausted',
        `agent-remotion needs ${AGENT_MIN_BUDGET_MS / 60000}min authoring budget plus ${FINAL_OUTPUT_RESERVE_MS / 60000}min output reserve`,
      );
    }
    const authorBudget = new VideoBudget(authorBudgetMs);
    const remotionDir = this.remotionRender.remotionProjectDir;
    const baseKey = createHash('sha1').update(task.cacheKey || `task-${task.id}`).digest('hex').slice(0, 10);
    const baseName = `task-${task.id}-${baseKey}`;
    const publicTaskDir = path.join(remotionDir, 'public', '.generated', 'remotion-tasks', baseName);
    const publicTaskRel = `.generated/remotion-tasks/${baseName}`;
    const compositionId = `AgentLesson${task.id}`;
    const preserve = process.env.REMOTION_PRESERVE_FAILED_TASK_DIR === 'true';
    let taskDir = '';
    let ownsLease = false;
    let leaseHeartbeat: NodeJS.Timeout | undefined;
    const leaseOwner = randomUUID();

    await this.cleanupExpiredArtifacts(remotionDir);
    await fs.mkdir(publicTaskDir, { recursive: true });
    const preparation = this.createPreparationSignal(signal, Math.max(1, Math.floor(authorBudgetMs * 0.15)));
    try {
      this.logEvent(task, 'preparation_start', { remainingMs: budget.remainingMs(), preparationBudgetMs: preparation.budgetMs });
      const recoveredProps = Number(task.attemptCount) > 1
        ? await this.recoverCheckpointProps(remotionDir, baseName)
        : null;
      const props = recoveredProps || await this.buildProps(task, payload, storyboard, publicTaskDir, publicTaskRel, preparation.signal);
      if (recoveredProps) this.logEvent(task, 'props_checkpoint_recovered');
      preparation.dispose();
      this.logEvent(task, 'preparation_complete', { remainingMs: budget.remainingMs() });
      const propsHash = createHash('sha1').update(JSON.stringify(props)).digest('hex');
      const taskName = `${baseName}-${AUTHOR_VERSION.slice(0, 10)}-${propsHash.slice(0, 10)}`;
      taskDir = path.join(remotionDir, '.generated', 'remotion-tasks', taskName);
      await fs.mkdir(taskDir, { recursive: true });
      await this.acquireLease(taskDir, leaseOwner);
      ownsLease = true;
      leaseHeartbeat = setInterval(() => {
        void fs.readFile(path.join(taskDir, 'author-lease.json'), 'utf-8').then((raw) => {
          const lease = JSON.parse(raw);
          if (lease.owner !== leaseOwner) return;
          return this.atomicJson(path.join(taskDir, 'author-lease.json'), {
            owner: leaseOwner,
            pid: process.pid,
            hostname: os.hostname(),
            updatedAt: new Date().toISOString(),
          });
        }).catch(() => {});
      }, 30_000);
      await this.placeContract(taskDir, compositionId, props);
      await this.writePreparedProps(publicTaskDir, payload, storyboard, props);

      const metaPath = path.join(taskDir, 'author-meta.json');
      let checkpoint = await this.readAuthorCheckpoint(metaPath, propsHash, taskDir);
      if (checkpoint) {
        await fs.copyFile(
          path.join(taskDir, 'candidates', checkpoint.best.id, 'GeneratedLesson.tsx'),
          path.join(taskDir, 'GeneratedLesson.tsx'),
        );
      }
      let stillsRounds = checkpoint?.stillsRounds || 0;
      if (checkpoint?.best.passed === null) {
        checkpoint = await this.runInitialVisualQa(task, props, taskDir, compositionId, checkpoint, budget, signal);
        stillsRounds = checkpoint.stillsRounds;
      }
      if (!checkpoint && props.domain === 'science') {
        checkpoint = await this.validateScienceStarter(task, props, taskDir, compositionId, budget, signal);
        stillsRounds = checkpoint.stillsRounds;
      }
      if (checkpoint) this.assertNoStructuralBlocker(checkpoint.best);
      if (checkpoint?.best.passed === true && this.isCandidateReusable(checkpoint.best)) {
        this.logEvent(task, 'checkpoint_hit', { candidateId: checkpoint.best.id, remainingMs: budget.remainingMs() });
      } else {
        let result: { stillsRounds: number };
        try {
          result = await this.runAuthorLoop(
            task,
            props,
            taskDir,
            compositionId,
            authorBudget,
            signal,
            checkpoint,
          );
        } catch (error) {
          if (error instanceof VideoStageError || isDeadlineError(error)) throw error;
          const detail = error instanceof Error ? error.message : String(error);
          throw new VideoStageError(
            'authoring_failed',
            `agent-remotion authoring failed: ${detail}`.slice(0, 500),
          );
        }
        stillsRounds = result.stillsRounds;
        checkpoint = await this.readAuthorCheckpoint(metaPath, propsHash, taskDir);
        if (checkpoint) this.assertNoStructuralBlocker(checkpoint.best);
        if (checkpoint && this.hasMajorVisualIssues(checkpoint.best) && !checkpoint.best.finalVerdict) {
          // 修复轮由服务端确定性驱动一次：模型读到 passed=true 就可能收工，
          // 让「还剩 1 次修复机会」取决于模型自觉会让任务死在闸门而不是死在预算。
          const majors = this.majorVisualIssueCount(checkpoint.best);
          this.logEvent(task, 'author_repair_drive', {
            candidateId: checkpoint.best.id,
            majors,
            remainingMs: budget.remainingMs(),
          });
          const driven = await this.runAuthorLoop(task, props, taskDir, compositionId, authorBudget, signal, checkpoint);
          stillsRounds = Math.max(stillsRounds, driven.stillsRounds);
          checkpoint = await this.readAuthorCheckpoint(metaPath, propsHash, taskDir);
          if (checkpoint) this.assertNoStructuralBlocker(checkpoint.best);
        }
        if (!checkpoint) {
          throw new VideoStageError(
            'authoring_no_valid_candidate',
            `author produced no contract-valid candidate after ${stillsRounds} stills rounds`,
          );
        }
        if (!checkpoint.best.verdict || !Number.isFinite(checkpoint.best.verdict.score)) {
          throw new VideoStageError(
            'authoring_timeout_with_candidate',
            `candidate ${checkpoint.best.id} is saved but author visual QA is incomplete; retry resumes QA`,
            false,
          );
        }
        if (this.hasMajorVisualIssues(checkpoint.best)) {
          const majors = this.majorVisualIssueCount(checkpoint.best);
          throw new VideoStageError(
            'authoring_no_valid_candidate',
            `candidate ${checkpoint.best.id} still has ${majors} major visual issue${majors === 1 ? '' : 's'} after the repair rounds`,
            false,
          );
        }
        if (checkpoint.best.finalVerdict && !this.isCandidateReusable(checkpoint.best)) {
          throw new VideoStageError(
            'authoring_no_valid_candidate',
            `candidate ${checkpoint.best.id} still failed final QA after the repair limit`,
            false,
          );
        }
      }

      const sourcePath = path.join(taskDir, 'candidates', checkpoint.best.id, 'GeneratedLesson.tsx');
      await fs.copyFile(sourcePath, path.join(taskDir, 'GeneratedLesson.tsx'));
      budget.assertRemaining(FINAL_OUTPUT_RESERVE_MS, 'final render and QA');
      this.logEvent(task, 'render_start', {
        candidateId: checkpoint.best.id,
        sourceHash: checkpoint.best.sourceHash,
        remainingMs: budget.remainingMs(),
      });
      const renderSignal = AbortSignal.any([
        ...(signal ? [signal] : []),
        AbortSignal.timeout(5 * 60 * 1000),
      ]);
      try {
        await this.remotionRender.renderPreparedComposition(
          taskDir,
          compositionId,
          outputPath,
          onProgress,
          renderSignal,
        );
      } catch (error) {
        throwIfVideoAborted(signal);
        if (this.isAuthoredCodeFailure(error)) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new VideoStageError(
            'render_failed',
            `agent-remotion authored code failed: ${detail}`.slice(0, 500),
            false,
          );
        }
        if (renderSignal.aborted && !signal?.aborted && budget.remainingMs() > 0) {
          throw new VideoStageError('render_failed', 'agent-remotion full render exceeded 5min reserve');
        }
        throw error;
      }
      this.logEvent(task, 'render_complete', {
        candidateId: checkpoint.best.id,
        remainingMs: budget.remainingMs(),
      });
      return {
        stillsRounds,
        sceneTimeline: buildSceneTimeline(props.scenes),
        candidateEvidence: {
          taskDir,
          candidateId: checkpoint.best.id,
          sourceHash: checkpoint.best.sourceHash,
          propsHash,
          scenePlan: summarizeScenePlans(
            props.scenes
              .map((scene) => scene.scenePlan)
              .filter((plan): plan is ScenePlan => Boolean(plan)),
          ),
        },
      };
    } catch (error) {
      if (taskDir && !preserve) {
        const hasCheckpoint = await fs.access(path.join(taskDir, 'author-meta.json')).then(() => true).catch(() => false);
        if (!hasCheckpoint) await fs.rm(taskDir, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    } finally {
      preparation.dispose();
      clearInterval(leaseHeartbeat);
      if (ownsLease) await this.releaseLease(taskDir, leaseOwner);
    }
  }

  private async recoverCheckpointProps(remotionDir: string, baseName: string): Promise<AuthorLessonProps | null> {
    const root = path.join(remotionDir, '.generated', 'remotion-tasks');
    const prefix = `${baseName}-${AUTHOR_VERSION.slice(0, 10)}-`;
    const dirs = await fs.readdir(root).catch(() => [] as string[]);
    const checkpoints: Array<{ props: AuthorLessonProps; passed: boolean; score: number; createdAt: string }> = [];
    for (const dir of dirs.filter((name) => name.startsWith(prefix))) {
      const taskDir = path.join(root, dir);
      try {
        const meta = JSON.parse(await fs.readFile(path.join(taskDir, 'author-meta.json'), 'utf-8')) as AuthorCheckpoint;
        if (meta.version !== 2 || meta.authorVersion !== AUTHOR_VERSION || !meta.best?.frames?.length) continue;
        await validateCandidateFrames(taskDir, meta.best.id, meta.best.sourceHash, meta.best.frames);
        const props = JSON.parse(await fs.readFile(path.join(taskDir, 'props.json'), 'utf-8')) as AuthorLessonProps;
        if (createHash('sha1').update(JSON.stringify(props)).digest('hex') !== meta.propsHash) continue;
        checkpoints.push({
          props,
          passed: meta.best.passed === true,
          score: Number(meta.best.score) || 0,
          createdAt: String(meta.best.createdAt || ''),
        });
      } catch {}
    }
    checkpoints.sort((a, b) => Number(b.passed) - Number(a.passed) || b.score - a.score || b.createdAt.localeCompare(a.createdAt));
    return checkpoints[0]?.props || null;
  }

  private createPreparationSignal(parent: AbortSignal | undefined, budgetMs: number): { signal: AbortSignal; budgetMs: number; dispose: () => void } {
    const controller = new AbortController();
    const onAbort = () => controller.abort(parent?.reason);
    if (parent?.aborted) onAbort();
    else parent?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      this.logger.warn(`[agent-remotion] preparation exceeded ${budgetMs}ms budget`);
      controller.abort(new VideoStageError('budget_exhausted', 'agent preparation exceeded 15% authoring budget'));
    }, budgetMs);
    return {
      signal: controller.signal,
      budgetMs,
      dispose: () => {
        clearTimeout(timer);
        parent?.removeEventListener('abort', onAbort);
      },
    };
  }

  private assertNoStructuralBlocker(candidate: AuthorCandidate): void {
    const blocker = (candidate.finalVerdict || candidate.verdict)?.issues.find(
      (issue) => issue.severity === 'blocker' && this.isStructuralQaBlocker(issue),
    );
    if (!blocker) return;
    throw new VideoStageError(
      'authoring_no_valid_candidate',
      `agent-remotion structural QA blocker in ${blocker.sceneId}: ${blocker.issue}`.slice(0, 500),
      false,
    );
  }

  private isStructuralQaBlocker(issue: VisualQaVerdict['issues'][number]): boolean {
    const text = `${issue.issue} ${issue.fixHint}`.toLowerCase();
    return [
      /主体.{0,8}(?:缺失|缺席|未出现|没有|不见了)/,
      /(?:没有|无|缺少).{0,8}(?:主体|角色|图标|图形示意)/,
      /(?:主体|角色|图标|关键元素|核心元素).{0,8}(?:缺失|未出现)/,
      /(?:subject|character|icon).{0,16}(?:missing|absent|not visible|not shown)/,
      /missing\s+(?:required\s+)?(?:subject|character|icon)/,
      /no\s+(?:renderable\s+)?(?:subject|character|icon)/,
      /模板.{0,8}(?:不兼容|不匹配|错误|选错|缺失)/,
      /template.{0,16}(?:incompatible|mismatch|wrong|error|missing)/,
      /(?:incompatible|mismatched|wrong)\s+template/,
      /图文(?:严重)?不符/,
      /(?:画面|视觉).{0,12}旁白.{0,8}(?:不符|不匹配|严重偏离)/,
      /旁白.{0,12}(?:画面|视觉).{0,8}(?:不符|不匹配|严重偏离)/,
      /(?:severe\s+)?narration\s+mismatch/,
      /(?:visual|image).{0,20}narration.{0,12}(?:mismatch|does not match|not match)/,
      /narration.{0,20}(?:visual|image).{0,12}(?:mismatch|does not match|not match)/,
      /(?:mismatch|does not match|not match).{0,20}(?:narration|旁白)/,
    ].some((pattern) => pattern.test(text));
  }

  private isAuthoredCodeFailure(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error || '');
    const stack = error instanceof Error ? error.stack || '' : '';
    const lower = `${message}\n${stack}`.toLowerCase();
    if (
      lower.includes('browserexecutable') ||
      lower.includes('browser executable') ||
      lower.includes('chrome/chromium') ||
      lower.includes('chromium') ||
      lower.includes('spawn failed') ||
      lower.includes('enoent') ||
      lower.includes('remotion cli not found') ||
      /\btimeout\b|timed out/.test(lower)
    ) {
      return false;
    }
    return [
      /authored remotion ts check failed/,
      /generatedlesson(?:\.tsx)?/,
      /\bts\d{4}\b/,
      /failed to compile/,
      /typescript/,
      /\b(?:syntax|type|reference|range)error\b/,
      /unexpected token/,
      /module not found/,
      /does not provide an export/,
      /invalid hook call/,
      /element type is invalid/,
      /is not a function/,
      /cannot read propert/,
      /maximum update depth/,
      /\.tsx\b/,
    ].some((pattern) => pattern.test(lower));
  }

  async recordFinalVerdict(
    evidence: AuthorCandidateEvidence,
    verdict: VisualQaVerdict,
  ): Promise<void> {
    const metaPath = path.join(evidence.taskDir, 'author-meta.json');
    const checkpoint = await this.readAuthorCheckpoint(metaPath, evidence.propsHash, evidence.taskDir);
    const candidate = checkpoint?.candidates.find((item) => item.id === evidence.candidateId);
    if (!candidate || candidate.sourceHash !== evidence.sourceHash) {
      throw new Error('cannot attach final QA to a missing or changed candidate');
    }
    await this.updateCheckpoint(evidence.taskDir, { ...candidate, finalVerdict: verdict, finalQaVersion: RENDERED_QA_VERSION });
  }

  private async placeContract(taskDir: string, compositionId: string, props: AuthorLessonProps): Promise<void> {
    const files: Array<[string, string]> = [
      ['contract.ts', AUTHOR_CONTRACT_TS],
      ['motion-helpers.ts', AUTHOR_MOTION_HELPERS_TS],
      ['part-focus.tsx', AUTHOR_PART_FOCUS_TSX],
      ['safe-text.tsx', AUTHOR_SAFE_TEXT_TSX],
      ['scene-chrome.tsx', AUTHOR_SCENE_CHROME_TSX],
      ['science-stage.tsx', AUTHOR_SCIENCE_STAGE_TSX],
      ['index.ts', AUTHOR_INDEX_TS],
      ['Root.tsx', buildAuthorRootTsx(compositionId, props.durationFrames)],
      ['props.json', JSON.stringify(props)],
    ];
    if (props.domain === 'science') {
      files.push(['GeneratedLesson.tsx', AUTHOR_GENERATED_LESSON_TSX]);
    }
    for (const [name, content] of files) {
      await fs.writeFile(path.join(taskDir, name), content, 'utf-8');
    }
  }

  private async buildProps(
    task: VideoGenerationTask,
    payload: Record<string, any>,
    storyboard: VideoStoryboard,
    publicTaskDir: string,
    publicTaskRel: string,
    signal?: AbortSignal,
  ): Promise<AuthorLessonProps> {
    throwIfVideoAborted(signal);
    const preparedHash = createHash('sha1').update(JSON.stringify({
      storyboard,
      topic: payload?.topic,
      domain: payload?.domain,
      ageGroup: payload?.ageGroup,
      authorVersion: AUTHOR_VERSION,
      assetPolicy: AUTHOR_ASSET_POLICY,
    })).digest('hex');
    const preparedPath = path.join(publicTaskDir, `prepared-${preparedHash.slice(0, 16)}.json`);
    try {
      const cached = JSON.parse(await fs.readFile(preparedPath, 'utf-8')) as AuthorLessonProps;
      const audioExists = await Promise.all(cached.scenes.map(async (scene) =>
        !scene.narrationSrc || fs.access(path.join(publicTaskDir, path.basename(scene.narrationSrc))).then(() => true).catch(() => false),
      ));
      if (cached.scenes.length && audioExists.every(Boolean)) {
        throwIfVideoAborted(signal);
        this.logEvent(task, 'props_checkpoint_hit');
        return cached;
      }
    } catch {}

    signal?.throwIfAborted();
    const ageGroup = payload?.ageGroup === '3-4' ? '3-4' : '5-6';
    const built = await this.videoGenerationAgent.buildDynamicSceneProps(
      storyboard,
      payload,
      signal,
      { assetPolicy: AUTHOR_ASSET_POLICY },
    );
    throwIfVideoAborted(signal);
    const theme = (storyboard as any)?.visualTheme || {};
    const rawScenes = Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
    const concurrency = this.intEnv('VIDEO_TTS_CONCURRENCY', 3, 1, 8);
    const audioByScene = await this.mapWithConcurrency(built, concurrency, async (s, i) => {
      throwIfVideoAborted(signal);
      const narration = String(s.narration || '');
      if (!narration) return null;
      const audio = await this.remotionRender.tryGenerateNarrationAudio(
        narration,
        s.title || `scene-${i + 1}`,
        signal,
        resolveVoiceForRole(s.voiceRole),
      );
      throwIfVideoAborted(signal);
      if (!audio) return null;
      const hash = createHash('sha1').update(`${i}:${narration}`).digest('hex').slice(0, 12);
      const filename = `narration-${i + 1}-${hash}.mp3`;
      await fs.writeFile(path.join(publicTaskDir, filename), audio.buffer);
      return { filename, durationFrames: audio.durationFrames };
    });

    const scenes: AuthorScene[] = built.map((s, i) => {
      const narration = String(s.narration || '');
      const audio = audioByScene[i];
      return {
        id: String(s.id || `scene-${i + 1}`),
        title: this.fitDisplayText(String(s.title || ''), 18),
        narration,
        narrationSrc: audio ? `${publicTaskRel}/${audio.filename}` : '',
        onScreenText: this.fitDisplayText(String(s.onScreenText || ''), 24),
        topic: String(payload?.topic || (storyboard as any)?.topic || ''),
        visualDescription: s.visualDescription ? String(s.visualDescription) : undefined,
        durationFrames: Math.max(Number(s.durationFrames) || 180, audio ? audio.durationFrames + 30 : 0),
        accentColor: String(s.accentColor || '#00B4D8'),
        beats: Array.isArray(rawScenes[i]?.beats) ? rawScenes[i].beats : [],
        figure: s.figure || undefined,
        sceneGraph: s.sceneGraph || undefined,
        sceneType: String((s as any).sceneType || (rawScenes[i] as any)?.sceneType || ''),
        summaryPoints: Array.isArray((s as any).summaryPoints)
          ? (s as any).summaryPoints
          : Array.isArray((rawScenes[i] as any)?.summaryPoints)
            ? (rawScenes[i] as any).summaryPoints
            : undefined,
        characterSrc: s.visualAssets?.characterAssetSrc || undefined,
        backgroundSrc: s.visualAssets?.backgroundAssetSrc || undefined,
        overlaySrcs: Array.isArray(s.visualAssets?.overlayAssetSrc) ? s.visualAssets.overlayAssetSrc : undefined,
        graphIcons: s.graphIcons && Object.keys(s.graphIcons).length ? s.graphIcons : undefined,
        partFocus: this.derivePartFocus(String(s.title || ''), narration, String(payload?.topic || '')),
      };
    });
    const props: AuthorLessonProps = {
      title: String((storyboard as any)?.title || payload?.topic || ''),
      topic: String(payload?.topic || (storyboard as any)?.topic || ''),
      domain: String(payload?.domain || (storyboard as any)?.domain || 'science'),
      ageGroup,
      fps: 30,
      durationFrames: scenes.reduce((sum, s) => sum + s.durationFrames, 0),
      accentColor: /^#[0-9a-fA-F]{6}$/.test(theme.accentColor) ? theme.accentColor : '#00B4D8',
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(theme.backgroundColor) ? theme.backgroundColor : '#E8F8FF',
      scenes,
    };
    this.attachScenePlans(props, rawScenes);
    await this.writePreparedProps(publicTaskDir, payload, storyboard, props);
    return props;
  }

  /**
   * 场景计划编译是纯函数，放在 props 装配的最后一步：
   * 渲染模板只读 plan，不再从旁白文本猜主题；指标进日志，便于回归对比。
   */
  private attachScenePlans(props: AuthorLessonProps, rawScenes: any[]): void {
    const plans = compileLessonPlans(
      props.scenes.map((scene, index) => ({
        id: scene.id,
        title: scene.title,
        narration: scene.narration,
        durationFrames: scene.durationFrames,
        topic: scene.topic,
        accentColor: scene.accentColor,
        beats: (rawScenes[index] as any)?.beats ?? scene.beats,
        sceneGraph: scene.sceneGraph as any,
        figure: scene.figure as any,
        summaryPoints: scene.summaryPoints as any,
        sceneType: scene.sceneType,
        cautions: (rawScenes[index] as any)?.cautions,
      })),
      { fps: props.fps, ageGroup: props.ageGroup },
    );
    props.scenes.forEach((scene, index) => {
      scene.scenePlan = plans[index];
    });
    const metrics = summarizeScenePlans(plans);
    console.log(
      `[agent-remotion] scene plans ${JSON.stringify({
        layouts: metrics.layouts,
        modes: metrics.modeCounts,
        actions: `${metrics.declaredActionScenes}/${metrics.actionScenes} declared`,
        cautions: metrics.cautionScenes,
        degradations: metrics.degradations,
      })}`,
    );
  }

  private async writePreparedProps(
    publicTaskDir: string,
    payload: Record<string, any>,
    storyboard: VideoStoryboard,
    props: AuthorLessonProps,
  ): Promise<void> {
    const hash = createHash('sha1').update(JSON.stringify({
      storyboard,
      topic: payload?.topic,
      domain: payload?.domain,
      ageGroup: payload?.ageGroup,
      authorVersion: AUTHOR_VERSION,
      assetPolicy: AUTHOR_ASSET_POLICY,
    })).digest('hex');
    await this.atomicJson(path.join(publicTaskDir, `prepared-${hash.slice(0, 16)}.json`), props);
  }

  private fitDisplayText(value: string, maxChars: number): string {
    const chars = Array.from(value.trim());
    return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('')}…` : value;
  }

  private derivePartFocus(title: string, narration: string, topic: string): { subject: string; part: string; callout?: string } | undefined {
    if (!/猫/.test(title) && !/猫/.test(topic)) return undefined;
    if (!/讲解|认识|学习/.test(title)) return undefined;
    const parts = ['眼睛', '鼻子', '耳朵', '胡须', '嘴巴', '尾巴', '爪子', '条纹', '头'];
    const part = parts.find((p) => title.includes(p));
    if (!part) return undefined;
    const callout = narration.split(/。/).map((s) => s.trim()).find((s) => s.includes(part) && s.length >= 6 && !/^(现在|请你|跟我|跟老师)/.test(s));
    return { subject: 'cat', part, callout: callout || undefined };
  }

  private representativeFrameNumbers(props: AuthorLessonProps): number[] {
    let frameCursor = 0;
    return props.scenes.slice(0, 6).flatMap((scene, sceneIndex) => {
      const offsets = this.sceneStillOffsets(scene, sceneIndex, props);
      const frames = [...new Set(offsets.map((offset) => Math.max(1, Math.min(scene.durationFrames - 1, offset))))]
        .sort((a, b) => a - b)
        .map((offset) => frameCursor + offset);
      frameCursor += scene.durationFrames;
      return frames;
    });
  }

  /**
   * 抽帧必须覆盖每一拍聚焦的主体。均分抽帧会跳过短拍：QA 看不到蓝色卡那几秒，
   * 就会把"没抽到"误判成"焦点顺序错"。有计划时按每个不同 focus 取一次中段；
   * 只有一拍或没有计划才回退均分。
   */
  private sceneStillOffsets(scene: AuthorScene, sceneIndex: number, props: AuthorLessonProps): number[] {
    const seen = new Set<string>();
    const focusAnchors: number[] = [];
    for (const beat of scene.scenePlan?.beats || []) {
      const focus = String(beat.focus || '').trim();
      if (!focus || seen.has(focus)) continue;
      seen.add(focus);
      focusAnchors.push(Math.floor((beat.frameSpan[0] + beat.frameSpan[1]) / 2));
    }
    const offsets = focusAnchors.length >= 2
      ? focusAnchors
      : [
          Math.floor(scene.durationFrames / 6),
          Math.floor(scene.durationFrames / 2),
          Math.floor(scene.durationFrames * 5 / 6),
          this.representativeStillOffset(scene),
        ];
    if (props.domain === 'science' && sceneIndex === props.scenes.length - 1) {
      const clauses = String(scene.narration || '').split(/[，。！？；,.!?;]/)
        .map((part) => part.trim())
        .filter(Boolean);
      const weights = clauses.map((clause) => Math.max(1, clause.length));
      const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
      let cursorWeight = 0;
      for (const weight of weights) {
        offsets.push(Math.floor(scene.durationFrames * (cursorWeight + weight / 2) / Math.max(1, totalWeight)));
        cursorWeight += weight;
      }
    }
    return offsets;
  }

  private hasExpectedFrames(frameNumbers: number[] | undefined, expectedFrames: number[]): boolean {
    return Array.isArray(frameNumbers)
      && frameNumbers.length === expectedFrames.length
      && frameNumbers.every((frame, index) => frame === expectedFrames[index]);
  }

  private representativeStillOffset(scene: AuthorScene): number {
    // 抽帧锚点与画面提示条同源：都取 plan.cautions，不再各建一份正则
    const caution = scene.scenePlan?.cautions?.[0];
    if (caution) {
      const offset = Math.floor((caution.frameSpan[0] + caution.frameSpan[1]) / 2);
      return Math.max(8, Math.min(scene.durationFrames - 8, offset));
    }
    return Math.max(8, Math.min(scene.durationFrames - 8, Math.floor(scene.durationFrames / 2)));
  }

  private visualQaBudgetMs(remainingMs: number): number {
    return Math.max(1, Math.min(
      remainingMs,
      Math.max(120_000, Math.floor(remainingMs * 0.35)),
    ));
  }

  private async validateScienceStarter(
    task: VideoGenerationTask,
    props: AuthorLessonProps,
    taskDir: string,
    compositionId: string,
    budget: VideoBudget,
    parentSignal?: AbortSignal,
  ): Promise<AuthorCheckpoint> {
    const propsHash = createHash('sha1').update(JSON.stringify(props)).digest('hex');
    const renderSignal = AbortSignal.any([
      ...(parentSignal ? [parentSignal] : []),
      AbortSignal.timeout(Math.max(1, Math.floor(budget.remainingMs() * 0.2))),
    ]);
    const frames = this.representativeFrameNumbers(props);
    const result = await this.toolRegistry.execute('renderStills', {
      taskDir,
      compositionId,
      frames,
    }, {
      ageGroup: props.ageGroup,
      conversationId: `video-task-${task.id}`,
      extra: { authoring: true, authorDeadlineAt: budget.deadlineAt },
      abortSignal: renderSignal,
    });
    throwIfVideoAborted(parentSignal);
    const parsed = extractJsonObject<{ frames?: string[]; manifestPath?: string }>(JSON.stringify(result.data ?? {}));
    const evidence = await readCompleteStillsEvidence(taskDir, parsed?.manifestPath);
    const sourceHash = createHash('sha1').update(await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8')).digest('hex');
    if (result.error || !evidence || evidence.sourceHash !== sourceHash || evidence.propsHash !== propsHash
      || !this.hasExpectedFrames(evidence.frameNumbers, frames)) {
      throw new VideoStageError('qa_failed', `science starter validation failed: ${result.error || 'invalid still evidence'}`.slice(0, 500));
    }
    const contract = await validateAuthorTaskDir(taskDir, this.remotionRender.remotionProjectDir, renderSignal);
    if (!contract.ok) {
      throw new VideoStageError('qa_failed', `science starter contract failed: ${contract.errors.join('; ')}`.slice(0, 500));
    }
    const candidate = await this.saveCandidate(taskDir, props, contract.errors, evidence.frames, evidence.round);
    const checkpoint: AuthorCheckpoint = {
      version: 2,
      propsHash,
      authorVersion: AUTHOR_VERSION,
      best: candidate,
      candidates: [candidate],
      stillsRounds: evidence.round,
    };
    this.logEvent(task, 'science_starter_candidate', {
      candidateId: candidate.id,
      frames,
      remainingMs: budget.remainingMs(),
    });
    return this.runInitialVisualQa(task, props, taskDir, compositionId, checkpoint, budget, parentSignal);
  }

  private async runInitialVisualQa(
    task: VideoGenerationTask,
    props: AuthorLessonProps,
    taskDir: string,
    compositionId: string,
    checkpoint: AuthorCheckpoint,
    budget: VideoBudget,
    parentSignal?: AbortSignal,
  ): Promise<AuthorCheckpoint> {
    const qaSignal = AbortSignal.any([
      ...(parentSignal ? [parentSignal] : []),
      AbortSignal.timeout(this.visualQaBudgetMs(budget.remainingMs())),
    ]);
    const expectedFrames = this.representativeFrameNumbers(props);
    const checkpointFrames = checkpoint.best.frames.map((file) => Number(path.basename(file).match(/^f(\d+)\.png$/i)?.[1]));
    if (checkpointFrames.length !== expectedFrames.length
      || checkpointFrames.some((frame, index) => frame !== expectedFrames[index])) {
      const renderSignal = AbortSignal.any([
        ...(parentSignal ? [parentSignal] : []),
        AbortSignal.timeout(Math.max(1, Math.floor(budget.remainingMs() * 0.2))),
      ]);
      const result = await this.toolRegistry.execute('renderStills', {
        taskDir,
        compositionId,
        frames: expectedFrames,
      }, {
        ageGroup: props.ageGroup,
        conversationId: `video-task-${task.id}`,
        extra: { authoring: true },
        abortSignal: renderSignal,
      });
      const parsed = extractJsonObject<{ frames?: string[]; manifestPath?: string }>(JSON.stringify(result.data ?? {}));
      const evidence = await readCompleteStillsEvidence(taskDir, parsed?.manifestPath);
      const sourceHash = createHash('sha1').update(await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8')).digest('hex');
      if (result.error || !evidence || evidence.sourceHash !== sourceHash
        || evidence.propsHash !== createHash('sha1').update(JSON.stringify(props)).digest('hex')
        || !this.hasExpectedFrames(evidence.frameNumbers, expectedFrames)) {
        throw new VideoStageError('qa_failed', `checkpoint representative frame refresh failed: ${result.error || 'invalid still evidence'}`.slice(0, 500));
      }
      const contract = await validateAuthorTaskDir(taskDir, this.remotionRender.remotionProjectDir, renderSignal);
      if (!contract.ok) {
        throw new VideoStageError('qa_failed', `checkpoint representative frame refresh failed: ${contract.errors.join('; ')}`.slice(0, 500));
      }
      const stillsRounds = Math.max(checkpoint.stillsRounds, evidence.round);
      const best = await this.saveCandidate(taskDir, props, contract.errors, evidence.frames, stillsRounds);
      checkpoint = {
        ...checkpoint,
        best,
        candidates: checkpoint.candidates.map((item) => item.id === best.id ? best : item),
        stillsRounds,
      };
      this.logEvent(task, 'author_qa_frames_refreshed', {
        candidateId: best.id,
        frames: expectedFrames,
      });
    }
    const scenes: Array<{ sceneId: string; title: string; narration: string; onScreenText: string; frames: string[] }> = props.scenes.map((scene) => ({
      sceneId: scene.id,
      title: scene.title,
      narration: scene.narration,
      onScreenText: scene.onScreenText,
      frames: [],
    }));
    let sceneStart = 0;
    const ranges = props.scenes.map((scene) => {
      const range = { start: sceneStart, end: sceneStart + scene.durationFrames };
      sceneStart = range.end;
      return range;
    });
    for (const framePath of checkpoint.best.frames) {
      const frameNumber = Number(path.basename(framePath).match(/^f(\d+)\.png$/i)?.[1]);
      if (!Number.isFinite(frameNumber)) continue;
      const sceneIndex = ranges.findIndex((range) => frameNumber >= range.start && frameNumber < range.end);
      if (sceneIndex >= 0) scenes[sceneIndex].frames.push(framePath);
    }
    const qaScenes = scenes.filter((scene) => scene.frames.length > 0);
    if (!qaScenes.length) {
      throw new VideoStageError('qa_failed', 'candidate checkpoint has no frames mapped to the scene timeline');
    }
    this.logEvent(task, 'author_qa_start', {
      candidateId: checkpoint.best.id,
      frames: checkpoint.best.frames.length,
      source: 'checkpoint',
    });
    const result = await this.toolRegistry.execute('visualQa', {
      topic: props.topic,
      domain: props.domain,
      ageGroup: props.ageGroup,
      scenes: qaScenes,
      persistDir: path.join(taskDir, 'qa'),
    }, {
      ageGroup: props.ageGroup,
      conversationId: `video-task-${task.id}`,
      extra: { authoring: true },
      abortSignal: qaSignal,
    });
    const verdict = extractJsonObject<VisualQaVerdict>(JSON.stringify(result.data ?? {}));
    if (result.error || !verdict || !Number.isFinite(verdict.score)) {
      throw new VideoStageError('qa_failed', `initial checkpoint visual QA failed: ${result.error || 'invalid verdict'}`.slice(0, 500));
    }
    const best = await this.attachVerdict(taskDir, checkpoint.best, verdict);
    this.logEvent(task, 'author_qa', {
      score: verdict.score,
      passed: verdict.passed,
      candidateId: best.id,
      source: 'checkpoint',
    });
    return { ...checkpoint, best, candidates: checkpoint.candidates.map((item) => item.id === best.id ? best : item) };
  }

  private async runAuthorLoop(
    task: VideoGenerationTask,
    props: AuthorLessonProps,
    taskDir: string,
    compositionId: string,
    budget: VideoBudget,
    parentSignal?: AbortSignal,
    baselineCheckpoint?: AuthorCheckpoint | null,
  ): Promise<{ stillsRounds: number }> {
    const controller = new AbortController();
    let timedOut = false;
    const abortFromParent = () => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) abortFromParent();
    else parentSignal?.addEventListener('abort', abortFromParent, { once: true });
    const authorRemainingMs = budget.remainingMs();
    const budget80Timer = setTimeout(() => {
      this.logEvent(task, 'author_budget_80', { remainingMs: budget.remainingMs() });
    }, authorRemainingMs * 0.8);
    const budget90Timer = setTimeout(() => {
      this.logEvent(task, 'author_budget_90', { remainingMs: budget.remainingMs() });
    }, authorRemainingMs * 0.9);
    const timer = setTimeout(() => {
      timedOut = true;
      const error = new VideoStageError('authoring_no_valid_candidate', 'agent authoring budget exhausted');
      error.name = 'AuthoringTimeoutError';
      controller.abort(error);
    }, authorRemainingMs);
    type AuthorPhase = 'first_candidate' | 'qa' | 'repair' | 'done';
    let authorPhase: AuthorPhase = 'first_candidate';
    let phaseDeadlineAt = 0;
    let phaseTimer: NodeJS.Timeout | undefined;
    const clearPhaseTimer = () => {
      clearTimeout(phaseTimer);
      phaseTimer = undefined;
    };
    const startAuthorPhase = (phase: Exclude<AuthorPhase, 'done'>, durationMs: number) => {
      clearPhaseTimer();
      authorPhase = phase;
      phaseDeadlineAt = Date.now() + durationMs;
      this.logEvent(task, 'author_phase_start', {
        phase,
        phaseBudgetMs: durationMs,
        remainingMs: budget.remainingMs(),
      });
      phaseTimer = setTimeout(() => {
        timedOut = true;
        this.logEvent(task, 'author_phase_timeout', {
          phase,
          remainingMs: budget.remainingMs(),
          candidateId: state.currentCandidate?.id || null,
        });
        controller.abort(new VideoStageError(
          'authoring_no_valid_candidate',
          `agent ${phase} phase exceeded its budget`,
        ));
      }, durationMs);
    };

    const state = {
      pendingWrite: false,
      writes: 0,
      compileRepairs: 0,
      visualRepairs: 0,
      qaRounds: baselineCheckpoint ? 1 : 0,
      stillsRounds: baselineCheckpoint?.stillsRounds || 0,
      currentCandidate: baselineCheckpoint ? this.repairBaseline(baselineCheckpoint.best) : null,
    };
    startAuthorPhase(
      baselineCheckpoint ? 'repair' : 'first_candidate',
      Math.max(1, Math.floor(authorRemainingMs * (baselineCheckpoint ? 0.25 : 0.6))),
    );
    const context: AgentContext = {
      ageGroup: props.ageGroup === '3-4' ? '3-4' : '5-6',
      conversationId: `video-task-${task.id}`,
      messages: [],
      depth: 0,
      metadata: {
        authoring: true,
        allowedSkillIds: videoAuthorDefinition.allowedSkills || [],
        authorDeadlineAt: budget.deadlineAt,
      },
      abortSignal: controller.signal,
    };
    const allowed = videoAuthorDefinition.allowedTools || [];
    const toolDefs = this.toolRegistry
      .getToolDefinitions((tool: any) => allowed.includes(tool.metadata.name))
      .filter((tool: any) => !baselineCheckpoint || tool.function.name !== 'writeFile');
    const sceneBrief = props.scenes.map((s, i) => `${i + 1}. ${s.title} | ${s.durationFrames}帧 | beats=${s.beats.length} | 旁白: ${s.narration}`).join('\n');
    const userMessage = [
      '请为以下教学视频创作 GeneratedLesson.tsx。',
      `- taskDir: ${taskDir}`,
      `- compositionId: ${compositionId}`,
      `- 主题: ${props.title}（${props.topic}） 领域: ${props.domain} 年龄: ${props.ageGroup}`,
      `- 总时长: ${props.durationFrames} 帧 @30fps，画布 1920×1080`,
      '场景清单:', sceneBrief,
      '完整 props（与 taskDir/props.json 一致，直接用这份数据写代码，不需要再读文件）:',
      '```json', JSON.stringify(props), '```',
      '直接写完整代码；服务端会在 writeFile/patchFile 后立即自动 renderStills 并注入结果，随后调用 visualQa。视觉问题只允许一次 patchFile；不要 finalize，作品文件就是交付。',
      baselineCheckpoint
        ? `这是失败候选的重试。上一轮 QA：${JSON.stringify(baselineCheckpoint.best.finalVerdict || baselineCheckpoint.best.verdict || { score: baselineCheckpoint.best.score })}。当前文件已恢复为最佳旧候选，只能先用 patchFile 定向修复，再 renderStills → visualQa；不得 writeFile 整文件重写。`
        : '',
    ].filter(Boolean).join('\n');
    const startedAt = Date.now();
    let callSeq = 0;
    const toolGuard = (toolName: string, args: Record<string, any>): string | null => {
      if (controller.signal.aborted) return '作者预算已结束，停止工具调用。';
      if (Date.now() >= phaseDeadlineAt) return `作者 ${authorPhase} 阶段预算已结束，停止工具调用。`;
      if (toolName === 'writeFile' || toolName === 'patchFile') {
        if (state.currentCandidate && state.qaRounds === 0) return '首个候选已保存，先调用 visualQa，不要继续改写。';
        if (baselineCheckpoint && toolName === 'writeFile') return '重试修复只允许 patchFile，禁止重写完整文件。';
        if (toolName === 'patchFile' && !String(args?.patch ?? args?.patches ?? '').trim()) {
          return 'patchFile 被拒绝：补丁为空。';
        }
        if (toolName === 'writeFile' && !String(args?.content ?? '').trim()) return 'writeFile 被拒绝：content 为空。';
        if (state.pendingWrite) return '上一份代码还未验证，先调用 renderStills。';
        if (state.currentCandidate?.passed && !this.hasMajorVisualIssues(state.currentCandidate)) return '候选已通过静帧 QA，无需继续修复。';
        if (state.qaRounds >= 2) return '视觉修复已达 1 次上限，停止修改。';
        if (state.writes >= 1 && !state.currentCandidate) {
          if (state.compileRepairs >= 2) return '编译修复已达 2 次上限。';
          state.compileRepairs += 1;
        }
        if (state.qaRounds > 0) {
          if (toolName === 'writeFile') return '视觉修复只允许 patchFile，禁止重写完整文件。';
          if (state.visualRepairs >= 1) return '视觉修复已达 1 次上限，停止修改。';
          state.visualRepairs += 1;
        }
        state.writes += 1;
        state.pendingWrite = true;
        return null;
      }
      if (toolName === 'renderStills') return '服务端会在写入后自动 renderStills，并抽取旁白语义代表帧；不要手动调用 renderStills。';
      if (toolName === 'visualQa') state.pendingWrite = false;
      if (toolName === 'visualQa' && !state.currentCandidate) return '先 renderStills 生成合格候选，再 visualQa。';
      if (toolName === 'visualQa' && state.qaRounds >= 2) return '已完成一次视觉修复复查，停止 QA。';
      return null;
    };

    const pendingAutoValidations: string[] = [];
    const handleAuthorEvent = async (event: { toolName: string; args: Record<string, any>; result: string }) => {
      callSeq += 1;
      const argBrief = event.toolName === 'writeFile'
        ? `path=${String(event.args?.path || '').split(/[\\/]/).pop()} bytes=${String(event.args?.content ?? '').length}`
        : JSON.stringify(event.args ?? {}).slice(0, 160);
      this.logger.log(`[agent-remotion] taskId=${task.id} tool#${callSeq} ${event.toolName}(${argBrief}) → ${event.result.length} chars in ${Date.now() - startedAt}ms result=${event.result.slice(0, 400)}`);
      this.logEvent(task, 'tool', { tool: event.toolName, elapsedMs: Date.now() - startedAt, remainingMs: budget.remainingMs() });
      if (controller.signal.aborted) return;
      if (event.toolName === 'renderStills') {
        const parsed = extractJsonObject<{ frames?: string[]; manifestPath?: string }>(event.result);
        const evidence = await readCompleteStillsEvidence(taskDir, parsed?.manifestPath);
        const sourceHash = evidence
          ? createHash('sha1').update(await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8')).digest('hex')
          : '';
        if (evidence && evidence.sourceHash === sourceHash && evidence.propsHash === createHash('sha1').update(JSON.stringify(props)).digest('hex')
          && this.hasExpectedFrames(evidence.frameNumbers, this.representativeFrameNumbers(props))) {
          const contract = await validateAuthorTaskDir(taskDir, this.remotionRender.remotionProjectDir, controller.signal);
          if (contract.ok) {
            state.stillsRounds = Math.max(state.stillsRounds, evidence.round);
            state.currentCandidate = await this.saveCandidate(taskDir, props, contract.errors, evidence.frames, state.stillsRounds);
            this.logEvent(task, 'candidate_saved', { candidateId: state.currentCandidate.id, remainingMs: budget.remainingMs() });
            if (state.qaRounds === 0) {
              startAuthorPhase('qa', this.visualQaBudgetMs(authorRemainingMs));
            }
          }
        }
      }
      if (event.toolName === 'visualQa' && state.currentCandidate) {
        const verdict = extractJsonObject<VisualQaVerdict>(event.result);
        if (verdict && Number.isFinite(verdict.score)) {
          state.qaRounds += 1;
          state.currentCandidate = await this.attachVerdict(taskDir, state.currentCandidate, verdict);
          this.logEvent(task, 'author_qa', { score: verdict.score, passed: verdict.passed, remainingMs: budget.remainingMs() });
          const accepted = verdict.passed === true && !this.hasMajorVisualIssues(state.currentCandidate);
          if (!accepted && state.qaRounds < 2) {
            // 闸门的接受谓词是 passed && 无 major，而 QA 的 passed 只代表分数达标。
            // 不同步回喂，模型会读到 passed=true 直接收工，把修复预算空耗掉（task 48 attempt 22）。
            const majors = (verdict.issues || [])
              .filter((issue) => issue.severity === 'major')
              .slice(0, 4)
              .map((issue, index) => `${index + 1}. [${issue.sceneId || 'scene'}] ${issue.issue}${issue.fixHint ? ` → ${issue.fixHint}` : ''}`);
            pendingAutoValidations.push([
              '[author-auto-validation] 这份 visualQa 结果未被接受：passed 只代表分数达标，存在 major 问题就必须修复。',
              `major（${majors.length}）：`,
              majors.join('\n'),
              '用一次 patchFile 针对上述 major 做最小修改；修完服务端会自动 renderStills，再调用 visualQa 复查。',
            ].join('\n'));
          }
          if (accepted || state.qaRounds >= 2) {
            clearPhaseTimer();
            authorPhase = 'done';
            phaseDeadlineAt = Number.POSITIVE_INFINITY;
            this.logEvent(task, 'author_phase_complete', { phase: 'done', remainingMs: budget.remainingMs() });
          } else {
            startAuthorPhase('repair', Math.max(1, Math.floor(authorRemainingMs * 0.25)));
          }
        }
      }
    };
    const autoValidateWrittenSource = async () => {
      state.pendingWrite = false;
      const frames = this.representativeFrameNumbers(props);
      const args = { taskDir, compositionId, frames };
      const result = await this.toolRegistry.execute('renderStills', args, {
        ageGroup: context.ageGroup,
        conversationId: context.conversationId,
        extra: context.metadata,
        abortSignal: controller.signal,
      });
      const resultString = JSON.stringify(result.data ?? { error: result.error });
      await handleAuthorEvent({ toolName: 'renderStills', args, result: resultString });
      pendingAutoValidations.push([
        '[author-auto-validation] 服务端已对刚写入的文件执行 renderStills，不要再重复调用 renderStills。',
        state.currentCandidate
          ? '候选已保存，请立即调用 visualQa。'
          : '校验未通过，请根据以下错误修复文件；修复后服务端会再次自动校验。',
        resultString.slice(0, 8000),
      ].join('\n'));
    };

    try {
      const result = await this.executor.runLoop(
        videoAuthorDefinition.buildSystemPrompt(context),
        [{ role: 'user', content: userMessage }],
        toolDefs,
        videoAuthorDefinition.maxIterations,
        context,
        async (event) => {
          await handleAuthorEvent(event);
          if (event.toolName === 'writeFile' || event.toolName === 'patchFile') {
            const written = extractJsonObject<{ error?: string }>(event.result);
            if (!written?.error) await autoValidateWrittenSource();
          }
        },
        this.authorMaxTokens,
        async (messages) => {
          const transformed = await this.buildHistoryTransform(taskDir)(messages);
          if (pendingAutoValidations.length) {
            transformed.push({ role: 'user', content: pendingAutoValidations.splice(0).join('\n\n') });
          }
          return transformed;
        },
        toolGuard,
      );
      const parsed = extractJsonObject<{ status?: string }>(result.response || '');
      this.logger.log(`[agent-remotion] taskId=${task.id} author loop finished in ${Date.now() - startedAt}ms: finalized=${parsed?.status === 'ok'} toolCalls=${result.toolCalls.length} completionTokens=${result.tokenUsage?.completion ?? 'n/a'}`);
      return { stillsRounds: Math.max(state.stillsRounds, result.toolCalls.filter((c) => c.tool === 'renderStills' && c.resultSummary.includes('"frames"')).length) };
    } catch (error) {
      throwIfVideoAborted(parentSignal);
      const checkpoint = await this.readAuthorCheckpoint(path.join(taskDir, 'author-meta.json'), createHash('sha1').update(JSON.stringify(props)).digest('hex'), taskDir);
      if (checkpoint) {
        this.logEvent(task, timedOut || controller.signal.aborted ? 'author_timeout_with_candidate' : 'author_error_with_candidate', {
          candidateId: checkpoint.best.id,
          remainingMs: budget.remainingMs(),
        });
        return { stillsRounds: checkpoint.stillsRounds };
      }
      if (timedOut || (error as any)?.name === 'AuthoringTimeoutError') {
        throw new VideoStageError('authoring_no_valid_candidate', 'agent authoring timed out without a contract-valid candidate');
      }
      if (error instanceof VideoStageError || isDeadlineError(error)) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new VideoStageError(
        'authoring_failed',
        `agent-remotion authoring failed before a candidate was saved: ${detail}`.slice(0, 500),
      );
    } finally {
      clearTimeout(timer);
      clearTimeout(budget80Timer);
      clearTimeout(budget90Timer);
      clearPhaseTimer();
      parentSignal?.removeEventListener('abort', abortFromParent);
    }
  }

  private async saveCandidate(
    taskDir: string,
    props: AuthorLessonProps,
    contractErrors: string[],
    frames: string[],
    stillsRounds: number,
  ): Promise<AuthorCandidate> {
    const source = await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'utf-8');
    const sourceHash = createHash('sha1').update(source).digest('hex');
    const propsHash = createHash('sha1').update(JSON.stringify(props)).digest('hex');
    const candidate: AuthorCandidate = {
      id: `candidate-${sourceHash.slice(0, 10)}`,
      sourceHash,
      propsHash,
      authorVersion: AUTHOR_VERSION,
      contractErrors,
      frames,
      stillsRounds,
      score: null,
      passed: null,
      blockers: 0,
      majors: 0,
      createdAt: new Date().toISOString(),
    };
    const candidateDir = path.join(taskDir, 'candidates', candidate.id);
    await fs.mkdir(candidateDir, { recursive: true });
    await fs.writeFile(path.join(candidateDir, 'GeneratedLesson.tsx'), source, 'utf-8');
    await fs.writeFile(path.join(candidateDir, 'evidence.json'), JSON.stringify({ frames, stillsRounds }), 'utf-8');
    await this.updateCheckpoint(taskDir, candidate);
    return candidate;
  }

  private async attachVerdict(taskDir: string, candidate: AuthorCandidate, verdict: VisualQaVerdict): Promise<AuthorCandidate> {
    const updated: AuthorCandidate = {
      ...candidate,
      score: verdict.score,
      passed: verdict.passed,
      blockers: verdict.issues.filter((i) => i.severity === 'blocker').length,
      majors: verdict.issues.filter((i) => i.severity === 'major').length,
      verdict,
    };
    await this.updateCheckpoint(taskDir, updated);
    return updated;
  }

  private async updateCheckpoint(taskDir: string, candidate: AuthorCandidate): Promise<void> {
    const metaPath = path.join(taskDir, 'author-meta.json');
    let current: AuthorCheckpoint | null = null;
    try { current = JSON.parse(await fs.readFile(metaPath, 'utf-8')); } catch {}
    if (current?.propsHash !== candidate.propsHash || current?.authorVersion !== candidate.authorVersion) current = null;
    const candidates = [...(current?.candidates || []).filter((c) => c.sourceHash !== candidate.sourceHash), candidate];
    const best = candidates.reduce((a, b) => (this.candidateRank(b) > this.candidateRank(a) ? b : a), candidates[0]);
    await this.atomicJson(metaPath, {
      version: 2,
      propsHash: candidate.propsHash,
      authorVersion: candidate.authorVersion,
      best,
      candidates,
      stillsRounds: Math.max(current?.stillsRounds || 0, candidate.stillsRounds),
    } satisfies AuthorCheckpoint);
  }

  /** 作者判决 + 终检判决里 major 的并集计数。majors 字段只是作者静帧 QA 的缓存，
   * 旧闸门消息用它报 0 却按 finalVerdict 拦截（task 48 attempt 20）。 */
  private majorVisualIssueCount(candidate: AuthorCandidate): number {
    const verdictMajor = (verdict?: VisualQaVerdict) =>
      verdict ? verdict.issues.filter((issue) => issue.severity === 'major').length : 0;
    return Math.max(candidate.majors || 0, verdictMajor(candidate.verdict), verdictMajor(candidate.finalVerdict));
  }

  private hasMajorVisualIssues(candidate: AuthorCandidate): boolean {
    return this.majorVisualIssueCount(candidate) > 0;
  }

  private isCandidateReusable(candidate: AuthorCandidate): boolean {
    const finalVerdict = candidate.finalVerdict;
    return Boolean(candidate.verdict)
      && !this.hasMajorVisualIssues(candidate)
      && (finalVerdict ? finalVerdict.passed === true : true);
  }

  private repairBaseline(candidate: AuthorCandidate): AuthorCandidate {
    const verdict = candidate.finalVerdict;
    if (!verdict) return candidate;
    return {
      ...candidate,
      score: verdict.score,
      passed: verdict.passed,
      blockers: verdict.issues.filter((issue) => issue.severity === 'blocker').length,
      majors: verdict.issues.filter((issue) => issue.severity === 'major').length,
      verdict,
    };
  }

  private candidateRank(candidate: AuthorCandidate): number {
    return (candidate.passed === true ? 1_000_000 : 0) + (candidate.score ?? 0) * 100 - candidate.blockers * 10_000 - candidate.majors * 100;
  }

  private async readAuthorCheckpoint(metaPath: string, propsHash: string, taskDir: string): Promise<AuthorCheckpoint | null> {
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as AuthorCheckpoint;
      if (meta.version !== 2 || meta.propsHash !== propsHash || meta.authorVersion !== AUTHOR_VERSION || !meta.best) return null;
      const source = await fs.readFile(path.join(taskDir, 'candidates', meta.best.id, 'GeneratedLesson.tsx'), 'utf-8');
      if (createHash('sha1').update(source).digest('hex') !== meta.best.sourceHash) return null;
      if (validateAuthorSource(source).length) return null;
      const dropStaleFinal = (candidate: AuthorCandidate): AuthorCandidate => {
        if (!candidate.finalVerdict || candidate.finalQaVersion === RENDERED_QA_VERSION) return candidate;
        this.logger.log(
          `[agent-remotion] invalidating final QA verdict of ${candidate.id}: produced under QA v${candidate.finalQaVersion || 0}, current v${RENDERED_QA_VERSION}`,
        );
        return { ...candidate, finalVerdict: undefined, finalQaVersion: undefined };
      };
      meta.best = dropStaleFinal(meta.best);
      meta.candidates = meta.candidates.map(dropStaleFinal);
      meta.best.frames = await validateCandidateFrames(taskDir, meta.best.id, meta.best.sourceHash, meta.best.frames);
      return meta;
    } catch { return null; }
  }

  private async atomicJson(filePath: string, value: unknown): Promise<void> {
    const temp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf-8');
    await fs.rename(temp, filePath);
  }

  private async acquireLease(taskDir: string, owner: string): Promise<void> {
    const leasePath = path.join(taskDir, 'author-lease.json');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await fs.writeFile(leasePath, JSON.stringify({ owner, pid: process.pid, hostname: os.hostname(), updatedAt: new Date().toISOString() }), { encoding: 'utf-8', flag: 'wx' });
        return;
      } catch (error: any) {
        if (error?.code !== 'EEXIST') throw error;
        const raw = JSON.parse(await fs.readFile(leasePath, 'utf-8').catch(() => '{}'));
        let ownerProcessGone = false;
        if (raw.hostname === os.hostname() && Number.isInteger(raw.pid)) {
          try {
            process.kill(raw.pid, 0);
          } catch (error: any) {
            ownerProcessGone = error?.code === 'ESRCH';
          }
        }
        if (Date.now() - new Date(raw.updatedAt).getTime() < LEASE_TTL_MS && raw.owner !== owner && !ownerProcessGone) {
          throw new VideoStageError('render_failed', `author workspace lease held by pid ${raw.pid}`);
        }
        if (attempt === 0) await fs.rm(leasePath, { force: true });
      }
    }
    throw new VideoStageError('render_failed', 'author workspace lease acquisition failed');
  }

  private async releaseLease(taskDir: string, owner: string): Promise<void> {
    try {
      const leasePath = path.join(taskDir, 'author-lease.json');
      const lease = JSON.parse(await fs.readFile(leasePath, 'utf-8'));
      if (lease.owner === owner) await fs.rm(leasePath, { force: true });
    } catch {}
  }

  private async cleanupExpiredArtifacts(remotionDir: string): Promise<void> {
    const roots = [
      path.join(remotionDir, '.generated', 'remotion-tasks'),
      path.join(remotionDir, 'public', '.generated', 'remotion-tasks'),
    ];
    for (const root of roots) {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(root, entry.name);
        const stat = await fs.stat(dir).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > CHECKPOINT_TTL_MS) {
          await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  }

  private buildHistoryTransform(taskDir: string): (messages: LlmMessage[]) => Promise<LlmMessage[]> {
    const FILE_TAG = '[author-file-state]';
    const filePath = path.join(taskDir, 'GeneratedLesson.tsx');
    return async (messages) => {
      const out: LlmMessage[] = [];
      for (const m of messages) {
        if (m.role === 'user' && typeof m.content === 'string' && m.content.startsWith(FILE_TAG)) continue;
        if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
          out.push({ ...m, toolCalls: m.toolCalls.map((tc: any) => {
            const raw = tc?.function?.arguments;
            if (tc?.function?.name !== 'writeFile' || typeof raw !== 'string' || raw.length <= 3000) return tc;
            try {
              const args = JSON.parse(raw);
              return { ...tc, function: { ...tc.function, arguments: JSON.stringify({ path: args?.path, note: `已写入 ${String(args?.content ?? '').length} 字符；当前全文见 ${FILE_TAG}。视觉修复请用 patchFile。` }) } };
            } catch { return tc; }
          }) });
          continue;
        }
        out.push(m);
      }
      let current = '';
      try { current = await fs.readFile(filePath, 'utf-8'); } catch {}
      if (current) out.push({ role: 'user', content: `${FILE_TAG} 当前 GeneratedLesson.tsx 磁盘全文（${current.length} 字符，唯一可信版本；局部视觉修复用 patchFile，编译修复可 writeFile 完整新文件）:\n\`\`\`tsx\n${current}\n\`\`\`` });
      return out;
    };
  }

  private async mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T, index: number) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await mapper(items[index], index);
      }
    }));
    return results;
  }

  private logEvent(task: VideoGenerationTask, phase: string, fields: Record<string, unknown> = {}): void {
    this.logger.log(JSON.stringify({ event: 'video_author', taskId: task.id, attemptToken: task.attemptToken || null, engine: 'agent-remotion', phase, elapsedMs: task.startedAt ? Date.now() - new Date(task.startedAt).getTime() : null, ...fields }));
  }

  private intEnv(name: string, fallback: number, min: number, max: number): number {
    const value = Number(process.env[name]);
    return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.floor(value))) : fallback;
  }
}
