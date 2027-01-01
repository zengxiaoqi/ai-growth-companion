/**
 * VideoGenerationAgentService — bridges REST API endpoints to the video-generator agent.
 *
 * LessonVideoQueueService calls this service instead of directly invoking
 * HyperframesRenderService / RemotionRenderService. This service:
 * 1. Uses GenerateVideoContentTool for LLM storyboard generation
 * 2. Uses ReviewVideoContentTool for quality checks
 * 3. Falls back to legacy render services for actual rendering
 *
 * This keeps the REST API contract unchanged while routing through
 * the agent framework's tools.
 */

import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { ToolRegistryService } from '../../agent-framework/tools/tool-registry.service';
import { AgentRegistryService } from '../../agent-framework/agents/agent-registry.service';
import { AgentExecutorService } from '../../agent-framework/agents/agent-executor.service';
import { SkillRegistryService } from '../../agent-framework/skills/skill-registry.service';
import type {
  AgentContext,
  AgentDefinition,
  LlmMessage,
  ToolExecutionContext,
} from '../../agent-framework/core';
import type { VideoStoryboard } from '../../agent-framework/tools/impl/generate-video-content';
import { videoGeneratorDefinition } from '../../agent-framework/agents/definitions/video-generator.agent';
import {
  VisualAssetService,
  sceneEnvironmentInput,
  type VisualAsset,
  type SceneVisualAssetPlan,
} from './visual-asset.service';
import { LessonAssetBudget } from './asset-gen.service';
import { normalizeSceneGraph } from './video/scene-graph';
import { resolveSceneVenues, type SceneWorld, type SlideGeometry } from './video/scene-venue';
import { resolveSceneMood } from './video/mood-arc';
import { normalizeFigureSpec, normalizeRenderableFigure } from './video/figure-spec';
import { repairSceneSubjectCoverage } from './video/scene-subject-coverage';
import {
  ACTION3D_MOTIONS,
  CARRY_VERBS,
  STAGE_3D_MOTIONS,
  VERB_AS_MOTION,
  actorInstanceCount,
  composePerformance,
  declaredAction3D,
  deriveInteractionFromText,
  hasAnyMotionCue,
  hasThreeMotionCue,
  isDefaultEnginePlayable,
  isStage3DMotion,
  normalizeSceneInteraction,
  normalizeScenePerformance,
  type PuppetMotion,
  type SceneInteraction,
} from './video/scene-interaction';
import {
  arbitrateNativeTemplate,
  collectSceneCast,
  STORY_SCENE_TEMPLATE_ID,
  YIELDED_TEMPLATE_ID,
  type ArbitrationResult,
} from './video/native-template-arbiter';
import { createStoryboardWorkflowGuard } from './video/storyboard-workflow-guard';
import {
  ACTOR_RIGS,
  MOTION_DEFAULTS,
  resolveAction3D,
  resolveActorRig,
  resolvePuppet,
  resolvePuppetSequence,
} from './video/action3d-registry';
import { PROP_LABELS, matchLegacyProps } from './video/prop-lexicon';
import { attachPropArt, attachPropUsage, resolveLessonPropArt, type ScenePropEntry } from './video/prop-resolver';
import { STAGE_TEMPLATE_FILES } from './video/stage-template';
import { SNAIL_SHELL_STUDY_STAGE_SOURCE } from './video/snail-shell-study-source';
import { resolveStudyMode, type StudyMode } from './video/study-mode-routes';
import {
  ageMotionProfile,
  beatWindows,
  enforceAgeProfile,
  sanitizeBeats,
} from './video/choreography';
import {
  ANIMAL_SUBJECTS,
  ANIMAL_EMOJI_MAP,
  VECTOR_ANIMAL_IDS,
  animalVariantAssetPath,
  getInlineSvgAssetKeys,
  inferAnimalFromText,
  inferAnimalVariant,
  findAnimalMentions,
} from './animal-subjects.config';
import {
  ACTION_KEYWORDS,
  HABITAT_KEYWORDS,
  ENVIRONMENT_TAG_KEYWORDS,
  matchKeyword,
} from './visual-keywords.config';
import { checkTemplateFit } from './video/native-template-fit';
import { drawableCharacter, drawableItem, undrawableItems } from './video/render-drawability';
import { splitStageSubjects } from './video/stage-subjects';
import { declaredEnvironmentOf } from './video/environment-declaration';
import {
  auditSceneContract,
  declaredSemanticsOf,
  isTimeOfDay,
  normalizeSceneContract,
} from './video/scene-contract';
import { sceneContractMode } from './video/scene-contract-mode';
import { normalizeVoiceRole } from './video/voice-roles';

/**
 * 3D 舞台总开关。置 VIDEO_3D_STAGE=off 后，分镜不再挂 action3d，
 * 滑梯/拍球退回 ActionStage 的 2D 降级演出——线上出问题时的唯一回滚动作，
 * 不需要改代码或重部署。
 */
function is3dStageEnabled(): boolean {
  return (
    String(process.env.VIDEO_3D_STAGE ?? 'on')
      .trim()
      .toLowerCase() !== 'off'
  );
}

export interface AgentVideoRequest {
  topic: string;
  domain?: string;
  ageGroup?: '3-4' | '5-6';
  contentId: number;
  childId?: number;
  payload: Record<string, any>;
  signal?: AbortSignal;
  /**
   * 分镜阶段必须结束的时间点（epoch ms）。由队列按"任务截止 − 渲染引擎预估 − 出片余量"
   * 算出；超过它再生成/重试，渲染一定会被预算检查拒掉。
   */
  deadlineAt?: number;
}

export interface AgentVideoResult {
  storyboard: VideoStoryboard | null;
  qualityScore: number;
  qualityPassed: boolean;
  issues: string[];
  toolCalls: Array<{ tool: string; args: Record<string, any>; result: string }>;
  agentFiles: Map<string, string>;
}

export type DynamicRemotionFile = {
  path: string;
  content: string;
};

export type DynamicRemotionSceneSummary = {
  title: string;
  generatedVisual: string;
  template?: string;
  assetProvider?: string;
  assetLicense?: string;
  assetQuality?: number;
  hasCharacterAsset?: boolean;
  characterProvider?: string;
  backgroundProvider?: string;
};

export type DynamicRemotionManifest = {
  compositionId: string;
  files: DynamicRemotionFile[];
  props: Record<string, any>;
  assets: VisualAsset[];
  durationFrames: number;
  sceneAssetSummary: DynamicRemotionSceneSummary[];
};

@Injectable()
export class VideoGenerationAgentService {
  private readonly logger = new Logger(VideoGenerationAgentService.name);

  constructor(
    private readonly toolRegistry: ToolRegistryService,
    private readonly agentRegistry: AgentRegistryService,
    private readonly executorService: AgentExecutorService,
    private readonly skillRegistry: SkillRegistryService,
    private readonly visualAssetService: VisualAssetService,
  ) {}

  /**
   * Run the video-generator agent for a given topic and context.
   *
   * This executes the agent's tool-calling loop: the LLM decides which tools
   * to call (generateVideoContent, reviewVideoQuality, etc.) and in what order.
   */
  async generateViaAgent(request: AgentVideoRequest): Promise<AgentVideoResult> {
    const { topic, domain, ageGroup, contentId, childId, payload, signal } = request;
    signal?.throwIfAborted();

    this.logger.log(
      `[generateViaAgent] Starting agent pipeline: topic="${topic}", domain=${domain || 'auto'}, ageGroup=${ageGroup || '5-6'}`,
    );

    const context = this.buildAgentContext(contentId, childId, ageGroup);
    context.abortSignal = signal;
    const definition = videoGeneratorDefinition;
    context.metadata = {
      ...(context.metadata || {}),
      allowedSkillIds: definition.allowedSkills || [],
      // 分镜工具据此决定还能不能开新一轮重试（toolExecContext.extra 即 metadata）
      ...(request.deadlineAt ? { storyboardDeadlineAt: request.deadlineAt } : {}),
    };
    const toolDefs = this.getFilteredToolDefinitions(definition);

    const userMessage = this.buildUserMessage(topic, domain, ageGroup, payload);

    const messages: LlmMessage[] = [{ role: 'user', content: userMessage }];

    const toolCalls: AgentVideoResult['toolCalls'] = [];
    const workflow = createStoryboardWorkflowGuard({ deadlineAt: request.deadlineAt });

    const result = await this.executorService.runLoop(
      this.buildSystemPrompt(definition, context, userMessage),
      messages,
      toolDefs,
      definition.maxIterations,
      context,
      (event) => {
        workflow.record(event.toolName, event.result);
        toolCalls.push({
          tool: event.toolName,
          args: event.args,
          result: event.result,
        });
        this.logger.log(`[generateViaAgent] Tool call: ${event.toolName} → ${event.result}`);
      },
      16384,
      undefined,
      (toolName) => workflow.guard(toolName),
    );

    this.logger.log(
      `[generateViaAgent] Agent completed: ${toolCalls.length} tool calls, response length=${result.response.length}`,
    );

    const storyboard = this.extractStoryboard(toolCalls);
    const quality = this.extractQuality(toolCalls);
    const agentFiles = this.extractAgentFiles(toolCalls);

    return {
      storyboard,
      qualityScore: quality.score,
      qualityPassed: quality.passed,
      issues: quality.issues,
      toolCalls,
      agentFiles,
    };
  }

  /**
   * Build a per-task Remotion composition manifest from the final storyboard.
   *
   * The video-generator agent already receives the remotion-video-creation skill
   * in its prompt. This method turns the accepted storyboard into concrete
   * Remotion source files that follow those rules: frame-driven animation,
   * explicit sequences, inline SVG visuals, local static audio, and no runtime
   * filesystem/network/eval access.
   */
  async generateRemotionComposition(
    storyboard: VideoStoryboard,
    payload: Record<string, any> = {},
    agentFiles?: Map<string, string>,
  ): Promise<DynamicRemotionManifest> {
    const topic = this.toText(storyboard.topic || payload?.topic, 'lesson');
    const compositionId = `GeneratedLesson-${this.slugForComposition(topic)}`;
    const scenes = await this.buildDynamicSceneProps(storyboard, payload);
    const assets = this.collectManifestAssets(scenes);
    const durationFrames = Math.max(
      180,
      scenes.reduce((sum, scene) => sum + scene.durationFrames, 0),
    );

    const props = {
      title: this.toText(storyboard.title || payload?.title, topic),
      topic,
      domain: this.toText(storyboard.domain || payload?.domain, 'science'),
      durationFrames,
      scenes,
    };

    const agentLessonTsx = agentFiles?.get('GeneratedLesson.tsx');

    // 只走内置模板。模板是确定性组件：分层动画、字幕分页、舞台光都由帧驱动，
    // 同一主题每次产出稳定；画面风格由矢量素材库保证一致。
    // agent 现写 TSX 的路径已移除——两条并行代码路径会让校验、素材注入、
    // 版式修复都只能覆盖其中一条（此前 science 场景落到 emoji 兜底分支就是这么漏掉的）。
    if (agentLessonTsx) {
      this.logger.log(
        `[generateRemotionComposition] discarding agent-generated TSX (${agentLessonTsx.length} chars), built-in template is authoritative`,
      );
    }

    const files: DynamicRemotionFile[] = [
      {
        path: 'index.ts',
        content: [
          'import { registerRoot } from "remotion";',
          'import { RemotionRoot } from "./Root";',
          '',
          'registerRoot(RemotionRoot);',
          '',
        ].join('\n'),
      },
      {
        path: 'Root.tsx',
        content: this.buildGeneratedRootTsx(compositionId, durationFrames),
      },
      {
        path: 'GeneratedLesson.tsx',
        content: this.buildGeneratedLessonTsx(),
      },
      {
        path: 'character/SnailShellStudyStage.tsx',
        content: SNAIL_SHELL_STUDY_STAGE_SOURCE,
      },
      // 渲染层源码：姿态中枢 + 2D 角色 + 3D 舞台。
      // 单独成文件而不是塞进 GeneratedLesson 模板里：这几份是组件与运动学代码，
      // 混进模板串会让分镜层的改动极难定位。写入路径与源目录一致（character/、three/），
      // 相对 import 才能成立；任务目录在 src/video-remotion/.generated/ 下，
      // 因此能正常解析 remotion / three / @react-three/fiber / @remotion/three。
      ...STAGE_TEMPLATE_FILES,
    ];

    const sceneAssetSummary = scenes.map((scene) => ({
      title: scene.title,
      template: scene.template,
      generatedVisual: scene.generatedVisual,
      assetProvider: scene.visualAssets?.assetProvider,
      assetLicense: scene.visualAssets?.license,
      assetQuality: scene.visualAssets?.qualityScore,
      hasCharacterAsset: scene.visualAssets?.hasCharacterAsset,
      characterProvider: scene.visualAssets?.characterProvider,
      backgroundProvider: scene.visualAssets?.backgroundProvider,
    }));

    const manifest: DynamicRemotionManifest = {
      compositionId,
      files,
      props,
      assets,
      durationFrames,
      sceneAssetSummary,
    };

    this.validateGeneratedManifest(manifest, storyboard);
    this.logger.log(
      `[generateRemotionComposition] dynamic Remotion manifest ready: compositionId=${compositionId}, scenes=${scenes.length}, durationFrames=${durationFrames}, remotionSkillGuidance=${this.hasRemotionSkillGuidance() ? 'enabled' : 'missing'}, visuals=${sceneAssetSummary
        .map(
          (s) =>
            `${s.title}:${s.generatedVisual}:assetProvider=${s.assetProvider || 'svgFallback'}:characterProvider=${s.characterProvider || ''}:backgroundProvider=${s.backgroundProvider || ''}:license=${s.assetLicense || ''}:assetQuality=${s.assetQuality || 0}`,
        )
        .join(', ')}`,
    );
    return manifest;
  }

  /**
   * 确定性渲染前预检：只拦真正画不出来的问题（无主体结构、非法 figure/sceneGraph、超出安全区）。
   * 模板与旁白对不上只在这一幕除模板外没有别的可画结构时才算"无主体结构"；
   * 有 figure/关系图/演出/道具/白板的幕，模板会让位而不是整任务失败（auditNativeTemplateFit 可查原因）。
   * 返回空数组表示可渲染；非空时调用方应直接失败，避免烧掉完整渲染预算。
   * `validateNativeTemplates` 已不再产生错误，仅为兼容旧调用方保留。
   */
  preflightStoryboard(
    storyboard: VideoStoryboard,
    payload: Record<string, any> = {},
    options: { requireExplicitVisual?: boolean; validateNativeTemplates?: boolean } = {},
  ): string[] {
    const scenes = Array.isArray(storyboard?.scenes) ? storyboard.scenes : [];
    if (scenes.length === 0) return ['storyboard has no scenes'];

    const topic = this.toText(payload?.topic || storyboard?.topic);
    const errors: string[] = [];

    scenes.forEach((scene: any, index: number) => {
      const label = `scene-${index + 1}`;
      const template = this.toText(
        scene?.animationTemplate?.id || scene?.animationTemplate || scene?.visual?.templateId,
      );
      const sceneText = this.toText(
        `${scene?.title || ''} ${scene?.narration || ''} ${scene?.visualDescription || ''} ${scene?.onScreenText || ''}`,
      );
      const _sourceText = `${sceneText} ${topic}`;
      const hasFigure = !!scene?.figure;
      const hasGraph = !!scene?.sceneGraph;
      const graph = normalizeSceneGraph(scene?.sceneGraph);
      const figureResult = normalizeRenderableFigure(scene?.figure, storyboard?.visualTheme?.accentColor);
      const hasPerformance =
        (Array.isArray(scene?.performance?.actions) && scene.performance.actions.length > 0) ||
        (Array.isArray(scene?.interaction?.actors) && scene.interaction.actors.length > 0);
      const hasProps = Array.isArray(scene?.props) && scene.props.length > 0;
      const hasWhiteboard =
        !!scene?.whiteboard ||
        !!scene?.visual?.whiteboard ||
        template === 'language.whiteboard-story' ||
        template === 'math.whiteboard-explain' ||
        template === 'science.whiteboard-process' ||
        template === 'art.whiteboard-demo';

      if (hasFigure && !figureResult.ok) {
        // strictNullChecks=false 下判别联合不收窄，拒绝分支显式断言
        const { reason } = figureResult as { reason: string };
        errors.push(
          reason === 'safe-area'
            ? `${label}: figure content outside shared safe area`
            : `${label}: invalid figure (${reason})`,
        );
      }
      if (this.toText(scene?.title).length > 24) {
        errors.push(`${label}: scene title exceeds safe-area text budget`);
      }
      if (this.toText(scene?.onScreenText).length > 30) {
        errors.push(`${label}: on-screen text exceeds safe-area text budget`);
      }
      if (hasGraph && !graph) {
        errors.push(`${label}: invalid sceneGraph`);
      }

      // 模板必须通过 §7.1 的引用 + 能力核对才算承载主体；不符时渲染仲裁会让这一幕
      // 换一种画法（auditNativeTemplateFit 可查原因），只有"除此之外没有任何可画
      // 结构"才会在预检阶段判死。
      const templateFit = checkTemplateFit(template, this.nativeTemplateFitInput(scene, storyboard, payload));
      const hasExplicitVisual =
        figureResult.ok || !!graph || hasPerformance || hasProps || hasWhiteboard;
      // 模板通过"引用 + 能力"核对，就算它承载了主体；不再按课程领域写主题正则
      const templateCarriesSubject = templateFit.fit;
      if (
        options.requireExplicitVisual !== false &&
        !hasExplicitVisual &&
        !templateCarriesSubject
      ) {
        errors.push(`${label}: no renderable subject structure for topic "${topic}"`);
      }

      // 可画性预检：story-scene 是唯一视觉结构时，模板声明的物品必须落在
      // 渲染端词表里。画不出就不是"画得简单"，而是"画错"——在入队前拒绝，
      // 不烧完整渲染预算。有 figure/graph/演出/道具时交给渲染仲裁让位。
      if (template === STORY_SCENE_TEMPLATE_ID && !hasExplicitVisual) {
        const params =
          scene?.animationTemplate?.params ||
          scene?.animationParams ||
          scene?.visual?.templateParams ||
          {};
        const templateItems = (Array.isArray(params?.items) ? params.items : [])
          .map((item: any) => this.toText(typeof item === 'string' ? item : item?.label || item?.id))
          .filter(Boolean);
        const missingItems = undrawableItems(templateItems);
        if (missingItems.length) {
          errors.push(
            `${label}: unrenderable_subjects (${missingItems
              .map((item) => `item:${item}`)
              .join(', ')}); story-scene cannot draw them and no alternative structure exists`,
          );
        }
      }
    });

    return errors;
  }

  /** 模板核对的输入：preflight 审计与渲染仲裁必须用同一份文本/语义 */
  private nativeTemplateFitInput(
    scene: any,
    _storyboard: VideoStoryboard,
    _payload: Record<string, any> = {},
  ): {
    templateReason?: string;
    narration: string;
    params?: Record<string, any>;
    declaredSemantics: ReturnType<typeof declaredSemanticsOf>;
  } {
    const contract = normalizeSceneContract(scene);
    const params = [
      scene?.animationTemplate?.params,
      scene?.animationParams,
      scene?.visual?.templateParams,
    ].find(
      (value) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0,
    ) as Record<string, any> | undefined;
    return {
      templateReason:
        this.toText(scene?.animationTemplate?.templateReason || scene?.templateReason) || undefined,
      narration: this.toText(scene?.narration),
      ...(params ? { params } : {}),
      declaredSemantics: declaredSemanticsOf(contract),
    };
  }

  /**
   * 知识模板匹配审计（非致命）：列出哪些幕的模板会在渲染时让位，以及原因
   * （missing-reason/unquoted/label-mismatch/semantics-unconsumed）。
   * 只用于日志/诊断，不阻止渲染。
   */
  auditNativeTemplateFit(storyboard: VideoStoryboard, payload: Record<string, any> = {}): string[] {
    const scenes = Array.isArray(storyboard?.scenes) ? storyboard.scenes : [];
    const notes: string[] = [];
    scenes.forEach((scene: any, index: number) => {
      const template = this.toText(
        scene?.animationTemplate?.id || scene?.animationTemplate || scene?.visual?.templateId,
      );
      if (!template) return;
      const fit = checkTemplateFit(
        template,
        this.nativeTemplateFitInput(scene, storyboard, payload),
      );
      if (!fit.fit) {
        notes.push(`scene-${index + 1}: ${template} will yield (${fit.reason}: ${fit.detail})`);
      }
    });
    return notes;
  }

  /**
   * Step 1 only: Generate storyboard via LLM tool without running the full agent loop.
   * Use this when you only need the storyboard data but want the render service
   * to handle rendering independently.
   */
  async generateStoryboard(
    topic: string,
    domain?: string,
    ageGroup?: '3-4' | '5-6',
  ): Promise<VideoStoryboard | null> {
    this.logger.log(
      `[generateStoryboard] topic="${topic}", domain=${domain || 'auto'}, ageGroup=${ageGroup || '5-6'}`,
    );

    const tool = this.toolRegistry.get('generateVideoContent');
    if (!tool) {
      this.logger.warn('generateVideoContent tool not registered');
      return null;
    }

    const execContext: ToolExecutionContext = {
      ageGroup: ageGroup || '5-6',
      conversationId: `video-storyboard-${Date.now()}`,
      extra: {},
    };

    const result = await tool.execute(
      {
        topic,
        domain: domain || undefined,
        ageGroup: ageGroup || undefined,
        sceneCount: 5,
      },
      execContext,
    );

    if (!result.success || !result.data) {
      this.logger.warn(`[generateStoryboard] Tool failed: ${result.error || 'no data'}`);
      return null;
    }

    return result.data as VideoStoryboard;
  }

  /**
   * Generate a fallback storyboard using the video data tool directly (no agent loop).
   * Called when the full agent pipeline times out — provides a quick storyboard
   * so the engine renderers (especially dynamic-remotion) can still produce a video.
   */
  async generateFallbackStoryboard(
    topic: string,
    domain?: string,
    ageGroup?: string,
    signal?: AbortSignal,
  ): Promise<VideoStoryboard | null> {
    signal?.throwIfAborted();
    const ageSanitized: '3-4' | '5-6' = ageGroup === '3-4' ? '3-4' : '5-6';
    try {
      if (typeof (this as any).generateVideoContentTool?.execute === 'function') {
        const result = await (this as any).generateVideoContentTool.execute(
          { topic, ageGroup: ageSanitized, slideCount: 5 },
          { abortSignal: signal } as any,
        );
        signal?.throwIfAborted();
        if (result?.data) {
          return result.data as VideoStoryboard;
        }
      }
    } catch (e: any) {
      signal?.throwIfAborted();
      this.logger.warn(
        `[generateFallbackStoryboard] generateVideoContentTool failed: ${e.message}`,
      );
    }

    try {
      if (typeof (this as any).generateVideoDataTool?.execute === 'function') {
        const result = await (this as any).generateVideoDataTool.execute(
          { topic, ageGroup: ageSanitized, slideCount: 5 },
          { abortSignal: signal } as any,
        );
        signal?.throwIfAborted();
        if (result?.data?.slides) {
          const scenes = result.data.slides.map((slide: any, i: number) => ({
            sequence: i + 1,
            title: slide.title || `场景${i + 1}`,
            narration: slide.narration || `我们来学习${topic}的第${i + 1}个知识点`,
            onScreenText: slide.subtitle || slide.title || '',
            visualDescription: `${topic}场景：${slide.title || ''}，卡通教育风格`,
            durationSec: 6,
            accentColor: slide.accentColor || '#4D96FF',
            bgColor: slide.bgColor || '#EBF5FF',
          }));
          return {
            topic,
            title: result.data.title || `认识${topic}`,
            domain: domain || 'general',
            totalDurationSec: scenes.length * 6,
            sceneCount: scenes.length,
            scenes,
            visualTheme: {
              primaryPalette: '#4A90D9',
              accentColor: '#FF6B35',
              mood: 'playful' as const,
            },
            narrativeArc: `介绍和学习${topic}的相关知识`,
          };
        }
      }
    } catch (e: any) {
      signal?.throwIfAborted();
      this.logger.warn(`[generateFallbackStoryboard] generateVideoDataTool failed: ${e.message}`);
    }

    return null;
  }

  async reviewQuality(
    topic: string,
    scenes: Array<Record<string, any>>,
    ageGroup?: '3-4' | '5-6',
  ): Promise<{
    passed: boolean;
    score: number;
    issues: string[];
    suggestions: string[];
  } | null> {
    const tool = this.toolRegistry.get('reviewVideoQuality');
    if (!tool) {
      this.logger.warn('reviewVideoQuality tool not registered');
      return null;
    }

    const narrations = scenes.map((s) => s.narration || '').filter(Boolean);

    const execContext: ToolExecutionContext = {
      ageGroup: ageGroup || '5-6',
      conversationId: `video-review-${Date.now()}`,
      extra: {},
    };

    const result = await tool.execute(
      {
        topic,
        scenes,
        narrations,
        ageGroup: ageGroup || undefined,
      },
      execContext,
    );

    if (!result.success || !result.data) {
      this.logger.warn(`[reviewQuality] Tool failed: ${result.error || 'no data'}`);
      return null;
    }

    const data = result.data as any;
    return {
      passed: Boolean(data.passed),
      score: Number(data.score) || 0,
      issues: Array.isArray(data.issues) ? data.issues : [],
      suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
    };
  }

  private buildAgentContext(
    contentId: number,
    childId?: number,
    ageGroup?: '3-4' | '5-6',
  ): AgentContext {
    return {
      childId: childId ?? undefined,
      parentId: undefined,
      ageGroup: ageGroup || '5-6',
      conversationId: `video-gen-${contentId}-${Date.now()}`,
      messages: [],
      depth: 0,
      abortSignal: undefined,
      metadata: { contentId },
    };
  }

  private buildSystemPrompt(
    definition: AgentDefinition,
    context: AgentContext,
    input = '',
  ): string {
    let prompt = definition.buildSystemPrompt(context);
    prompt = this.injectSkills(prompt, definition.allowedSkills, input, context.ageGroup);
    return prompt;
  }

  private buildUserMessage(
    topic: string,
    domain?: string,
    ageGroup?: '3-4' | '5-6',
    payload?: Record<string, any>,
  ): string {
    const parts = [
      `请为以下主题生成教学视频：${topic}`,
      `领域：${domain || '自动检测'}`,
      `年龄段：${ageGroup || '5-6'}`,
    ];

    if (payload?.title) {
      parts.push(`课程标题：${payload.title}`);
    }
    if (payload?.summary) {
      parts.push(`课程概要：${payload.summary}`);
    }

    parts.push(
      '',
      '请按以下步骤执行：',
      '1. 调用 generateVideoContent 生成分镜脚本（场景、旁白、屏幕文字、画面主体）',
      '2. 调用 reviewVideoQuality 检查分镜质量',
      '3. 质量分低于 70 时，修改分镜文字后重新生成；不需要写任何代码',

      // 画面由内置模板 + 本地矢量素材库确定性渲染，模型只负责文字与结构。
      '画面由系统渲染，你不需要编写 React/TSX/SVG 代码，也没有相应工具。',

      '⚠️ 旁白里必须出现具体主体名词（老虎、苹果、小汽车、月亮……），素材库靠名词检索主体；',
      '只写「小动物」「这个东西」会导致检索落空，画面退回几何示意图。',
    );

    return parts.join('\n');
  }

  private truncateForPrompt(value: string, maxChars: number): string {
    if (value.length <= maxChars) return value;
    return `${value.slice(0, maxChars)}\n...[truncated ${value.length - maxChars} chars]`;
  }

  private injectSkills(
    systemPrompt: string,
    allowedSkills?: string[],
    input = '',
    ageGroup?: AgentContext['ageGroup'],
  ): string {
    if (!allowedSkills || allowedSkills.length === 0) return systemPrompt;

    const skills = this.skillRegistry.findByIntent(input, allowedSkills, ageGroup);
    if (skills.length === 0) return systemPrompt;

    const index = skills
      .map((s) => {
        const d = s.definition;
        const vars = d.variables
          .filter((v) => v.required)
          .map((v) => v.name)
          .join(', ');
        return `- **${d.id}**: ${d.description}${vars ? ` (required: ${vars})` : ''}`;
      })
      .join('\n');

    this.logger.log(
      `[injectSkills] Injecting skill index: ${skills
        .map((skill) => `${skill.definition.id}@${skill.definition.sourceDir || 'unknown'}`)
        .join(', ')}`,
    );

    return `${systemPrompt}\n\n## Available Skills\n\nCall \`loadSkill\` with a skillId to get the full instructions when needed.\n\n${index}`;
  }

  private hasRemotionSkillGuidance(): boolean {
    const skill = this.skillRegistry.get?.('remotion-video-creation');
    if (!skill) return false;
    skill.ensureContentLoaded?.();
    const rules = skill.definition.rules || [];
    const searchable = `${skill.definition.body || ''}\n${rules
      .map((rule) => `${rule.name}\n${rule.content}`)
      .join('\n')}`;
    return searchable.includes('<Img') && searchable.includes('staticFile') && rules.length > 0;
  }

  private getFilteredToolDefinitions(definition: AgentDefinition): any[] | undefined {
    return this.toolRegistry.getToolDefinitions((tool: any) => {
      const { allowedTools, disallowedTools } = definition;
      if (allowedTools && allowedTools.length > 0 && !allowedTools.includes(tool.metadata.name))
        return false;
      if (disallowedTools && disallowedTools.includes(tool.metadata.name)) return false;
      return true;
    });
  }

  /** 场景规范化 + 素材解析。dynamic-remotion 与 agent-remotion 共用，保证两引擎素材/图形口径一致。 */
  async buildDynamicSceneProps(
    storyboard: VideoStoryboard,
    payload: Record<string, any>,
    signal?: AbortSignal,
    options: { assetPolicy?: 'full' | 'local' } = {},
  ): Promise<Array<Record<string, any>>> {
    signal?.throwIfAborted();
    const topic = this.toText(storyboard.topic || payload?.topic, 'lesson');
    const ageGroup = payload?.ageGroup === '3-4' ? '3-4' : '5-6';
    const contractMode = sceneContractMode();
    const scenes = Array.isArray(storyboard.scenes) ? storyboard.scenes : [];
    const sourceScenes =
      scenes.length > 0
        ? scenes
        : [
            {
              title: topic,
              narration: `Let's learn about ${topic}.`,
              visualDescription: topic,
              durationSec: 6,
            },
          ];

    /**
     * 场地：**逐幕定**，但整课共用一把尺度。
     *
     * 上一版是"整课一处场地"，理由是"换场地等于瞬移"。现在改成幕级，是因为
     * 有真实需求（从森林回到家）。原来那条理由并没有消失，它变成了两条更强的
     * 不变量（见 video/scene-venue.ts）：
     *
     *   1. 没有场地线索的幕**继承上一幕**——不会出现森林 → 草地 → 森林的瞬移；
     *   2. 基准缩放仍是整课一把：本课有滑梯时，每幕都带 scaleSlide，于是室内幕
     *      不会把熊放大（比例一致性优先于"室内显得饱满"）。
     *
     * 先截断再解析：`slice(0, 8)` 之后才算场地，否则第 10 幕的滑梯会把整课的
     * 基准缩放压小，而那一幕根本不会渲染。
     */
    const renderScenes = sourceScenes.slice(0, 8);
    if (sourceScenes.length > renderScenes.length) {
      this.logger.warn(
        `[buildDynamicSceneProps] 分镜 ${sourceScenes.length} 幕，只渲染前 ${renderScenes.length} 幕`,
      );
    }
    const lessonHint = this.resolveLessonWorld(renderScenes, topic);
    /**
     * 课程包 watchScene 按场景序号兜底（模板、参数、契约字段）的前提：两边逐幕对齐。
     *
     * 分镜代理会重写幕数。任务 901 分镜 6 幕、课程包 4 幕，第 4 幕分镜没写模板，
     * 按序号拿到了课程包第 4 幕（总结）的 action.recap，"一起看书"被画成总结清单。
     * 幕数不同时序号没有意义，整份不兜底；幕数相同时保留原行为（混色对等参数
     * 常被代理重写丢掉，需要从课程包补回）。
     */
    const packScenes: any[] = Array.isArray(payload?.watchScene?.scenes) ? payload.watchScene.scenes : [];
    const alignedPackScenes: any[] = packScenes.length === sourceScenes.length ? packScenes : [];
    if (packScenes.length && !alignedPackScenes.length) {
      this.logger.log(
        `[buildDynamicSceneProps] 课程包 watchScene ${packScenes.length} 幕与分镜 ${sourceScenes.length} 幕不对齐，不按序号兜底`,
      );
    }
    const sceneWorlds: SceneWorld[] = resolveSceneVenues(
      renderScenes.map((scene: any, index: number) => {
        const payloadScene = alignedPackScenes[index];
        const rawSetting =
          scene?.setting ?? payloadScene?.setting ?? payloadScene?.visual?.setting;
        const tod = typeof rawSetting === 'string' ? rawSetting : rawSetting?.timeOfDay;
        // 声明优先：分镜写了场地就照用，keyword 只负责没写的幕
        const declaredVenue =
          typeof rawSetting === 'string' ? undefined : rawSetting?.venue;
        // 环境声明（background 自由字符串）同样是事实：声明了海边沙滩，
        // 场地就按声明映射，旁白关键词不许改判成公园。
        const declaredEnvironment =
          declaredEnvironmentOf(scene).background ||
          declaredEnvironmentOf(payloadScene).background;
        return {
          text: this.sceneVenueText(scene),
          usesSlide: this.sceneUsesSlide(scene),
          ...(isTimeOfDay(tod) ? { timeOfDay: tod } : {}),
          ...(typeof declaredVenue === 'string' ? { declaredVenue } : {}),
          ...(declaredEnvironment ? { declaredEnvironment } : {}),
        };
      }),
      lessonHint,
    );

    const builtScenes = renderScenes.map((rawScene: any, index: number) => {
      let scene = rawScene;
      const sceneWorld = sceneWorlds[index];
      const title = this.toText(
        scene?.title || scene?.scene || scene?.shot,
        `${topic} ${index + 1}`,
      ).slice(0, 32);
      const narration = this.toText(scene?.narration, title).slice(0, 260);
      const voiceRole = normalizeVoiceRole(scene?.voiceRole);
      const visualDescription = this.toText(
        scene?.visualDescription || scene?.imagePrompt || scene?.visualPrompt,
        `${topic} animated teaching scene`,
      );
      const onScreenText = this.toText(
        scene?.onScreenText || scene?.caption || scene?.concept,
        title,
      ).slice(0, 32);
      const durationSec = this.toInt(scene?.durationSec, 6, 4, 18);
      // 画面描述优先：旁白可能先提"兔兔"再讲"小熊把皮球递出去"，
      // 但这一幕真正要画的是视觉描述里的角色与物品。topic 只作最后兜底，
      // 否则课程标题里的动物会抢走每一幕的视觉主角。
      const sceneSource = `${visualDescription} ${title} ${narration} ${onScreenText}`;
      const source = `${sceneSource} ${topic}`;
      const tags = this.inferDynamicAssetTags(source);
      const action = this.inferDynamicAction(source);
      const habitat = this.inferDynamicHabitat(source);
      const animalResult = inferAnimalFromText(source);
      const animalConfig = animalResult?.config ?? null;
      const assetKey = animalResult?.id || 'topic';
      // 专用舞台优先：壳的生长/螺旋练习不能被补出来的完整动物替换。
      const snailShellStudy = this.inferStudyMode(assetKey, sceneSource, scene);
      const subjectCoverage = repairSceneSubjectCoverage(scene, {
        preserveSpecializedStage: !!snailShellStudy,
      });
      scene = subjectCoverage.scene;
      if (subjectCoverage.repairs.length) {
        this.logger.log(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」补全教学主体: ` +
            subjectCoverage.repairs.map((repair) => `${repair.kind}:${repair.label}`).join(', '),
        );
      }
      if (subjectCoverage.unresolved.length) {
        this.logger.warn(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」仍有未落地的动作主体: ` +
            subjectCoverage.unresolved.join('、'),
        );
      }
      // 台词/视觉描述里点名的实物（皮球、饼干…）也进画面，
      // 否则孩子听到"看看小熊手里的皮球"时画面只有一只动物站着。
      //
      // 两条来源，优先级固定：
      //  1. **分镜声明**（`props[]`，自由字符串）——名字由写分镜的模型给，
      //     我们只约束数量/字符/落在哪里。这是唯一开放的路：加一个道具
      //     不需要改代码、不需要发版。
      //  2. 词表兜底（`inferSceneProps`）——只服务没有 `props` 字段的历史分镜，
      //     随老任务淘汰。开关关掉时连声明也不读，等于完全回到旧行为。
      /**
       * 分镜声明是唯一开放的道具来源。开关关闭时连声明也不读，等于完全回到旧行为。
       * - off：不读 props（`PROP_GEN` 未开）
       * - props：只读 name/place/heightRatio/holder（旧契约）
       * - v2：额外读 anchor/affords/count/state/parts/quote 与 setting
       */
      /**
       * 课程包转来的 watchScene 是另一个入口：模板/参数一直按场景索引兜底，
       * 新契约字段也走同一条规则，否则课程包里的 setting/props/track 会在
       * 中途被静默丢掉（方案 §3.1 #5）。
       */
      const payloadScene = alignedPackScenes[index];
      const rawProps = scene?.props ?? scene?.visual?.props ?? payloadScene?.props ?? payloadScene?.visual?.props;
      const environment = sceneEnvironmentInput({
        // 幕文本要和背景声明一起进来：分镜只写 background.type，具体地点
        // 得从这一幕自己的旁白/标题/画面描述里读（见 scene-place.ts）。
        title,
        narration,
        visualDescription,
        onScreenText,
        background: scene?.background ?? scene?.visual?.background ?? payloadScene?.background ?? payloadScene?.visual?.background,
        overlays: scene?.overlays ?? scene?.visual?.overlays ?? payloadScene?.overlays ?? payloadScene?.visual?.overlays,
        props: rawProps,
      });
      const contractSource = {
        setting: scene?.setting ?? payloadScene?.setting ?? payloadScene?.visual?.setting,
        styleId: scene?.styleId ?? payloadScene?.styleId ?? payloadScene?.visual?.styleId,
        props: Array.isArray(rawProps) ? rawProps.filter(
          (prop: any) => !['overlay', 'decoration'].includes(prop?.kind)) : rawProps,
        track: scene?.track ?? payloadScene?.track ?? payloadScene?.visual?.track,
        animationTemplate:
          scene?.animationTemplate ??
          payloadScene?.animationTemplate ??
          (payloadScene?.visual?.templateId
            ? { id: payloadScene.visual.templateId, params: payloadScene.visual.templateParams }
            : undefined),
      };
      const contract = contractMode === 'off' ? null : normalizeSceneContract(contractSource);
      const declaredProps: ScenePropEntry[] = contract
        ? contractMode === 'v2'
          ? contract.props
          : contract.props.map((prop) => ({
              id: prop.id,
              label: prop.label,
              heightRatio: prop.heightRatio,
              // props 模式没有承载关系：on/in 不在这个契约里，退到地面
              place: prop.place === 'on' || prop.place === 'in' ? 'floor' : prop.place,
              ...(prop.holder ? { holder: prop.holder } : {}),
            }))
        : [];
      const props: ScenePropEntry[] = declaredProps.length
        ? declaredProps
        : this.inferSceneProps(`${visualDescription} ${narration} ${onScreenText}`);
      // 角色交互层：把"小熊把皮球递给小兔"这类关系变成结构化动作，
      // 让画面演出"谁对谁做什么"而不是只把角色和道具并排摆出来。
      // 分镜若已带 interaction（LLM 新输出）优先用校验后的版本，否则从文案确定性提取。
      // 旁白也要进角色识别：visualDescription 是英文（"a cheerful bear"），
      // 英文别名能认出角色但认不出"小熊乐乐"这种叫法；旁白才是孩子听到的名字，
      // 而且总结幕常常只有旁白提到角色（"小熊先玩滑梯，再拍皮球"）。
      const mentions = findAnimalMentions(`${visualDescription} ${narration} ${source}`);
      /**
       * 演出契约的读取顺序：performance（一幕多动作）→ interaction（兼容读）
       * → 文案确定性提取（旧分镜兜底）。
       *
       * 三级都不能省：performance 是新契约，模型可能整份写坏（动词不在白名单），
       * 这时必须退到 interaction 而不是直接掉到静态构图——退一步还有画面，
       * 全退就是白卡片。
       */
      const speechContext = `${title} ${narration} ${onScreenText}`;
      const normalizedPerformance = normalizeScenePerformance(scene?.performance);
      const performance = normalizedPerformance
        ? {
            actions: normalizedPerformance.actions.map((action) =>
              this.stripUnalignedGreeting(action, speechContext),
            ),
          }
        : null;
      const composed = performance ? composePerformance(performance) : null;
      const declaredInteraction = normalizeSceneInteraction(scene?.interaction);
      /**
       * 默认引擎演不出来的声明（attract / grow 只有 blender-3d 的模板能演）不能当这一幕
       * 的演出：ActionStage 认不出动词会一路走到 return null，整幕只剩背景，连画板/关系图
       * 都被顶掉。退回下一级声明，与"动词不在白名单"时一致；声明本身留给 blender-3d 读。
       */
      const playablePrimary =
        composed && isDefaultEnginePlayable(composed.primary) ? composed.primary : null;
      const playableDeclared =
        declaredInteraction && isDefaultEnginePlayable(declaredInteraction)
          ? declaredInteraction
          : null;
      const interaction =
        playablePrimary ||
        (playableDeclared
          ? this.stripUnalignedGreeting(playableDeclared, speechContext)
          : null) ||
        deriveInteractionFromText({
          visualDescription,
          narration,
          onScreenText,
          mentions,
          propIds: props.map((p) => p.id),
        });
      /**
       * 舞台主角必须挑一个**画得出来**的演员：声明里的第一人可能是老师/小朋友
       * 这类没有骨架的形象，直接拿 actors[0] 会让整幕落进矢量单人舞台——
       * 同场声明的小熊、小兔通通消失（实测"只有老师头像"）。只要演员表里
       * 有人有骨架，就让骨架演员上台、其余有骨架的当 guests；无骨架的
       * 仍以旁观者名条出现，不丢信息。
       */
      const riggedDeclaredActor = (interaction?.actors ?? []).find(
        (actor) =>
          !!actor.id && Object.prototype.hasOwnProperty.call(ACTOR_RIGS, actor.id),
      );
      const motionActorId =
        interaction?.puppet?.actorId ||
        riggedDeclaredActor?.id ||
        interaction?.actors[0]?.id;
      const actorSupportsRig =
        !!motionActorId && Object.prototype.hasOwnProperty.call(ACTOR_RIGS, motionActorId);
      // 降级可观测。文案里明明在演一个动作，却没有 interaction 承载它——
      // 绝大多数是回顾/列举幕被主动拦掉（合理），剩下的是路由漏了（bug）。
      // 以前这类降级完全无声，只能靠人眼抽帧；整整两幕就是这样静默丢掉的。
      // 现在留一条 warn，跑完一遍日志就能看出"哪一幕该动却没动"。
      if (!interaction) {
        const cue = hasAnyMotionCue(`${visualDescription} ${narration}`);
        if (cue) {
          this.logger.warn(
            `[buildDynamicSceneProps] 场景${index + 1}「${title}」含动作线索 "${cue}" 但未产出 interaction，` +
              `该幕退回静态构图（回顾/列举幕可忽略，否则说明路由漏了）`,
          );
        }
      }
      // 写坏了与演不全，是两种不同的故障，分开记：
      //  - 整份 performance 不合法 → 契约/提示词问题，看这一条就知道模型写了什么；
      //  - 只是部分动作串不上 → 能力边界（多动作里有攀爬、双人动作），属正常取舍。
      if (scene?.performance && !performance) {
        this.logger.warn(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」的 performance 无可用动作，` +
            `已回落到 interaction/文案推导`,
        );
      }
      if (composed && composed.dropped.length) {
        this.logger.warn(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」的演出有 ${composed.dropped.length} 个动作` +
            `无法串演（${composed.dropped.join('/')}），只播「${composed.primary.verb}」及之前的地面动作`,
        );
      }
      /**
       * 分镜没写模板时直接落在推导舞台上。
       *
       * 以前动物主题会合成一个 `science.animal-abilities/habitat` 的 id——它在
       * 渲染路由和能力表里都不存在，仲裁每次都以 unknown-template 让位到推导舞台。
       * 画面没差别，但证据里多出一条假的"模板能力缺口"（任务 84 第 5 幕就被误判成
       * 需要补模板）。没有分镜作者选的模板，就没有可仲裁的对象。
       */
      const authoredTemplate = this.toText(
        scene?.animationTemplate?.id ||
          scene?.animationTemplate ||
          scene?.visual?.templateId ||
          payloadScene?.animationTemplate?.id ||
          payloadScene?.animationTemplate ||
          payloadScene?.visual?.templateId,
      );
      const template = authoredTemplate || YIELDED_TEMPLATE_ID;
      /**
       * 模板从哪来（证据用）。payload-index = 分镜本身没写模板，按场景序号从课程包
       * watchScene 兜底拿的——只有分镜与课程包逐幕对齐时才可靠；分镜代理重写后幕数
       * 不同（任务 901：6 幕对 4 幕），序号兜底会把别的幕的模板套过来。
       */
      const templateOrigin: 'storyboard' | 'payload-index' | 'none' = this.toText(
        scene?.animationTemplate?.id || scene?.animationTemplate || scene?.visual?.templateId,
      )
        ? 'storyboard'
        : authoredTemplate
          ? 'payload-index'
          : 'none';

      // 混色动画参数：storyboard 走 animationTemplate.params，course-pack 转来的
      // 分镜走 animationParams / visual.templateParams。三处都收，交给渲染模板
      // 画真实的「红+黄=橙」而不是通用单色同心圆。
      // 最后一档从 payload.watchScene 按场景索引兜底——agent 重写的 storyboard
      // 常常丢掉 params，但原始课程 JSON 里一定带着混色对。
      const rawTemplateParams = [
        scene?.animationTemplate?.params,
        scene?.animationParams,
        scene?.visual?.templateParams,
        payloadScene?.animationTemplate?.params,
        payloadScene?.visual?.templateParams,
        payloadScene?.animationParams,
      ].find(
        (value) =>
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.keys(value).length > 0,
      );
      const mixPairs = this.normalizeMixPairs(rawTemplateParams);

      // QA 参数修复轮会往分镜写显式覆盖；旧分镜无这两个字段，推导行为不变
      const accentOverride =
        typeof scene?.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(scene.accentColor)
          ? scene.accentColor
          : null;
      const accentColor =
        accentOverride || animalConfig?.accentColor || this.resolveSceneAccent(tags, index);
      /**
       * 旁白明确"不说话/沉默"时，动作里残留的 speak 不应再冒泡——画面与
       * 孩子听到的句子直接矛盾，是 QA 必判的图文不符。
       */
      const silentNarration = /不说话|没有说话|没吭声|不出声|一声不吭|沉默|沉默不语/.test(narration);
      /**
       * 表情通道：旁白已经把情绪说给孩子听了（"耳朵耷拉下来""开心地笑了"），
       * 画面却永远一张笑脸，是另一种图文不符。只认旁白的显式情绪词。
       * 一幕里两种情绪都有时带反转点，别让最后那句"真甜呀"还在哭。
       */
      const moodArc = resolveSceneMood(narration, silentNarration);
      const sceneMood = moodArc.mood;

      // 画板优先，且与关系图互斥：图形本身就是知识时，"节点+标签"是降级表达。
      // 校验不过就整份丢掉，退回关系图，绝不把脏几何带进渲染器。
      const figureResult = normalizeFigureSpec(scene?.figure, accentColor);
      const figure = figureResult.ok ? figureResult.spec : undefined;
      if (!figureResult.ok && scene?.figure) {
        this.recordFigureSignal(
          topic,
          scene,
          (figureResult as { reason?: string }).reason || 'invalid',
        );
      }

      // 未通过校验的图直接丢弃，模板会退回单主体路径，而不是带着脏数据渲染
      const sceneGraph = figure ? null : normalizeSceneGraph(scene?.sceneGraph);
      if (!figure && !sceneGraph) {
        this.recordGraphSignal(topic, scene, scene?.sceneGraph ? 'invalid' : 'missing');
      }
      // beats 是新增的编排层：只有分镜真的带了 beats 才启用解释器。
      // 旧分镜（无 beats 字段）走原路径，已缓存任务重渲逐像素不变——
      // 这也是"未改动场景零差异"回归的边界。
      const choreography =
        Array.isArray(scene?.beats) && scene.beats.length
          ? this.buildSceneChoreography(
              scene.beats,
              narration,
              durationSec,
              ageGroup,
              sceneGraph,
              figure,
            )
          : undefined;

      // 三维动作：分镜只给"谁在什么道具上做什么"，坐标与资产在这里定死。
      // 解析失败（id 写错、动作与道具不匹配、场景太短）就整份丢掉，
      // 渲染层退回 2D 演出——绝不带着半截参数去建几何体。
      const action3d =
        interaction && actorSupportsRig && is3dStageEnabled()
          ? resolveAction3D(interaction.action3d, {
              verb: interaction.verb,
              actorId: interaction.actors[0]?.id,
              propId: interaction.propId,
              sceneDurationFrames: Math.round(durationSec * 30),
            })
          : null;
      /**
       * 声明了三维动作却没进三维舞台，必须留痕。
       *
       * 非骨架主体（磁铁、植物这类"物体演员"）的 action3d 只在 blender-3d 引擎里
       * 演得出来；默认引擎链走这里时 `actorSupportsRig` 为假，上面那条表达式直接
       * 返回 null，画面退回 2D 且没有任何报错——只有抽帧才看得出"磁铁没有吸附"。
       * blender-3d 走 `resolveBlenderLesson`，不经过这段装配，所以这条 warn 不会
       * 在正常出片路径上误报。
       */
      /**
       * 判据用**分镜的原始声明**（declaredAction3D），不是装配后的 interaction：
       * 声明可能在上面被退回下一级（attract / grow 默认引擎演不了），那时 interaction 里
       * 已经没有 action3d，按 interaction 判就会把这次降级吞掉。
       */
      const declared3d = declaredAction3D(scene);
      const declaredMotion = String(declared3d?.action3d?.motion || '')
        .trim()
        .toLowerCase();
      const declaredEnteredStage = !!action3d && String(action3d.motion) === declaredMotion;
      if (declared3d && !declaredEnteredStage) {
        const reason = !is3dStageEnabled()
          ? '3D 舞台未启用'
          : !(ACTION3D_MOTIONS as readonly string[]).includes(declaredMotion)
            ? `动作 "${declaredMotion || 'unknown'}" 不在三维动作表里`
            : !isStage3DMotion(declaredMotion)
              ? `动作 "${declaredMotion}" 只有 blender-3d 引擎的模板能演`
              : !actorSupportsRig
                ? `演员 "${motionActorId || declared3d.action3d.actorId}" 没有程序化骨架`
                : '动作与道具不匹配，或场景时长放不下该动作';
        this.logger.warn(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」声明了三维动作 ` +
            `"${declaredMotion || 'unknown'}"（演员 ${declared3d.action3d.actorId}）但未进入三维舞台：${reason}，` +
            `该幕退回 2D 演出`,
        );
      }
      const { action3d: _declaredAction3d, ...interactionBase } =
        interaction ?? ({} as SceneInteraction);
      /**
       * 二维全身角色的动作。只在这一幕没有三维动作时才生成——3D 舞台能演连续接触，
       * 2D 演不了，两者同时存在时必须让 3D 赢，否则滑梯会被降级成"沿斜线平移"。
       *
       * 这是"能力匹配"的最小形态：不是按"哪个字段非空"级联，而是按
       * "这一幕的动作需求能不能被这个渲染器满足"来选。
       */
      /**
       * 二维全身角色的动作。两类来源：
       *  1) 文案里明确要求单人去哪（爬、走、入场）→ interaction.puppet
       *  2) 单人陈述幕：指着道具介绍、对着镜头讲。这类幕以前落进 ActionStage 的
       *     "大头像 + 一个小图标"分支——孩子看到的是一张会点头的贴图，不是
       *     一个正在做动作的角色。它们的动作需求只是"站着 + 一个手势"，2D 全身
       *     骨架完全能演，所以按"能力匹配"下沉到 Puppet2D。
       *
       * 多人交互（handover / lift-together）仍留在 ActionStage：那需要两个身体
       * 之间的接触关系，单角色骨架演不了——这才是真正的渲染器能力边界。
       */
      /**
       * 单人原语映射到当前舞台主角。人数不再作为门槛：一幕可以声明多个演员，
       * 但动作仍有一个执行者（双人接触由 duoPartner 单独承载）。以人数为门槛
       * 会让"小兔和小熊一起爬"这类幕既不进 2D 骨架、也不满足 3D/矢量条件，
       * 最后落进对 climb 返回 null 的徽章分支——整幕只剩背景。
       * 未参演的声明演员由 guests（见下）站到动作旁边，不会消失。
       */
      const soloGesture =
        interaction && !action3d && actorSupportsRig
          ? (VERB_AS_MOTION[interaction.verb] ?? null)
          : null;
      /**
       * 一幕多动作：把可串演的地面动作按顺序分帧。
       *
       * 只在"确实有 2 个以上能演的动作"时才建序列，且 3D 幕不参与——
       * 序列播放器是 2D 骨架的播放表，3D 舞台有自己的连续轨迹（滑行/拍球），
       * 把两者混在一条时间线里会得到"滑到一半站起来再走"的空想动作。
       */
      const sequence =
        composed && !action3d && actorSupportsRig && composed.motions.length > 1
          ? resolvePuppetSequence(composed.motions, {
              actorId: interaction?.actors[0]?.id,
              sceneDurationFrames: Math.round(durationSec * 30),
            })
          : null;
      /**
       * 双人幕：递给 / 一起抬。
       *
       * 这两种动词以前的归属是徽章分支（圆形头像 + 一条写死的屏幕弧线），
       * 于是同一节课里同一个角色在双人幕是头像、在单人幕是全身。人物语言不统一
       * 不是美术问题，是**渲染器只支持一个人**导致的：单角色骨架演不了"两个身体
       * 之间的接触"，那就把骨架扩成能演两个人，而不是给这两个动词另开一种画法。
       *
       * 两人的手都是道具的挂点，所以两种动词落在同一套几何上；区别在姿态的
       * 时间线：递给用 hold（东西停在对方身前），合抬用 lift（俯身托住后举高）。
       * 都复用 hold 时"一起抬"在静态帧上与"站着扶东西"同构，旁白点名的抬举
       * 动作从未发生过（任务 90 blocker）。
       */
      const duoPartner =
        !action3d &&
        actorSupportsRig &&
        interaction &&
        interaction.actors.every((actor) =>
          Object.prototype.hasOwnProperty.call(ACTOR_RIGS, actor.id),
        ) &&
        (interaction.verb === 'handover' || interaction.verb === 'lift-together') &&
        interaction.actors.length >= 2
          ? interaction.actors[1]
          : null;
      /**
       * 合抬的"抬"必须发生在画面上：同一挂点、两种姿态。递给是"东西停在
       * 对方身前"（hold），一起抬是"东西被举高"（lift）。两个表演者用同一
       * 条姿态时间线，道具挂点（两人手的中点）才会同步上升。
       */
      const duoMotion: PuppetMotion | null = duoPartner
        ? interaction?.verb === 'lift-together'
          ? 'lift'
          : 'hold'
        : null;
      /**
       * 无骨架演员的主动作不能借用 puppetMotion：单动作时 sequence / 手势 / 双人
       * 三条骨架路径都为空，puppetMotion 也会是 null。直接从演出契约取一个动作，
       * 才能让"蜗牛慢慢爬"这种只有 walk 的单动作幕也进入矢量演员舞台。
       */
      const vectorMotion: PuppetMotion | null =
        composed?.motions?.[0] ??
        interaction?.puppet?.motion ??
        (interaction ? (VERB_AS_MOTION[interaction.verb] ?? null) : null);

      const puppetMotion: PuppetMotion | null =
        sequence?.[0]?.motion ?? interaction?.puppet?.motion ?? soloGesture ?? duoMotion;
      const puppet =
        !action3d && actorSupportsRig && puppetMotion
          ? resolvePuppet(puppetMotion, {
              // 与 motionActorId 同一判据：声明里的第一人可能画不出来，
              // 这里用 actors[0] 会让骨架挂在"老师"这种无骨架的 id 上。
              actorId: motionActorId,
              steps: interaction?.puppet?.steps,
              sceneDurationFrames: Math.round(durationSec * 30),
            })
          : null;
      /**
       * 未登记骨架的动物（蜗牛、企鹅等）不能掉进 DEFAULT_ACTOR_RIG：
       * 那会画成一只棕色小熊。把它们交给矢量演员舞台，保留真实 SVG 形象，
       * 用位移、呼吸、气泡和道具演出动作；已登记角色仍走原来的全身骨架。
       */
      const vectorSequence =
        !action3d && !puppet && !actorSupportsRig && composed && composed.motions.length > 1
          ? resolvePuppetSequence(composed.motions, {
              actorId: motionActorId,
              sceneDurationFrames: Math.round(durationSec * 30),
            })
          : null;
      const vectorSingle =
        !action3d && !puppet && !actorSupportsRig && !vectorSequence && vectorMotion
          ? resolvePuppet(vectorMotion, {
              actorId: motionActorId,
              steps: interaction?.puppet?.steps,
              sceneDurationFrames: Math.round(durationSec * 30),
            })
          : null;
      const vectorSteps = vectorSequence?.length
        ? vectorSequence
        : vectorSingle
          ? [vectorSingle]
          : [];
      const vectorSpeech =
        vectorSteps.length > 0 && !silentNarration
          ? ([...(performance?.actions ?? [])].reverse().find((action) => action.speech)?.speech ??
            interaction?.speech)
          : undefined;
      const vectorPropId =
        vectorSteps.length > 0
          ? ((performance?.actions ?? []).find(
              (action) => action.propId && (action.verb === 'point' || action.verb === 'hold'),
            )?.propId ?? interaction?.propId)
          : undefined;
      let vectorSpeechAt: number | undefined;
      if (vectorSteps.length > 1 && vectorSpeech) {
        const actions = performance?.actions ?? [];
        let index = -1;
        for (let i = actions.length - 1; i >= 0; i -= 1) {
          if (actions[i].speech) {
            index = i;
            break;
          }
        }
        const total = vectorSteps.reduce((sum, step) => sum + step.durationFrames, 0);
        if (index > 0 && index < vectorSteps.length && total > 0) {
          const before = vectorSteps
            .slice(0, index)
            .reduce((sum, step) => sum + step.durationFrames, 0);
          vectorSpeechAt = before / total;
        }
      }
      /**
       * 群像：只复制"当前舞台主角"，双人关系幕让位（接触关系优先）。
       * count 在归一化时已校验（2..4 + 群像动词 + 台词），这里只读不判。
       */
      const ensembleCountOf = (actorId: string | undefined): number => {
        if (!actorId || duoPartner) return 1;
        const actor = interaction?.actors.find((item) => item.id === actorId);
        return actorInstanceCount(actor);
      };
      const vectorEnsembleCount =
        vectorSteps.length > 0 && interaction?.actors[0] ? ensembleCountOf(motionActorId) : 1;
      const puppetEnsembleCount = puppet
        ? ensembleCountOf(puppet.actorId || interaction?.actors[0]?.id)
        : 1;
      const ensembleDeclared = vectorEnsembleCount > 1 || puppetEnsembleCount > 1;
      const vectorPerformance =
        vectorSteps.length > 0 && interaction?.actors[0]
          ? {
              actorId: motionActorId,
              steps: vectorSteps.map((step) => ({
                motion: step.motion,
                durationFrames: step.durationFrames,
              })),
              propId: vectorPropId,
              speech: vectorSpeech,
              ...(vectorSpeechAt !== undefined ? { speechAt: vectorSpeechAt } : {}),
              ...(vectorEnsembleCount > 1 ? { ensembleCount: vectorEnsembleCount } : {}),
            }
          : null;
      /**
       * 串演幕的台词与道具挂在哪一节上，需要单独挑：
       * speech 取**最后一个**有台词的 action（说到最后一句时气泡里该是这句），
       * 道具取指向/举着那一步的 propId——主动作往往是"走过去"，没有道具，
       * 若沿用主动作的 propId，画面上就是"指着一片空白"。
       */
      const sequenceSpeech = sequence
        ? [...(performance?.actions ?? [])].reverse().find((a) => a.speech)?.speech
        : undefined;
      /**
       * 台词不一定只出现在可串演的动作里：`sit` 已成为终态后，"坐下→说话"
       * 只剩坐姿，台词仍必须说出口。所以气泡文案独立于播放表，从整幕动作里取
       * 最后一句。
       */
      const performanceSpeech = performance
        ? [...performance.actions].reverse().find((a) => a.speech)?.speech
        : undefined;
      const renderSpeech = silentNarration ? undefined : sequenceSpeech ?? performanceSpeech;
      /**
       * 本幕被拿在手里的道具。判据是**动作**（hold/handover/lift-together），
       * 不是分镜把 place 写成了什么：scene-2 的积木声明为 floor，但动作是
       * "抱着积木"，只认 place:"hand" 会让积木永远留在地上。
       * 没有这类动作时保留历史行为（place:"hand" 的单人手持）。
       */
      const carryActionPropId = performance
        ? [...performance.actions]
            .reverse()
            .find(
              (action) =>
                (CARRY_VERBS as readonly string[]).includes(action.verb) && !!action.propId,
            )?.propId
        : undefined;
      const carriedProp = carryActionPropId
        ? props.find(
            (prop) =>
              prop.id.toLowerCase() === carryActionPropId.toLowerCase() ||
              // 分镜常把 propId 写成中文标签（"苹果"），声明列表里是内置 id（apple）
              (prop.label || '').toLowerCase() === carryActionPropId.toLowerCase(),
          )
        : props.find((prop) => prop.place === 'hand');
      const sequencePropId = sequence
        ? (performance?.actions ?? []).find(
            (a) => a.propId && (a.verb === 'point' || a.verb === 'hold'),
          )?.propId
        : undefined;
      /**
       * 台词该在第几段出现（0..1）。
       * 多动作幕里气泡若从第一帧就挂着，"走过去→指一下→说话"的顺序在第一秒
       * 就被剧透了；按说话那一段的起点延迟出场，动作顺序才读得出来。
       */
      let speechAt: number | undefined;
      if (sequence && sequenceSpeech) {
        const actions = performance?.actions ?? [];
        let index = -1;
        for (let i = actions.length - 1; i >= 0; i -= 1) {
          if (actions[i].speech) {
            index = i;
            break;
          }
        }
        const total = sequence.reduce((sum, seg) => sum + seg.durationFrames, 0);
        if (index > 0 && index < sequence.length && total > 0) {
          const before = sequence.slice(0, index).reduce((sum, seg) => sum + seg.durationFrames, 0);
          speechAt = before / total;
        }
      }
      const interactionForRender = interaction
        ? {
            ...interactionBase,
            actors: interaction.actors.map((actor) => {
              const labelVariant = inferAnimalVariant(actor.label, actor.id);
              const variant =
                labelVariant === 'generic'
                  ? inferAnimalVariant(sceneSource, actor.id)
                  : labelVariant;
              const assetSrc = animalVariantAssetPath(actor.id, variant);
              return assetSrc ? { ...actor, assetSrc } : actor;
            }),
            ...(vectorPerformance ? { vectorPerformance } : {}),
            ...(sequencePropId ? { propId: sequencePropId } : {}),
            ...(carriedProp
              ? {
                  carriedPropId: carriedProp.id,
                  ...(carriedProp.count ? { carriedCount: carriedProp.count } : {}),
                }
              : {}),
            /**
             * 必须显式覆盖 interactionBase.speech：沉默幕的主动作可能自带台词，
             * 只做"有台词才加"的展开会让旧气泡原样留下。
             */
            speech: renderSpeech,
            ...(renderSpeech && speechAt !== undefined ? { speechAt } : {}),
            ...(sceneMood ? { mood: sceneMood } : {}),
            ...(moodArc.moodFrom !== undefined ? { moodFrom: moodArc.moodFrom } : {}),
            ...(action3d
              ? { action3d: { ...action3d, rig: resolveActorRig(action3d.actorId) } }
              : {}),
            ...(puppet
              ? {
                  puppet: {
                    ...puppet,
                    ...(sequence ? { sequence } : {}),
                    rig: resolveActorRig(puppet.actorId),
                    ...(puppetEnsembleCount > 1 ? { ensemble: { count: puppetEnsembleCount } } : {}),
                    ...(duoPartner
                      ? {
                          partner: {
                            motion: (duoMotion ?? 'hold') as PuppetMotion,
                            actorId: duoPartner.id,
                            label: duoPartner.label,
                            rig: resolveActorRig(duoPartner.id),
                          },
                          /**
                           * 道具在哪只手里：递给=从主角色移到副角色；一起抬=停在两手之间。
                           * 只有真的给了道具才算——没有道具时"空手递出去"比徽章更糟。
                           */
                          ...(interaction.propId
                            ? {
                                carryBy: interaction.verb === 'handover' ? 'handover' : 'shared',
                              }
                            : {}),
                        }
                      : {}),
                  },
                }
              : {}),
          }
        : undefined;

      /**
       * 这一幕是不是在"用"场地里的滑梯（爬上去 / 滑下来 / 指着它）。
       *
       * 与 propId 的区别很重要：propId 让渲染层在角色旁边摆一个滑梯**图标**，
       * 而滑梯现在本来就在公园里。同一个画面里出现"真的滑梯 + 一个玩具图标"
       * 是最糟的叠加——所以用滑梯的幕只给 setpiece，不再给滑梯道具。
       */
      const usesSetpiece =
        !!interaction &&
        (interaction.verb === 'slide' ||
          interaction.propId === 'slide' ||
          interaction.action3d?.motion === 'slide' ||
          interaction.puppet?.motion === 'climb' ||
          (sequence ?? []).some((segment) => segment.motion === 'climb'));

      /**
       * 仲裁必须先算"渲染层到底会不会画角色舞台"。
       *
       * 生成模板里的 SceneLayer 在出现画板/关系图时会优先画它们：只有承载剧情的
       * 动作（走、爬、滑、双人接触…）才能把画板顶掉，point/speak/hold 这类主持式
       * 演出不行；画板自带环境锚点（树、河、太阳）时连走也不换。
       * 仲裁若只看"有没有 interaction"，就会出现任务 61 场景 4 的错误：以为让位
       * 给小猫的舞台，实际画的是"绘本→一起看→新字"关系图，旁白点名的主角消失。
       */
      const rawFigure = !!figure;
      const rawGraph = !!sceneGraph;
      const figureHasEnvironment = (figure?.shapes ?? []).some(
        (shape) =>
          shape.kind === 'subjectIcon' &&
          /树叶|叶片|叶子|树冠|树枝|大树|花朵|草地|河流|水面|云朵|太阳|leaf|tree|flower|grass|river|water|cloud|sun/i.test(
            String(shape.subject || ''),
          ),
      );
      const performanceMotions: string[] = interaction
        ? sequence?.map((step) => step.motion) ||
          vectorPerformance?.steps.map((step) => step.motion) ||
          [interaction.verb]
        : [];
      const actionCarriesScene =
        !figureHasEnvironment &&
        performanceMotions.some(
          (motion) => ['speak', 'point', 'hold', 'wave', 'cheer', 'idle', 'sit'].indexOf(motion) < 0,
        );
      const actorStageRendered =
        !!interaction &&
        interaction.actors.length > 0 &&
        (!(rawFigure || rawGraph) || actionCarriesScene || ensembleDeclared);
      /**
       * 推导舞台实际演出的角色。story-scene 只有舞台覆盖全部主角时才让位：
       * 舞台只演了小熊就放弃 story-scene，旁白点名的小兔会从画面里消失。
       * 舞台根本不会出现时（被画板/关系图顶掉），也不让位。
       */
      const derivedStageActorIds = [
        interactionForRender?.puppet?.actorId,
        duoPartner?.id,
        interactionForRender?.vectorPerformance?.actorId,
        action3d?.actorId,
      ].filter((id): id is string => !!id);
      /**
       * 剧场"演得出来"的前提：每个主角都得有可辨识的形象——登记骨架、动物字形
       * 或名词词典。查不到的（乐乐/小雨这类人名）只能画成首字徽章/灰圆点，
       * 这种舞台不能算"覆盖了主角"，story-scene 得留着（至少还有物品与场景）。
       */
      const canDepictActor = (actor: { id?: string; label?: string }): boolean => {
        const id = String(actor.id || '');
        if (id && Object.prototype.hasOwnProperty.call(ACTOR_RIGS, id)) return true;
        // 与 story-scene 仲裁共用同一套"有没有可辨识形象"判定：人名里含「雨/鱼」
        // 这类单字时，emoji 词表会误判成能画，舞台实际只有首字徽章。
        return drawableCharacter(actor);
      };
      const derivedStageCast = actorStageRendered
        ? (interaction?.actors ?? []).filter(
            (actor) =>
              derivedStageActorIds.some((id) => id.toLowerCase() === actor.id.toLowerCase()) &&
              canDepictActor(actor),
          )
        : [];
      /**
       * 这一幕是不是有真的"动作演出"（滑梯、拍球、双人递物…），而不只是站着说话/指一下。
       * action.* 教学卡在这种情况下必须让位，否则孩子看到的是卡片而不是旁白里演的动作。
       *
       * 只算"舞台在演这件事"的动作：3D 滑行/拍球、双人递物、攀爬。
       * 走路、鼓掌、欢呼是环境动作——数学课的盘点卡、回顾清单不该因为旁边
       * 有只小熊在走就被顶掉（数量图标正是 B 类修复的核心）。
       */
      const stageMotions: PuppetMotion[] = [
        ...(puppet ? [puppet.motion] : []),
        ...(sequence ?? []).map((segment) => segment.motion),
        ...vectorSteps.map((step) => step.motion),
      ];
      /**
       * 角色手里拿着本幕声明的道具（拿着 / 递给 / 一起抬）：卡片只能把主体并排摆成图标，
       * 画不出"在谁手里"——任务 901 第 1 幕声明了"小熊拿着彩色积木"，保留 action.show
       * 后两帧都只有一个熊头，积木从未出现。走路、指认仍不算，盘点卡不会因此被顶掉。
       */
      const declaredPropKeys = new Set(
        props.flatMap((prop) => [prop.id, prop.label].filter(Boolean).map((key) => String(key).toLowerCase())),
      );
      const carriesDeclaredProp = (performance?.actions ?? (interaction ? [interaction] : [])).some(
        (action) =>
          (CARRY_VERBS as readonly string[]).includes(action.verb) &&
          !!action.propId &&
          declaredPropKeys.has(action.propId.toLowerCase()),
      );
      const hasActionPerformance =
        actorStageRendered &&
        (!!action3d || !!duoPartner || stageMotions.indexOf('climb') >= 0 || carriesDeclaredProp);

      /**
       * 原生模板仲裁（见 video/native-template-arbiter.ts）：模板画不出这一幕的主角时
       * 先补参数（story-scene 的角色/物品、action.* 的主角条），补不了就让位给上面
       * 推导出的演出。主角只看本幕自己的旁白与演出，不看课程主题——否则课程标题里
       * 的动物会被塞进每一幕。
       */
      const sceneCast = collectSceneCast([
        ...((performance?.actions ?? []).map((item) => item.actors) as Array<
          Array<{ id?: string; label?: string }>
        >),
        interactionForRender?.actors,
        // 画面描述里点名的角色同样是本幕主角：总结/回顾幕常常没有演出，
        // 只有"小熊和小兔在旁边挥手微笑"这句描述（任务 83 scene-5 因此
        // 退化成纯文字清单）。角色识别本来就把 visualDescription 算在内，
        // 主角收集没有理由不认它。
        findAnimalMentions(`${visualDescription} ${narration} ${onScreenText}`),
      ]);
      const templateReason =
        this.toText(
          scene?.animationTemplate?.templateReason ||
            scene?.templateReason ||
            payloadScene?.animationTemplate?.templateReason ||
            payloadScene?.templateReason ||
            payloadScene?.visual?.templateReason,
        ) || undefined;
      const declaredSemantics = contract ? declaredSemanticsOf(contract) : undefined;
      const arbitration: ArbitrationResult = !authoredTemplate
        ? { template, decision: 'keep' }
        : arbitrateNativeTemplate({
        resolvesCharacterAssets: Boolean(this.visualAssetService),
        template,
        templateParams: rawTemplateParams,
        cast: sceneCast,
        propLabels: props.map((prop) => prop.label).filter(Boolean),
        // 地点/抽象节点（幼儿园、分享）不是可以摆在画面里的物品
        graphLabels: sceneGraph
          ? sceneGraph.nodes
              .filter((node) => node.role !== 'place' && node.role !== 'abstract')
              .map((node) => node.label)
          : [],
        title,
        derivedStageCast,
        hasActionPerformance,
        ...(playablePrimary?.verb ? { coreActionVerb: playablePrimary.verb } : {}),
        sceneNarration: narration,
        ...(templateReason ? { templateReason } : {}),
        ...(declaredSemantics ? { declaredSemantics } : {}),
      });
      if (arbitration.decision !== 'keep') {
        this.logger.log(
          `[buildDynamicSceneProps] 场景${index + 1}「${title}」模板 ${template} ` +
            (arbitration.decision === 'yield'
              ? `让位给推导演出（${arbitration.reason}）`
              : `已按本幕主角补参数（cast=${sceneCast.map((member) => member.label).join('/') || '-'}）`),
        );
      }
      const sceneTemplate = arbitration.template;
      const sceneTemplateParams =
        arbitration.decision === 'yield' ? undefined : arbitration.templateParams;
      // v2：契约核对结果进证据。这里不改变渲染决定，只让 QA 能分清
      // "没写契约 / 写了被丢 / 让位了 / 数值和旁白对不上"。
      const contractAudit =
        contractMode === 'v2' && contract
          ? auditSceneContract(contractSource, narration, template, rawTemplateParams)
          : null;
      const contractEvidence =
        contractMode === 'v2' && contract
          ? {
              mode: contractMode,
              problems: contractAudit?.problems || contract.problems,
              hints: contractAudit?.hints || [],
              arbitration: {
                template,
                decision: arbitration.decision,
                ...(arbitration.reason ? { reason: arbitration.reason } : {}),
                origin: templateOrigin,
              },
              degradations: [] as string[],
            }
          : undefined;

      /**
       * 舞台实际渲染了谁。这是"已上台"的唯一判据：
       *  - 3D 只演 action3d.actorId；
       *  - 2D 演 puppet.actorId，双人幕再加 partner；
       *  - 矢量舞台演 vectorPerformance.actorId。
       * 不能再拿 interaction.actors 全员当已上台——scene-6 的小熊因此既不在
       * 3D 舞台里、也不在旁观者里，整幕缺失核心角色。
       */
      const stagePerformerIds = [
        action3d?.actorId,
        puppet?.actorId,
        duoPartner?.id,
        vectorPerformance?.actorId,
      ]
        .filter((id): id is string => !!id)
        .map((id) => id.toLowerCase());
      const isStagePerformer = (actor: { id?: string; label?: string }): boolean =>
        !!actor.id && stagePerformerIds.includes(actor.id.toLowerCase());
      /**
       * 声明在 performance.actors 里、但没被任何舞台渲染的演员：
       * 交给 2D/3D 舞台以全身形象站到动作旁边（排队、观看、欢呼），
       * 而不是消失或降级成一个角落徽章。只收有骨架的——无骨架形象走旁观者。
       *
       * 与 bystanders 的分工：guests 是**声明的演员表**里的角色；bystanders 是
       * 旁白提到但没进演员表的角色（没有动作职责，用角落名条提示）。
       */
      const guests =
        action3d || puppet
          ? (interaction?.actors ?? [])
              .filter(
                (actor) =>
                  !isStagePerformer(actor) &&
                  !!actor.id &&
                  Object.prototype.hasOwnProperty.call(ACTOR_RIGS, actor.id),
              )
              .slice(0, 2)
              .map((actor) => {
                const actorId = actor.id as string;
                return {
                  actorId,
                  label: actor.label,
                  rig: resolveActorRig(actorId),
                };
              })
          : [];
      const guestIds = new Set(guests.map((guest) => guest.actorId.toLowerCase()));
      const performers = interaction?.actors ?? [];
      const isDeclaredActor = (member: { id?: string; label?: string }): boolean =>
        performers.some(
          (actor) =>
            (!!actor.id &&
              !!member.id &&
              actor.id.toLowerCase() === member.id.toLowerCase()) ||
            (!!actor.label && actor.label === member.label),
        );
      const bystanders =
        action3d || puppet || vectorPerformance
          ? sceneCast
              .filter((member) => {
                if (member.id && guestIds.has(member.id.toLowerCase())) return false;
                if (isStagePerformer(member)) return false;
                const declared = isDeclaredActor(member);
                // 有骨架的声明演员由舞台/guest 承载；无骨架的（老师、小朋友）
                // 舞台画不出来，降级成名条也比整幕消失好。旁白顺带提到的
                // 不可画名词仍要求可画，避免一地占位名条。
                if (declared) {
                  const rigged = performers.some(
                    (actor) =>
                      !!actor.id &&
                      Object.prototype.hasOwnProperty.call(ACTOR_RIGS, actor.id) &&
                      ((!!member.id &&
                        actor.id.toLowerCase() === member.id.toLowerCase()) ||
                        (!!actor.label && actor.label === member.label)),
                  );
                  return !rigged;
                }
                return drawableCharacter(member);
              })
              .slice(0, 2)
          : [];
      /**
       * 可画的命名主体不许降级成右下角小药丸：海星/贝壳这类没骨架的主体
       * 以主体尺寸站到表演者两侧（stage-subjects.ts 的通用规则）；
       * 只有画不出来的人名才保留角落名条。
       */
      const stageSplit = splitStageSubjects({
        cast: bystanders,
        drawnIds: stagePerformerIds,
        guestIds: [...guestIds],
        depictable: (member) =>
          drawableCharacter(member) || drawableItem(member.label),
      });
      const stageSubjects = stageSplit.subjects;
      const remainingBystanders = stageSplit.bystanders;

      return {
        id: `scene-${index + 1}`,
        title,
        narration,
        ...(voiceRole ? { voiceRole } : {}),
        onScreenText,
        visualDescription,
        assetKey,
        ...environment,
        assetTags: tags,
        ...(snailShellStudy ? { snailShellStudy } : {}),
        props,
        interaction:
          interactionForRender &&
          (remainingBystanders.length || guests.length || stageSubjects.length)
            ? {
                ...interactionForRender,
                ...(guests.length ? { guests } : {}),
                ...(stageSubjects.length ? { stageSubjects } : {}),
                ...(remainingBystanders.length
                  ? { bystanders: remainingBystanders }
                  : {}),
              }
            : interactionForRender,
        action,
        habitat,
        /**
         * 场地：**这一幕的**。渲染层用它选配方与取景。
         *
         * 同一只熊在任何一幕里都是同一个大小——靠的不是"整课同一份 world"，
         * 而是 `scaleSlide`：本课有滑梯时每幕都带着它，基准缩放因此只有一档。
         * 旧任务没有这个字段，渲染层会退回"按这一幕自己拟合"的老路径。
         *
         * `venueFrom`（场地是怎么定下来的）放在 scene 顶层而不是 world 里：
         * world 是渲染输入，必须"同场地的幕完全一致"；诊断字段混进去会让
         * 第 1 幕（lesson）与第 2 幕（inherit）的 world 不再相等。
         */
        ...(sceneWorld
          ? {
              world: {
                venue: sceneWorld.venue,
                ...(sceneWorld.slide ? { slide: sceneWorld.slide } : {}),
                ...(sceneWorld.scaleSlide ? { scaleSlide: sceneWorld.scaleSlide } : {}),
              },
              venueFrom: sceneWorld.venueFrom,
            }
          : { world: lessonHint }),
        ...(usesSetpiece ? { setpiece: 'slide' } : {}),
        // 画板是画面主体时背景退到幕后；但真实角色互动优先，不能因附带一张
        // 解释性画板就把正在表演的蜗牛/小兔放进无场地的中性背景。
        backgroundStyle:
          figure && !interaction
            ? 'neutral'
            : ['environment', 'neutral', 'plain'].includes(scene?.backgroundStyle)
              ? scene.backgroundStyle
              : this.resolveBackgroundStyle({
                  source,
                  hasGraph: !!sceneGraph,
                  hasAnimal: !!animalConfig,
                }),
        template: sceneTemplate,
        ...(sceneTemplateParams && Object.keys(sceneTemplateParams).length
          ? { templateParams: sceneTemplateParams }
          : {}),
        ...(contractMode === 'v2' && contract?.setting ? { setting: contract.setting } : {}),
        ...(contract?.styleId ? { styleId: contract.styleId } : {}),
        ...(contractEvidence ? { contract: contractEvidence } : {}),
        // 生成期 + 装配期的诊断：分镜定稿时仍缺的主体、被丢的模板、渲染串不起来的动作。
        // 只给证据用（collectContractEvidence），渲染层不读。
        ...(() => {
          const notes = scene?.generationNotes || {};
          const subjectGaps = Array.isArray(notes.subjectGaps) ? notes.subjectGaps : [];
          const templateDropped = Array.isArray(notes.templateDropped) ? notes.templateDropped : [];
          const figureDropped = Array.isArray(notes.figureDropped) ? notes.figureDropped : [];
          const droppedActions = composed?.dropped ?? [];
          return subjectGaps.length || templateDropped.length || figureDropped.length || droppedActions.length
            ? {
                generationNotes: {
                  ...(subjectGaps.length ? { subjectGaps } : {}),
                  ...(templateDropped.length ? { templateDropped } : {}),
                  ...(figureDropped.length ? { figureDropped } : {}),
                  ...(droppedActions.length ? { droppedActions } : {}),
                },
              }
            : {};
        })(),
        caption: onScreenText,
        whiteboard:
          scene?.whiteboard || scene?.visual?.whiteboard || payloadScene?.whiteboard || undefined,
        // 渲染模板据此选领域专用画板（art→混色动画），并拿到归一化后的混色对
        domain: this.toText(payload?.domain, '') || undefined,
        mixPairs,
        generatedVisual: animalConfig
          ? `${animalConfig.id}-${action}-${habitat}-${animalConfig.visualTerms.slice(0, 3).join('-')}`
          : `dynamic-${habitat}-${tags.slice(0, 4).join('-')}`,
        durationSec,
        durationFrames: durationSec * 30,
        accentColor,
        figure,
        sceneGraph: sceneGraph || undefined,
        choreography,
      };
    });

    /**
     * 道具的几何：整课一起解析，再贴回每一幕。
     *
     * 必须整课一起做（而不是逐幕）：同一个名字一节课里只该画一次、只该有
     * 一份 markup，否则第 1 幕的"水桶"和第 3 幕的"水桶"会长得不一样。
     *
     * 老分镜没有声明，`pending` 为空，这里零调用零时延——所以这段放在
     * 装配期不会拖慢任何现有课程。
     */
    const assetOptions = { allowExternalAssets: options.assetPolicy !== 'local', budget: new LessonAssetBudget() };
    // local 策略不再整段跳过：只读已有缓存（内置几何 + 磁盘缓存），
    // 缺几何的道具在附件里标 contract-unfulfilled（方案 §6.2）。
    const propArt = await resolveLessonPropArt(
      builtScenes,
      this.visualAssetService
        ? {
            loadSvg: (name: string, styleId?: string) =>
              this.visualAssetService!.loadPropSvg(name, signal, {
                ...assetOptions,
                ...(styleId ? { styleId } : {}),
              }),
            loadBuiltin: (id: string) => this.visualAssetService!.loadBuiltinPropSvg(id),
          }
        : undefined,
      signal,
    );
    attachPropArt(builtScenes, propArt);
    attachPropUsage(builtScenes);
    signal?.throwIfAborted();

    if (!this.visualAssetService) {
      this.logger.warn('[buildDynamicSceneProps] visualAssetService 不可用，场景将没有素材解析');
      return builtScenes;
    }

    return Promise.all(
      builtScenes.map(async (scene) => {
        signal?.throwIfAborted();
        // 风格是幕级契约：同一节课不同幕可以声明不同风格，生成缓存各自独立
        const sceneAssetOptions = {
          ...assetOptions,
          ...((scene as any).styleId ? { styleId: (scene as any).styleId } : {}),
        };
        const [plan, graphIcons] = await Promise.all([
          this.visualAssetService!.resolveSceneVisualAssets(scene, topic, signal, sceneAssetOptions),
          scene.sceneGraph
            ? this.visualAssetService!.resolveGraphIcons(
                scene.sceneGraph,
                topic,
                `${scene.visualDescription} ${scene.title} ${scene.narration} ${scene.onScreenText}`,
                signal,
                sceneAssetOptions,
              )
            : Promise.resolve({} as Record<string, string>),
        ]);
        // 画板里的 subjectIcon 与关系图节点走同一条素材查找链（矢量库→生成层）
        if (scene.figure) {
          await this.visualAssetService!.resolveFigureIcons(
            scene.figure,
            topic,
            `${scene.visualDescription} ${scene.title} ${scene.narration} ${scene.onScreenText}`,
            signal,
            sceneAssetOptions,
          );
        }
        signal?.throwIfAborted();
        const characterAssets: Record<string, string> = {};
        // 原生模板与交互舞台按各自声明的身份取图；绝不把本幕唯一主角图贴给其他角色。
        const cast: Array<{ id: string; label: string; assetSrc?: string }> = [...(scene.interaction?.actors || [])];
        // 舞台主体（没骨架的命名主体）与演员走同一条素材链：
        // 库命中 → AssetGen 生成 → 带原名显式占位，绝不只剩 emoji 小图标。
        for (const subject of (scene.interaction as any)?.stageSubjects || []) {
          if (!cast.some((actor) => actor.label === subject.label)) {
            cast.push(subject as { id: string; label: string; assetSrc?: string });
          }
        }
        if (scene.template === 'language.story-scene') {
          for (const label of scene.templateParams?.characters || []) {
            if (typeof label === 'string' && !cast.some((actor) => actor.label === label)) {
              cast.push({ id: '', label });
            }
          }
        }
        await Promise.all(cast.map(async (actor) => {
          const asset = await this.visualAssetService!.resolveActorAsset(actor, topic, signal, sceneAssetOptions);
          actor.assetSrc = asset.staticPath;
          if (actor.id) characterAssets[actor.id] = asset.staticPath;
          if (actor.label) characterAssets[actor.label] = asset.staticPath;
        }));
        return {
          ...scene,
          characterAssets,
          visualAssets: this.toSceneVisualAssets(plan),
          graphIcons,
        };
      }),
    );
  }

  /**
   * 把分镜 beats 编译成渲染层直接可解释的时间轴：每拍带上帧窗。
   * 时长分配与字幕同源（句字数比例），TTS 有词级时间戳后只需换这一处。
   */
  private buildSceneChoreography(
    rawBeats: unknown,
    narration: string,
    durationSec: number,
    ageGroup: '3-4' | '5-6',
    graph: ReturnType<typeof normalizeSceneGraph>,
    figure?: { labels?: Array<{ text: string }> },
  ) {
    const beats = sanitizeBeats(
      rawBeats,
      {
        narration,
        graph,
        figureLabels: (figure?.labels || []).map((l) => l.text).filter(Boolean),
      },
      ageGroup,
    );
    const profile = ageMotionProfile(ageGroup);
    const windows = enforceAgeProfile(beatWindows(beats, narration, durationSec), profile);
    return {
      profile,
      beats: windows.map((w) => {
        const startFrame = Math.round(w.startSec * 30);
        return {
          sentenceIndex: w.beat.sentenceIndex,
          ...(w.beat.span ? { span: w.beat.span } : {}),
          ...(w.beat.focus ? { focus: w.beat.focus } : {}),
          ...(w.beat.reveal?.length ? { reveal: w.beat.reveal } : {}),
          motion: w.beat.motion,
          ...(w.beat.params ? { params: w.beat.params } : {}),
          startFrame,
          endFrame: Math.max(startFrame + 1, Math.round(w.endSec * 30)),
        };
      }),
    };
  }

  /**
   * 画板被拒信号：LLM 给了 figure，但没过语法校验或几何校验。
   *
   * 和 recordGraphSignal 分开看：那条说明"关系语法不够用"，这条说明"画板要么
   * prompt 没讲清、要么几何阈值定得太死"。reason 决定下一步该改哪儿——
   * empty/coverage/no-main-shape 多半是 prompt 问题，off-center/label-cover 是
   * 模型的空间感问题，tiny-arc 是理解错了弧的尺度。
   */
  private recordFigureSignal(topic: string, scene: any, reason: string): void {
    const raw = scene?.figure;
    const line =
      JSON.stringify({
        at: new Date().toISOString(),
        topic,
        scene: this.toText(scene?.title, '').slice(0, 32),
        reason,
        shapeCount: Array.isArray(raw?.shapes) ? raw.shapes.length : 0,
        kinds: Array.isArray(raw?.shapes)
          ? Array.from(
              new Set(raw.shapes.map((s: any) => this.toText(s?.kind, '?')).filter(Boolean)),
            ).slice(0, 8)
          : [],
      }) + '\n';
    const file = path.resolve(__dirname, '../../../storage', 'storyboard-signals.jsonl');
    void fs
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fs.appendFile(file, line, 'utf-8'))
      .catch((error: any) => {
        this.logger.warn(`[figure-signal] 写入失败: ${error?.message || error}`);
      });
  }

  /**
   * 关系图退化信号：LLM 没给 sceneGraph，或给的图不合规被 normalizeSceneGraph 拒掉，
   * 这个场景就退回"单主体 + 讲解高亮"的老路径。
   *
   * 为什么要单独记：这是回答"六种关系够不够用"的唯一依据。miss 日志只说明素材缺，
   * 这里说明的是**语法缺**——如果 invalid 都集中在某一种 relation，说明该关系的节点
   * 约束设计得不合理；如果 missing 很多，说明 prompt 没被遵守。两条信号要分开看。
   */
  private recordGraphSignal(topic: string, scene: any, reason: 'missing' | 'invalid'): void {
    const raw = scene?.sceneGraph;
    const line =
      JSON.stringify({
        at: new Date().toISOString(),
        topic,
        scene: this.toText(scene?.title, '').slice(0, 32),
        reason,
        relation: typeof raw?.relation === 'string' ? raw.relation : null,
        nodeCount: Array.isArray(raw?.nodes) ? raw.nodes.length : 0,
      }) + '\n';
    const file = path.resolve(__dirname, '../../../storage', 'storyboard-signals.jsonl');
    void fs
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fs.appendFile(file, line, 'utf-8'))
      .catch((error: any) => {
        // 运营信号，写不进去不能拖垮出片
        this.logger.debug(`[recordGraphSignal] failed to append: ${error?.message || 'unknown'}`);
      });
  }

  private toSceneVisualAssets(plan: SceneVisualAssetPlan): Record<string, any> {
    return {
      characterAssetSrc: plan.mainCharacter?.staticPath,
      backgroundAssetSrc: plan.background?.staticPath,
      overlayAssetSrc: plan.overlays.map((asset) => asset.staticPath),
      assetProvider: plan.sourceProvider,
      license: plan.licenseInfo?.license,
      licenseUrl: plan.licenseInfo?.licenseUrl,
      creator: plan.licenseInfo?.creator,
      sourceUrl: plan.licenseInfo?.sourceUrl,
      landingUrl: plan.licenseInfo?.landingUrl,
      qualityScore: plan.qualityScore,
      hasCharacterAsset: Boolean(plan.mainCharacter?.staticPath),
      characterProvider: plan.mainCharacter?.provider,
      characterLicense: plan.mainCharacter?.license,
      backgroundProvider: plan.background?.provider,
      character: plan.mainCharacter,
      background: plan.background,
      overlays: plan.overlays,
    };
  }

  private collectManifestAssets(scenes: Array<Record<string, any>>): VisualAsset[] {
    const byPath = new Map<string, VisualAsset>();
    for (const scene of scenes) {
      const visualAssets = scene.visualAssets || {};
      const assets = [
        visualAssets.character,
        visualAssets.background,
        ...(Array.isArray(visualAssets.overlays) ? visualAssets.overlays : []),
      ].filter(Boolean) as VisualAsset[];
      for (const asset of assets) {
        if (asset.staticPath) byPath.set(asset.staticPath, asset);
      }
    }
    return Array.from(byPath.values());
  }

  private buildGeneratedRootTsx(compositionId: string, fallbackDurationFrames: number): string {
    return [
      'import React from "react";',
      'import { Composition } from "remotion";',
      'import { GeneratedLesson } from "./GeneratedLesson";',
      '',
      'export const RemotionRoot: React.FC = () => {',
      '  const defaultProps = { title: "", topic: "", scenes: [], durationFrames: ' +
        fallbackDurationFrames +
        ' };',
      '  return (',
      '    <Composition',
      `      id=${JSON.stringify(compositionId)}`,
      '      component={GeneratedLesson}',
      '      fps={30}',
      '      width={1920}',
      '      height={1080}',
      '      defaultProps={defaultProps}',
      '      calculateMetadata={({ props: currentProps }) => ({',
      '        durationInFrames: Number((currentProps as any).durationFrames) || defaultProps.durationFrames,',
      '        props: currentProps,',
      '      })}',
      '    />',
      '  );',
      '};',
      '',
    ].join('\n');
  }

  private buildGeneratedLessonTsx(): string {
    return String.raw`import React from "react";
import {
  AbsoluteFill,
  Img,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Audio } from "@remotion/media";
import { ThreeActionStage } from "./three/ThreeActionStage";
import type { ThreeStageScene } from "./three/ThreeActionStage";
import { Puppet2D } from "./character/Puppet2D";
import { speechBubbleVisibleAt, speechBubbleWindow } from "./character/speech-window";
import type { SpeechWindow } from "./character/speech-window";
import { beatFocusAt, focusEnvelope } from "./character/beat-focus";
import type { BeatCue } from "./character/beat-focus";
import { cameraCuePushAt, deriveCameraCues } from "./stage/camera";
import { SnailShellStudyStage } from "./character/SnailShellStudyStage";
import { WorldLayer } from "./character/WorldLayer";
import { cameraForWorld, normalizeWorld } from "./character/world";
import type { MotionOp } from "./character/pose";
import { framingFor, portraitFraming, propBounds, propSlotForSize, SUBJECT_TOP, unionAll } from "./character/stage-layout";
import { PropGlyph } from "./character/prop-glyph";
import { lookupEmoji } from "./stage/emoji-lexicon";
import { countLayout } from "./stage/count-layout";
import { capabilityOf, hasSemantics, missingCapabilities, semanticsOfContractView } from "./stage/contract-capabilities";
import {
  builtinPropGlyph,
  propHeightRatio,
  propSizeFor,
  type ScenePropGlyph,
} from "./character/prop-art";
import { AnimatedSceneRouter, isKnownAnimationTemplate } from "./scenes/animated/AnimatedSceneRouter";
import type { AnimationTemplateId, TeachingSlide } from "./data/topic-video";

const ANIMAL_EMOJI_MAP: Record<string, string> = ${JSON.stringify(ANIMAL_EMOJI_MAP)};
const VECTOR_ANIMAL_IDS: string[] = ${JSON.stringify(VECTOR_ANIMAL_IDS)};
const PROP_LABELS: Record<string, string> = ${JSON.stringify(PROP_LABELS)};

/**
 * 编排时间轴（后端 choreography.ts 编译产物）。
 * 每拍 = 旁白的一句（或合并的几句），带帧窗、焦点、揭示元素和动效预设。
 * 场景没有这份数据时，所有解释器返回 null，渲染走原路径——旧分镜像素级不变。
 */
type BeatView = {
  sentenceIndex: number;
  span?: number;
  focus?: string;
  reveal?: string[];
  motion: string;
  params?: Record<string, any>;
  startFrame: number;
  endFrame: number;
};

type ChoreographyView = {
  profile: { minBeatSec: number; amplitude: number; allowOverlapReveal: boolean; minCharsPerBeat: number };
  beats: BeatView[];
};

/**
 * 角色交互（后端 scene-interaction.ts 的渲染端镜像）。
 * verb 决定布局与动作：handover=递给、lift-together=一起抬、speak=说话气泡、
 * point=指向、hold=手持。演员与道具是开放数据，坐标由下面的布局函数确定。
 */
type InteractionActorView = { id: string; label: string; role: string; assetSrc?: string; count?: number };
/**
 * 三维动作视图（后端 action3d-registry.ts 的解析产物）。
 * 这里的每个数字都已经在后端定死：渲染层不做任何"再猜一次"的计算，
 * 保证同一份分镜在任何渲染批次里都得到同一画面。
 */
type Action3DView = {
  renderer: "3d-procedural" | "3d-glb";
  // 同理，从渲染层类型取，避免再出现"这里加了动作、那份联合没跟上"
  motion: ThreeStageScene["motion"];
  actorId: string;
  propId?: string;
  start: [number, number, number];
  end: [number, number, number];
  bounce?: { periodFrames: number; height: number };
  ballRestY?: number;
  durationFrames: number;
  contactFrame?: number;
  rig: {
    fur: string;
    belly: string;
    ears: "round" | "long" | "pointy" | "flap" | "none";
    tail: "stub" | "long" | "bushy";
    scale: number;
    face?: "plain" | "mask" | "eyepatch" | "stripes" | "mane" | "antlers" | "horns";
    earColor?: string;
  };
};
/**
 * 二维全身角色的动作视图（后端 action3d-registry.ts 的 resolvePuppet 产物）。
 * 与 Action3DView 一样，坐标与帧数已在后端定死，渲染层只按帧取姿态。
 */
type PuppetView = {
  /**
   * 不要在这里手抄一份原语清单。
   *
   * 这里原本写着 "idle" | "speak" | "walk" | "enter" | "climb" | "cheer" | "sit"，
   * 后来 pose.ts 加了 point，这份手抄的联合忘了跟，于是生成出来的
   * GeneratedLesson.tsx 里 motion === "point" 直接是 TS2367（两个类型无交集），
   * 静态检查失败 → 整个 dynamic-remotion 引擎放弃 → 回退到 agent 引擎重建 →
   * 卡在 LLM 上 300 秒超时。一个漏抄的联合类型，最后表现为"出片卡死"。
   * 直接引用姿态中枢的类型，让编译器去保证一致。
   *
   * 注意：这段代码在模板字符串里，注释中不能出现反引号。
   */
  motion: MotionOp;
  actorId: string;
  start?: [number, number, number];
  end?: [number, number, number];
  steps?: number;
  durationFrames: number;
  rig: Action3DView["rig"];
  /**
   * 一幕多动作的播放表（按顺序）。仅当地面动作能串演时才存在，
   * 长度大于 1 时 Puppet2D 按它分段取姿态；缺省时仍按 motion 单动作播放。
   */
  sequence?: Array<{
    motion: MotionOp;
    durationFrames: number;
    start?: [number, number, number];
    end?: [number, number, number];
    steps?: number;
  }>;
  /**
   * 双人幕的第二个角色，以及道具在两人之间怎么移动。
   *
   * 这两个字段由装配层展开进 interaction.puppet（见 scene-interaction.ts），
   * 2026-11-25 实测 sensenova 会把它们原样写进 GeneratedLesson.tsx：
   * 模板类型漏抄 → 7 处 TS2339 → dynamic-remotion 整条引擎放弃 →
   * 回退 TopicVideo → 成片里一个道具都没有。和上面漏抄 point 是同一类事故。
   */
  partner?: {
    motion: MotionOp;
    actorId: string;
    label?: string;
    rig?: Action3DView["rig"];
  };
  carryBy?: "self" | "coStar" | "shared" | "handover";
  /**
   * 群像：同一形象的 count 个身体一起演。槽位由渲染器按场地算，
   * 与 partner/coStar 互斥（接触关系优先，装配层保证不会同时出现）。
   */
  ensemble?: { count: number };
};
type SceneInteractionView = {
  verb: string;
  actors: InteractionActorView[];
  propId?: string;
  speech?: string;
  /** 台词气泡的出场时刻（0..1 场景进度）；缺省从第一帧就显示 */
  speechAt?: number;
  caption?: string;
  /** 有它就按三维动作演出（三个条件同时满足：动作受支持、资源已登记、开关开启） */
  action3d?: Action3DView;
  /** 二维全身角色动作（爬/走/入场）。与 action3d 互斥，action3d 优先 */
  puppet?: PuppetView;
  /** 未登记骨架的矢量演员动作；绝不使用 DEFAULT_ACTOR_RIG 冒充其他动物 */
  vectorPerformance?: {
    actorId: string;
    steps: Array<{ motion: MotionOp; durationFrames: number }>;
    propId?: string;
    speech?: string;
    /** 多动作幕中台词动作的起点，0..1；没有就不提前剧透 */
    speechAt?: number;
    /** 群像：同一形象画几个（契约 actors[].count）。缺省 1，与单人幕逐像素一致 */
    ensembleCount?: number;
  };
  /**
   * 配角：声明在 performance.actors 里、但没被动作舞台渲染的角色。
   * 以全身形象站到动作旁边（排队/观看/欢呼），不是角落名条。
   */
  guests?: Array<{ actorId: string; label?: string; rig: Action3DView["rig"] }>;
  /**
   * 旁观者：旁白点名、但没参与这一幕动作的主角。舞台只演动作参与者，
   * 他们固定站在右下角，避免"动作优先后配角消失"。
   */
  bystanders?: Array<{ id?: string; label: string }>;
  /**
   * 舞台主体：可画但没骨架的命名主体，按主体尺寸摆在表演者两侧
   * （布局由 stage-subjects.ts 算好，渲染层只消费）。
   */
  stageSubjects?: Array<{
    id?: string;
    label: string;
    assetSrc?: string;
    position: "right" | "left";
    x: number;
    heightPx: number;
    top: number;
    scale: number;
  }>;
  /**
   * 动作动词声明的承载道具。place 只是分镜的摆放提示，hold/handover/lift
   * 才是"这一秒拿在手里"的语义来源；渲染层按它画手持，不再等 place:"hand"。
   */
  carriedPropId?: string;
  carriedCount?: number;
  /** 旁白显式难过/开心：驱动眉眼、嘴型与长耳下垂。 */
  mood?: "sad" | "happy";
  /**
   * 情绪反转点（0..1 场景进度）：此点之前用 mood，之后变为 happy。
   * 只有旁白"先难过、后开心"时才给，见 mood-arc.ts。
   */
  moodFrom?: number;
};

type GeneratedScene = {
  characterAssets?: Record<string, string>;
  id: string;
  title: string;
  narration: string;
  onScreenText: string;
  visualDescription: string;
  assetKey: string;
  assetTags: string[];
  /** 明确的蜗牛壳知识语义；命中后由专用教学舞台绘制，不再退化成整只蜗牛。 */
  snailShellStudy?: 'spiral' | 'magnifier' | 'growth' | 'tree-rings' | 'chirality' | 'hatch' | 'count';
  /**
   * 这一幕的实物。两条来源（见 buildDynamicSceneProps）：
   *  - 新分镜声明：{ id, label, heightRatio, place, holder } —— 名字是自由字符串；
   *  - 老分镜兜底：只有 { id, label }，尺寸统一（历史行为）。
   * art 是装配期算好的几何（内置道具留空，由渲染层用自带 markup）。
   */
  props?: Array<{
    id: string;
    label: string;
    heightRatio?: number;
    place?: "hand" | "floor" | "worn" | "on" | "in";
    holder?: string;
    anchor?: string;
    affords?: "surface" | "container" | "canopy" | "page" | "@sky";
    count?: number;
    state?:
      | { kind: "split"; pieces: number; from?: number }
      | { kind: "open"; shows: string; from?: number }
      | { kind: "empty" | "full"; contents: string; from?: number };
    parts?: number;
    quote?: string;
    art?: {
      markup?: string;
      canvas: number;
      fill: number;
      /** 实测的内容底边/水平中心；缺省 = 内容居中（内置道具的老约定） */
      anchorX?: number;
      anchorY?: number;
      source: "builtin" | "library" | "generated" | "placeholder";
      /** 课程级 alpha 几何；渲染层不读，供使用级派生与证据 */
      geometry?: { canvas: number; grid: { size: number; cells: string }; content: { left: number; top: number; right: number; bottom: number }; outline: Array<{ x: number; y: number }> };
    };
    /** state=open 的内页 / empty|full 的内容物几何 */
    stateArt?: {
      shows?: { markup?: string; canvas: number; fill: number; anchorX?: number; anchorY?: number; source: string };
      contents?: { markup?: string; canvas: number; fill: number; anchorX?: number; anchorY?: number; source: string };
    };
    /** 使用级派生：挂点/部位/降级证据（归一化 0..1 绘图盒坐标） */
    usage?: {
      slots?: Array<{ x: number; y: number }>;
      tips?: Array<{ x: number; y: number }>;
      contentCenter?: { x: number; y: number };
      issues: Array<{ code: string; detail: string }>;
      fulfilled: boolean;
    };
  }>;
  /** 角色间的结构化动作关系；有它就按关系演出画面，见 scene-interaction.ts */
  interaction?: SceneInteractionView;
  action: string;
  habitat: string;
  /**
   * 场地：整节课同一份（venue + 滑梯的世界坐标）。
   * 渲染层据此算一次基准缩放、按幕只做变焦与平移，所以"熊与滑梯的比例"
   * 在每一幕都一样。旧分镜没有这个字段，渲染层退回按幕拟合的老路径。
   */
  world?: { venue: string; slide?: { start: number[]; end: number[] } };
  /**
   * 这一幕用到的世界装置（目前只有 "slide"）。它让渲染层把整座滑梯框进画面，
   * 并且**不再摆一个滑梯图标**——滑梯本来就在公园里，图标是重复的。
   */
  setpiece?: string;
  /**
   * 背景档位。background 决定画面"在哪里发生"，不决定"讲什么"：
   * environment=真实世界场景（动物/植物/自然），配森林、草原、河岸；
   * neutral=抽象内容（数数、时间、关系图、分类），只给柔和渐变，不放树和太阳；
   * plain=极简纯色。全都套森林背景是早期"只服务动物课"留下的坏习惯。
   */
  backgroundStyle?: 'environment' | 'neutral' | 'plain';
  background?: unknown;
  generatedVisual: string;
  durationFrames: number;
  accentColor: string;
  domain?: string;
  template?: string;
  templateParams?: Record<string, any>;
  /** v2 场景时段与场地；缺省 = day / 关键词推断（老分镜） */
  setting?: { timeOfDay: "day" | "dusk" | "night"; venue?: string };
  /** v2 契约核对证据：不改变渲染，只供 QA/重试定位 */
  contract?: {
    mode: string;
    problems: Array<{ code: string; detail: string; propId?: string }>;
    hints: string[];
    arbitration: { template: string; decision: "keep" | "filled" | "yield"; reason?: string };
    /** §6.4 降级证据：契约声明了但几何没兑现 */
    degradations?: string[];
  };
  caption?: string;
  whiteboard?: Record<string, any>;
  /** 归一化后的混色对 [{ a, b, result, aName, bName, resultName }]，仅 art.color-mixing 场景有 */
  mixPairs?: Array<{ a: string; b: string; result: string; aName: string; bName: string; resultName: string }>;
  visualAssets?: {
    characterAssetSrc?: string;
    backgroundAssetSrc?: string;
    overlayAssetSrc?: string[];
    assetProvider?: string;
    license?: string;
    qualityScore?: number;
    hasCharacterAsset?: boolean;
    characterProvider?: string;
    backgroundProvider?: string;
    characterLicense?: string;
  };
  sceneGraph?: { relation: string; caption?: string; nodes: GraphNodeView[] };
  /** 受控画板：图形本身就是知识时走这条（彩虹、太阳系、光路），与 sceneGraph 互斥 */
  figure?: FigureView;
  graphIcons?: Record<string, string>;
  audioSrc?: string;
  /**
   * 逐字时间轴：由后端用 TTS 词边界算好（每屏的 token 与"第几帧点亮"，场景内相对帧）。
   * 有它就按真实发音点亮；没有就回退按屏长均分估算（旧行为）。
   * displayStart 是后端算好的换页帧：页与页之间插了静音时，"第一个字提前几帧露出"
   * 已经不成立，必须直接用这一帧，模板与门禁才量的是同一个窗口。
   */
  subtitlePages?: { tokens: string[]; starts: number[]; displayStart?: number }[];
  /**
   * 语义动作的时间窗：节点 id → { start, end }（场景内相对帧）。
   * 后端按"这个名字在第几帧被念到、那句话到哪帧说完"算好，让"水汽上升"只在
   * 旁白讲水汽那一段发生，而不是从入场均摊到整屏结束。
   * 没有（无配音/词没命中）的节点回退 storyProgress，行为与旧版一致。
   */
  actionAnchors?: Record<string, { start: number; end: number }>;
  /**
   * 探针用开关：false = 忽略 actionAnchors 与光点挂词，回到整屏时钟驱动，供 A/B 对拍。
   * 光点另有独立开关（flowAnchors），这样才能把"节点动作挂词"和"光点挂词"分开量化，
   * 否则一次 A/B 里两件事一起变，无法判断是哪一件起了作用。
   */
  anchorSigns?: boolean;
  /** 探针用开关：false = 光点回退整屏时钟（节点动作仍挂词），用于单独量化光点挂词的效果 */
  flowAnchors?: boolean;
  /**
   * 镜头 cue：后端时间轴从最终拍时间轴派生（见 stage/camera.ts 的声明式镜头语法）。
   * 缺省时渲染端按同一规则从 choreography.beats 派生，结果一致。
   */
  cameraCues?: {
    startFrame: number;
    endFrame: number;
    move: "static" | "push-in" | "pull-out" | "pan-left" | "pan-right" | "drift";
    focus?: string;
    amount: number;
    activeUntilFrame: number;
  }[];
  choreography?: ChoreographyView;
};

type GeneratedLessonProps = {
  title: string;
  topic: string;
  scenes: GeneratedScene[];
  durationFrames: number;
};

const sceneStarts = (scenes: GeneratedScene[]) => {
  let cursor = 0;
  return scenes.map((scene) => {
    const start = cursor;
    cursor += Math.max(90, scene.durationFrames || 180);
    return start;
  });
};

const RainOverlay: React.FC<{ frame: number }> = ({ frame }) => (
  <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
    <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(31, 57, 78, 0.68), rgba(65, 96, 112, 0.48))" }} />
    <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
      <g fill="#526f83" opacity="0.72">
        <ellipse cx="430" cy="132" rx="290" ry="82" />
        <ellipse cx="740" cy="110" rx="320" ry="96" />
        <ellipse cx="1110" cy="160" rx="270" ry="76" />
      </g>
      {Array.from({ length: 48 }).map((_, i) => {
        const x = (i * 197 + 83) % 2020 - 50;
        const y = ((i * 113 + frame * (13 + (i % 4))) % 1220) - 100;
        return (
          <line
            key={i}
            x1={x}
            y1={y}
            x2={x - 15}
            y2={y + 38 + (i % 3) * 7}
            stroke={i % 5 === 0 ? "#e6f5ff" : "#a8cee2"}
            strokeWidth={i % 5 === 0 ? 4 : 3}
            strokeLinecap="round"
            opacity={0.38 + (i % 4) * 0.11}
          />
        );
      })}
      {Array.from({ length: 18 }).map((_, i) => {
        const x = (i * 211 + 130) % 1900 + 10;
        const y = 865 + (i % 4) * 28;
        return (
          <ellipse key={i} cx={x} cy={y} rx={24 + (i % 3) * 10} ry={7} fill="none" stroke="#c6e8f5" strokeWidth={3} opacity={0.5} />
        );
      })}
    </svg>
  </AbsoluteFill>
);

const SceneOverlays: React.FC<{ scene: GeneratedScene }> = ({ scene }) => <>
  {scene.visualAssets?.overlayAssetSrc?.map((src, index, all) => (
    <Img key={src + index} src={src.startsWith("data:") ? src : staticFile(src)}
      style={{ position: "absolute", left: (index + 0.5) * 100 / all.length + "%",
        bottom: 150, width: Math.min(300, 1500 / all.length), height: 230,
        objectFit: "contain", transform: "translateX(-50%)", pointerEvents: "none" }} />
  ))}
</>;

const SceneBackground: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const style = scene.backgroundStyle || "environment";
  const accent = scene.accentColor || "#4d96ff";
  const habitat = scene.habitat || "forest";
  // 契约声明优先于栖息地推断：setting.timeOfDay 是本幕"什么时候发生"的事实。
  // 没声明时保持老行为（栖息地=night 即夜晚）。
  const tod = scene.setting?.timeOfDay;
  const dusk = tod === "dusk";
  const night = tod ? tod === "night" : habitat === "night";
  const rain = /下雨|雨滴|雨水|雨声|\brain(?:ing|y)?\b/i.test(
    (scene.narration || "") + " " + (scene.visualDescription || ""),
  );
  const sea = habitat === "sea";
  const river = sea || habitat === "river" || (scene.assetTags || []).includes("river");
  const meadow = habitat === "grassland";
  const sky = rain ? "#678399" : dusk ? "#e58a63" : night ? "#13233f" : meadow ? "#bfeaff" : "#a7e8ff";
  // 夜晚/傍晚/雨天 的地面要跟着暗下去，否则白天草地直接铺在夜空下面
  const groundGrass = night ? "#2c4636" : dusk ? "#5d7a4d" : rain ? "#527860" : meadow ? "#8ed47a" : "#69b66d";
  const ground = sea
    ? night
      ? "#4a4232"
      : dusk
        ? "#c99a6b"
        : "#f2d492"
    : river
    ? night
      ? "#1d3f56"
      : dusk
        ? "#7a5a56"
        : rain
          ? "#3f7182"
          : "#5bc0de"
    : groundGrass;
  const sunPulse = interpolate(Math.sin(frame / 18), [-1, 1], [0.94, 1.06]);
  const sceneDur = Math.max(90, scene.durationFrames || 180);
  const travel = interpolate(frame, [0, sceneDur], [0, 1], { extrapolateRight: "clamp" });
  const bgDrift = interpolate(travel, [0, 1], [-26, 26]);
  const treeDrift = interpolate(travel, [0, 1], [34, -34]);
  const cloudDrift = interpolate(travel, [0, 1], [-58, 58]);
  const breeze = Math.sin(frame / 26) * 5;

  // 已解析的背景（包括带原名的缺图占位）就是事实源，不再叠画无关树林。
  const backgroundSrc = scene.visualAssets?.backgroundAssetSrc;
  if (backgroundSrc) return (
    <AbsoluteFill style={{ backgroundColor: "#fff4df" }}>
      <Img src={backgroundSrc.startsWith("data:") ? backgroundSrc : staticFile(backgroundSrc)}
        style={{ width: "100%", height: "100%", objectFit: backgroundSrc.startsWith("data:") ? "contain" : "cover" }} />
    </AbsoluteFill>
  );

  /**
   * 中性背景：抽象内容不发生在任何"地方"，所以不放树、不放太阳、不放地平线。
   * 只留一层跟着主题色走的柔光，再加一层按关系走的水印纹样——
   * 否则 8 个场景全是同一张白底，等于把"一排树"换成了"一块白"。
   */
  if (style === "neutral") {
    const sway = Math.sin(frame / 110) * 28;
    const relation = (scene.sceneGraph && scene.sceneGraph.relation) || "";
    // 抽象背景不画地平线，但"夜晚"仍是这一幕的事实（契约 setting）：底色与
    // 纹样按时段换色，否则"夜晚的天空"会落在亮白底上（QA 实测 blocker）。
    const dim = night || dusk;
    return (
      <AbsoluteFill style={{ backgroundColor: night ? "#0d1a33" : dusk ? "#2b1f3d" : "#fcfeff", overflow: "hidden" }}>
        <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
          <defs>
            <radialGradient id={"glow-" + scene.id} cx="0.5" cy="0.5" r="0.5">
              <stop offset="0%" stopColor={accent} stopOpacity={dim ? 0.2 : 0.3} />
              <stop offset="100%" stopColor={accent} stopOpacity="0" />
            </radialGradient>
            <pattern id={"dots-" + scene.id} width="64" height="64" patternUnits="userSpaceOnUse">
              <circle cx="3" cy="3" r="2.4" fill={night ? "#cfe6ff" : accent} opacity={night ? 0.14 : 0.1} />
            </pattern>
          </defs>
          <rect width="1920" height="1080" fill={"url(#dots-" + scene.id + ")"} />
          <circle cx={360 + sway} cy={250} r="450" fill={"url(#glow-" + scene.id + ")"} />
          <circle cx={1630 - sway} cy={810} r="510" fill={"url(#glow-" + scene.id + ")"} />
          {/* 关系水印：极淡，只作为"这一屏讲的是哪种结构"的底噪 */}
          <g fill="none" stroke={accent} strokeWidth="2.5" opacity="0.13">
            {relation === "cycle"
              ? [430, 610, 790].map((r, i) => (
                  <circle key={"w" + i} cx={960} cy={512} r={r} strokeDasharray={i === 1 ? "10 16" : "none"} />
                ))
              : null}
            {relation === "chain"
              ? [0, 1, 2, 3, 4].map((i) => (
                  <line key={"w" + i} x1={140} y1={300 + i * 130} x2={1780} y2={300 + i * 130} strokeDasharray="14 22" />
                ))
              : null}
            {relation === "growth"
              ? [0, 1, 2, 3].map((i) => (
                  <circle key={"w" + i} cx={300 + i * 440} cy={700 - i * 126} r={110 + i * 34} strokeDasharray="12 18" />
                ))
              : null}
            {relation === "compare"
              ? [0, 1].map((i) => (
                  <g key={"w" + i}>
                    <line x1={960} y1={120} x2={960} y2={980} strokeDasharray="16 20" />
                    <circle cx={i === 0 ? 480 : 1440} cy={520} r="330" strokeDasharray="10 18" />
                  </g>
                ))
              : null}
            {relation === "group"
              ? [0, 1, 2, 3, 4, 5].map((i) => (
                  <line key={"w" + i} x1={160 + i * 320} y1={140} x2={160 + i * 320} y2={950} strokeDasharray="8 24" />
                ))
              : null}
            {relation === "split"
              ? [0, 1, 2, 3, 4, 5, 6, 7].map((i) => {
                  const a = (i / 8) * Math.PI * 2;
                  return (
                    <line
                      key={"w" + i}
                      x1={960 + Math.cos(a) * 180}
                      y1={520 + Math.sin(a) * 180}
                      x2={960 + Math.cos(a) * 620}
                      y2={520 + Math.sin(a) * 620}
                      strokeDasharray="12 20"
                    />
                  );
                })
              : null}
          </g>
        </svg>
        {rain ? <RainOverlay frame={frame} /> : null}
      </AbsoluteFill>
    );
  }

  if (style === "plain") {
    return (
      <AbsoluteFill style={{ backgroundColor: rain ? "#6f8797" : "#ffffff" }}>
        {rain ? <RainOverlay frame={frame} /> : null}
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={{ backgroundColor: sky, overflow: "hidden" }}>
      {scene.visualAssets?.backgroundAssetSrc ? (
        <>
          <Img
            src={staticFile(scene.visualAssets.backgroundAssetSrc)}
            style={{
              position: "absolute",
              inset: -28,
              width: 2004,
              height: 1164,
              objectFit: "cover",
              transform: "translateX(" + bgDrift + "px) scale(1.04)",
              opacity: 0.98,
            }}
          />
          <div style={{ position: "absolute", inset: 0, background: night ? "rgba(7, 18, 42, 0.26)" : dusk ? "rgba(122, 53, 80, 0.24)" : "rgba(222, 255, 239, 0.14)" }} />
        </>
      ) : null}
      <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
        <defs>
          <linearGradient id={"sky-" + scene.id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={rain ? "#4e6e86" : dusk ? "#e07a4f" : night ? "#101b36" : "#82ddff"} />
            <stop offset="100%" stopColor={rain ? "#9bb5bd" : dusk ? "#7c4b63" : night ? "#24385e" : "#d8f8ff"} />
          </linearGradient>
          <linearGradient id={"water-" + scene.id} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#22b8cf" />
            <stop offset="100%" stopColor="#74d9ff" />
          </linearGradient>
        </defs>
        <rect width="1920" height="1080" fill={"url(#sky-" + scene.id + ")"} opacity={scene.visualAssets?.backgroundAssetSrc ? 0.22 : 1} />
        {night ? (
          Array.from({ length: 26 }).map((_, i) => (
            <circle key={i} cx={80 + i * 72} cy={44 + (i % 6) * 42} r={2 + (i % 3)} fill="#fff7b8" opacity={0.45 + (i % 4) * 0.1} />
          ))
        ) : !rain ? (
          <g
            transform={
              "translate(" + (dusk ? 1560 : 1620) + " " + (dusk ? 430 : 138) + ") scale(" + sunPulse + ")"
            }
          >
            <circle r={dusk ? 88 : 69} fill={dusk ? "#ff9f43" : "#ffd166"} />
            <circle r={dusk ? 124 : 93} fill={dusk ? "#ff7f50" : "#ffd166"} opacity="0.2" />
          </g>
        ) : null}
        {/* 夜晚/雨天 用远山剪影代替太阳，画面才不会所有场景都是同一张白天 */}
        {night ? (
          <path d="M0 742 L250 566 L430 700 L650 512 L880 726 L1140 566 L1390 742 L1640 604 L1920 760 L1920 1080 L0 1080 Z" fill="#0d1a33" opacity="0.85" />
        ) : null}
        <path d="M0 780 C270 705 495 840 780 765 C1110 675 1380 848 1920 750 L1920 1080 L0 1080 Z" fill={ground} />
        {river && <path d="M0 915 C345 840 540 990 855 915 C1230 825 1470 975 1920 885 L1920 1080 L0 1080 Z" fill={"url(#water-" + scene.id + ")"} opacity="0.95" />}
        {[0, 1].map((i) => (
          <g
            key={"cloud" + i}
            transform={
              "translate(" +
              (cloudDrift * (i === 0 ? 1 : -0.7) + i * 640 - 130) +
              " " +
              (128 + i * 104 + Math.sin(frame / 34 + i) * 9) +
              ")"
            }
            opacity={night ? 0.09 : 0.74}
          >
            <ellipse cx="0" cy="0" rx="96" ry="42" fill={rain ? "#657d8d" : "#ffffff"} />
            <ellipse cx="58" cy="10" rx="66" ry="34" fill={rain ? "#657d8d" : "#ffffff"} />
            <ellipse cx="-62" cy="14" rx="58" ry="30" fill={rain ? "#657d8d" : "#ffffff"} />
          </g>
        ))}
        {/*
          植被按栖息地分开画。以前不分青红皂白排一排树，讲河边也长树、讲深夜也长树，
          结果所有课程共用同一条样板街。现在只有森林才长树：
          草原是草丘和野花，河岸是芦苇和波纹，夜晚是远山。
        */}
        {meadow ? (
          <g transform={"translate(" + (treeDrift + breeze) + " 0)"}>
            {Array.from({ length: 7 }).map((_, i) => {
              const x = -60 + i * 300;
              const h = 96 + (i % 3) * 34;
              return (
                <g key={"hill" + i}>
                  <ellipse cx={x} cy={806} rx={210} ry={h} fill={i % 2 ? "#7cc96a" : "#8fd47b"} />
                  {[0, 1, 2].map((k) => (
                    <g key={k} transform={"translate(" + (x - 70 + k * 68) + " " + (748 - (k % 2) * 22) + ")"}>
                      <rect x="-2" y="0" width="4" height="26" rx="2" fill="#4f9e42" />
                      <circle cx="0" cy="-4" r="9" fill={k % 2 ? "#ffd43b" : "#ff9ec4"} />
                    </g>
                  ))}
                </g>
              );
            })}
          </g>
        ) : null}
        {river ? (
          <g transform={"translate(" + (treeDrift + breeze) + " 0)"}>
            {Array.from({ length: 14 }).map((_, i) => {
              const x = -40 + i * 148;
              const h = 130 + (i % 4) * 46;
              const lean = Math.sin(frame / 30 + i) * 4;
              return (
                <g key={"reed" + i} transform={"translate(" + x + " " + (900 - h) + ")"}>
                  <path
                    d={"M 0 " + h + " Q " + lean + " " + h * 0.55 + " " + lean * 2 + " 0"}
                    fill="none"
                    stroke="#3f8f4f"
                    strokeWidth="7"
                    strokeLinecap="round"
                  />
                  <ellipse cx={lean * 2} cy="-6" rx="9" ry="24" fill="#7b4b2a" />
                </g>
              );
            })}
          </g>
        ) : null}
        {!meadow && !river && !night ? (
          <g transform={"translate(" + (treeDrift + breeze) + " 0)"}>
            {Array.from({ length: 11 }).map((_, i) => {
              const x = -80 + i * 192;
              const h = 150 + (i % 3) * 42;
              return (
                <g key={i} transform={"translate(" + x + " " + (780 - h) + ")"}>
                  <rect x="25" y={h - 28} width="22" height="74" rx="8" fill="#7b4f28" />
                  <circle cx="36" cy={h - 58} r="48" fill={i % 2 ? "#2f9e44" : "#37b24d"} />
                  <circle cx="10" cy={h - 36} r="34" fill="#51cf66" opacity="0.9" />
                  <circle cx="62" cy={h - 32} r="34" fill="#2b8a3e" opacity="0.9" />
                </g>
              );
            })}
          </g>
        ) : null}
        {Array.from({ length: 12 }).map((_, i) => {
          const fx = 90 + i * 156 + Math.sin(frame / 40 + i) * 26;
          const fy = 300 + ((i * 137) % 520) + Math.cos(frame / 32 + i * 1.7) * 18;
          const fo = 0.12 + (i % 4) * 0.06 + Math.sin(frame / 22 + i) * 0.06;
          return (
            <circle
              key={"spark" + i}
              cx={fx}
              cy={fy}
              r={3 + (i % 3) * 2.5}
              fill={night ? "#cfe6ff" : "#ffffff"}
              opacity={fo}
            />
          );
        })}
      </svg>
      {rain ? <RainOverlay frame={frame} /> : null}
    </AbsoluteFill>
  );
};

const TigerSvg: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const run = scene.action === "run";
  const swim = scene.action === "swim";
  const roar = scene.action === "roar";
  const bob = interpolate(Math.sin(frame / (run ? 5 : 12)), [-1, 1], [-10, 10]);
  const leg = interpolate(Math.sin(frame / 4), [-1, 1], [-18, 18]);
  const mouth = roar ? interpolate(Math.sin(frame / 5), [-1, 1], [5, 18]) : 6;

  return (
    <svg width="520" height="350" viewBox="0 0 520 350" style={{ overflow: "visible" }}>
      <g transform={"translate(0 " + bob + ")"}>
        {swim && (
          <g opacity="0.75">
            <path d="M15 265 C90 230 160 300 235 260 C320 218 410 296 500 252" fill="none" stroke="#35c2f0" strokeWidth="18" strokeLinecap="round" />
            <path d="M25 300 C120 270 195 325 280 292 C365 260 430 315 505 285" fill="none" stroke="#95e8ff" strokeWidth="10" strokeLinecap="round" />
          </g>
        )}
        <ellipse cx="260" cy="178" rx="150" ry="78" fill="#f08c00" />
        <ellipse cx="260" cy="202" rx="118" ry="46" fill="#ffd08a" opacity="0.95" />
        <path d="M118 168 C56 124 45 80 78 60 C126 82 146 116 152 158" fill="#f08c00" stroke="#8a4b08" strokeWidth="7" />
        <path d="M395 152 C472 117 493 70 462 49 C413 78 392 111 382 154" fill="#f08c00" stroke="#8a4b08" strokeWidth="7" />
        {[150, 188, 226, 268, 310, 352].map((x, i) => (
          <path key={i} d={"M" + x + " 104 L" + (x - 18) + " 176 L" + (x + 8) + " 246"} fill="none" stroke="#1f1308" strokeWidth="11" strokeLinecap="round" opacity="0.9" />
        ))}
        <g transform="translate(102 62)">
          <circle cx="120" cy="82" r="78" fill="#f08c00" stroke="#8a4b08" strokeWidth="7" />
          <circle cx="68" cy="18" r="30" fill="#f08c00" stroke="#8a4b08" strokeWidth="6" />
          <circle cx="172" cy="18" r="30" fill="#f08c00" stroke="#8a4b08" strokeWidth="6" />
          <circle cx="92" cy="76" r="9" fill="#111" />
          <circle cx="148" cy="76" r="9" fill="#111" />
          <ellipse cx="120" cy="108" rx="28" ry={mouth} fill={roar ? "#5c1a12" : "#2b1608"} />
          <path d="M120 88 L108 104 L132 104 Z" fill="#25150b" />
          <path d="M82 38 L102 58 M118 25 L118 58 M158 38 L138 58" stroke="#111" strokeWidth="8" strokeLinecap="round" />
          <path d="M54 96 C20 88 18 75 51 68 M186 96 C220 88 222 75 189 68" stroke="#111" strokeWidth="3" fill="none" />
        </g>
        <g stroke="#8a4b08" strokeWidth="10" strokeLinecap="round">
          <line x1="175" y1="235" x2={165 - leg} y2="305" />
          <line x1="245" y1="242" x2={252 + leg} y2="312" />
          <line x1="322" y1="240" x2={312 - leg} y2="310" />
          <line x1="385" y1="225" x2={395 + leg} y2="295" />
        </g>
      </g>
      {roar && (
        <g fill="none" stroke="#ff922b" strokeWidth="8" strokeLinecap="round" opacity="0.8">
          <path d="M405 88 C470 55 490 55 520 70" />
          <path d="M410 122 C470 112 495 118 522 140" />
        </g>
      )}
    </svg>
  );
};

const RabbitSvg: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const jump = scene.action === "jump" || scene.action === "run";
  const eat = scene.action === "eat";
  const bob = interpolate(Math.sin(frame / (jump ? 5 : 13)), [-1, 1], [-14, 10]);
  const ear = interpolate(Math.sin(frame / 9), [-1, 1], [-5, 5]);
  const chew = eat ? interpolate(Math.sin(frame / 4), [-1, 1], [0, 8]) : 0;

  return (
    <svg width="540" height="360" viewBox="0 0 540 360" style={{ overflow: "visible" }}>
      <g transform={"translate(0 " + bob + ")"}>
        <ellipse cx="284" cy="224" rx="138" ry="72" fill="#f4f0e8" stroke="#b8ada2" strokeWidth="7" />
        <ellipse cx="190" cy="178" rx="78" ry="66" fill="#f7f3ec" stroke="#b8ada2" strokeWidth="7" />
        <g transform={"translate(" + ear + " 0)"}>
          <path d="M154 128 C112 42 126 8 162 14 C194 56 198 96 182 142" fill="#f7f3ec" stroke="#b8ada2" strokeWidth="7" />
          <path d="M194 126 C180 32 204 5 238 22 C252 76 244 112 218 148" fill="#f7f3ec" stroke="#b8ada2" strokeWidth="7" />
          <path d="M158 108 C136 52 145 34 163 36 C178 66 178 94 168 120" fill="#ffd6e0" opacity="0.9" />
          <path d="M204 108 C198 52 211 36 227 43 C231 76 224 98 212 120" fill="#ffd6e0" opacity="0.9" />
        </g>
        <circle cx="165" cy="170" r="8" fill="#3b2f2f" />
        <circle cx="215" cy="168" r="8" fill="#3b2f2f" />
        <ellipse cx="190" cy="192" rx="12" ry="8" fill="#ee8faa" />
        <path d={"M190 200 C180 " + (210 + chew) + " 168 208 154 204 M190 200 C202 " + (210 + chew) + " 214 208 226 204"} stroke="#6d5550" strokeWidth="4" fill="none" strokeLinecap="round" />
        <circle cx="420" cy="210" r="30" fill="#fffaf2" stroke="#b8ada2" strokeWidth="6" />
        <g stroke="#b8ada2" strokeWidth="11" strokeLinecap="round">
          <line x1="242" y1="276" x2="210" y2={326 + (jump ? bob : 0)} />
          <line x1="324" y1="282" x2="372" y2={330 - (jump ? bob : 0)} />
        </g>
        {eat ? (
          <g transform="translate(92 226) rotate(-12)">
            <path d="M0 22 C42 0 88 2 128 18 C91 42 44 48 0 22 Z" fill="#ff922b" stroke="#c75b12" strokeWidth="5" />
            <path d="M119 16 C146 2 162 6 175 22 C150 31 133 30 119 16 Z" fill="#51cf66" />
          </g>
        ) : null}
      </g>
    </svg>
  );
};

const MonkeySvg: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const jump = scene.action === "jump" || scene.action === "run";
  const eat = scene.action === "eat";
  const climb = scene.action === "climb";
  const bob = interpolate(Math.sin(frame / (jump ? 5 : 13)), [-1, 1], [-12, 8]);
  const tail = interpolate(Math.sin(frame / 7), [-1, 1], [-8, 8]);
  const chew = eat ? interpolate(Math.sin(frame / 4), [-1, 1], [0, 6]) : 0;
  const armSwing = climb ? interpolate(Math.sin(frame / 4), [-1, 1], [-20, 20]) : 0;

  return (
    <svg width="520" height="350" viewBox="0 0 520 350" style={{ overflow: "visible" }}>
      <g transform={"translate(0 " + bob + ")"}>
        {climb && (
          <g opacity="0.6">
            <rect x="440" y="20" width="28" height="320" rx="10" fill="#8B5E3C" />
            <rect x="432" y="40" width="44" height="12" rx="4" fill="#6d3a1e" />
            <rect x="432" y="100" width="44" height="12" rx="4" fill="#6d3a1e" />
            <rect x="432" y="160" width="44" height="12" rx="4" fill="#6d3a1e" />
            <rect x="432" y="220" width="44" height="12" rx="4" fill="#6d3a1e" />
          </g>
        )}
        <ellipse cx="260" cy="210" rx="110" ry="62" fill="#A0522D" />
        <ellipse cx="260" cy="224" rx="82" ry="36" fill="#DEB887" opacity="0.9" />
        <path d={"M370 200 C410 " + (190 + tail) + " 430 " + (140 + tail) + " 440 " + (100 + tail) + " C445 " + (80 + tail) + " 435 " + (70 + tail) + " 420 " + (75 + tail)} fill="none" stroke="#A0522D" strokeWidth="14" strokeLinecap="round" />
        <circle cx="260" cy="120" r="72" fill="#A0522D" />
        <ellipse cx="260" cy="132" rx="48" ry="40" fill="#DEB887" opacity="0.95" />
        <circle cx="240" cy="114" r="10" fill="#fff" />
        <circle cx="280" cy="114" r="10" fill="#fff" />
        <circle cx="242" cy="116" r="6" fill="#1a1a1a" />
        <circle cx="282" cy="116" r="6" fill="#1a1a1a" />
        <circle cx="243" cy="114" r="2" fill="#fff" />
        <circle cx="283" cy="114" r="2" fill="#fff" />
        <ellipse cx="260" cy="140" rx="16" ry={8 + chew} fill="#6d3a1e" />
        <path d={"M260 " + (148 + chew) + " C250 " + (156 + chew) + " 240 " + (154 + chew) + " 230 " + (150 + chew) + " M260 " + (148 + chew) + " C270 " + (156 + chew) + " 280 " + (154 + chew) + " 290 " + (150 + chew)} stroke="#4a2a0a" strokeWidth="3" fill="none" strokeLinecap="round" />
        <ellipse cx="196" cy="120" rx="22" ry="26" fill="#A0522D" />
        <ellipse cx="196" cy="122" rx="14" ry="18" fill="#DEB887" opacity="0.7" />
        <ellipse cx="324" cy="120" rx="22" ry="26" fill="#A0522D" />
        <ellipse cx="324" cy="122" rx="14" ry="18" fill="#DEB887" opacity="0.7" />
        <g stroke="#A0522D" strokeWidth="12" strokeLinecap="round">
          <line x1="200" y1="258" x2={188 + armSwing} y2="310" />
          <line x1="320" y1="258" x2={332 - armSwing} y2="310" />
        </g>
        <g stroke="#8B5E3C" strokeWidth="10" strokeLinecap="round">
          <line x1="188" y1="310" x2={180 + armSwing} y2="340" />
          <line x1="332" y1="310" x2={340 - armSwing} y2="340" />
        </g>
        {eat && (
          <g transform="translate(130 200) rotate(-15)">
            <path d="M0 18 C22 0 56 2 78 14 C52 32 22 34 0 18 Z" fill="#FFD700" stroke="#DAA520" strokeWidth="3" />
            <path d="M68 12 C88 0 100 4 108 14 C90 22 80 22 68 12 Z" fill="#8BC34A" />
          </g>
        )}
      </g>
    </svg>
  );
};

const DomainVisual: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const { fps } = useVideoConfig();
  const domain = scene.domain || "science";
  const text = scene.onScreenText || scene.title;
  const bob = interpolate(Math.sin(frame / 14), [-1, 1], [-6, 6]);
  const scale = interpolate(Math.sin(frame / 18), [-1, 1], [0.96, 1.04]);

  if (domain === "math") {
    // 数数场景必须有「可以数的东西」。之前把整句标题当成大字号文本渲染，
    // 屏幕上只有一行字，孩子无从数起；这里改成逐个弹入的实物圆点 + 同步计数。
    const words: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    const source = String(scene.onScreenText || "") + " " + String(scene.narration || "");
    let count = 0;
    const numHit = source.match(/[0-9]+/);
    if (numHit) count = Math.min(10, Number(numHit[0]) || 0);
    if (!count) {
      // 只认「N 个/只/颗…」这种量词结构，且 N >= 2；否则「一个一个数」会被当成 1 个
      const cnHit = source.match(/([一二两三四五六七八九十])\s*[个只颗朵条本张]/);
      if (cnHit) count = words[cnHit[1]] || 0;
    }
    if (count < 2) count = 5;

    const cols = count <= 5 ? count : Math.ceil(count / 2);
    const dot = 96;
    const shown = Math.min(count, Math.floor(frame / 7) + 1);

    return (
      <div style={{ position: "relative", width: 760, height: 430 }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: 30, display: "flex", justifyContent: "center" }}>
          <div
            style={{
              borderRadius: 40,
              background: "rgba(255, 255, 255, 0.93)",
              padding: "30px 38px 18px",
              boxShadow: "0 20px 48px rgba(16, 42, 24, 0.18)",
            }}
          >
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(" + cols + ", " + dot + "px)",
                gap: 20,
                justifyContent: "center",
              }}
            >
              {Array.from({ length: count }).map((_, i) => {
                const appear = spring({
                  frame: frame - i * 7,
                  fps,
                  config: { damping: 12, stiffness: 140 },
                });
                return (
                  <div
                    key={i}
                    style={{
                      width: dot,
                      height: dot,
                      borderRadius: "50%",
                      background: scene.accentColor,
                      opacity: appear,
                      transform: "scale(" + appear + ")",
                      boxShadow: "0 10px 16px rgba(16, 42, 24, 0.2)",
                    }}
                  />
                );
              })}
            </div>
            <div
              style={{
                marginTop: 18,
                textAlign: "center",
                fontSize: 44,
                fontWeight: 900,
                color: scene.accentColor,
                letterSpacing: 2,
              }}
            >
              {shown + " 个"}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (domain === "language") {
    const chars = text.split("").slice(0, 8);
    return (
      <svg width="480" height="320" viewBox="0 0 480 320" style={{ overflow: "visible" }}>
        {chars.map((ch, i) => {
          const cx = 60 + i * 50;
          const cy = 140 + interpolate(Math.sin(frame / 12 + i * 0.5), [-1, 1], [-10, 10]);
          return (
            <g key={i} transform={"translate(" + cx + " " + cy + ")"}>
              <rect x="-22" y="-28" width="44" height="56" rx="8" fill={scene.accentColor} opacity="0.18" />
              <text textAnchor="middle" y="8" fontSize="32" fontWeight="800" fill={scene.accentColor}>{ch}</text>
            </g>
          );
        })}
        <text x="240" y="270" textAnchor="middle" fontSize="22" fontWeight="700" fill="rgba(0,0,0,0.5)">{scene.narration?.slice(0, 16) || text}</text>
      </svg>
    );
  }

  if (domain === "art") {
    const pairs = scene.mixPairs || [];
    if (pairs.length > 0) {
      // 真正的混色动画：每一对「色A + 色B = 结果」逐行出现，
      // 两颗原色先飞入、碰撞时结果色从中心绽开，颜色名直接标在下方。
      const rowGap = pairs.length > 3 ? 118 : 138;
      const top = 150 - ((pairs.length - 1) * rowGap) / 2;
      return (
        <svg width="520" height="330" viewBox="0 0 520 330" style={{ overflow: "visible" }}>
          {pairs.map((pair, i) => {
            const rowY = top + i * rowGap;
            const localFrame = frame - i * 22;
            const grow = spring({ frame: localFrame, fps, config: { damping: 12, stiffness: 120 } });
            const merge = interpolate(localFrame, [26, 42], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
            const spread = 96 - merge * 74;
            const pop = merge > 0 ? spring({ frame: localFrame - 30, fps, config: { damping: 10, stiffness: 160 } }) : 0;
            const r = 30 * grow;
            return (
              <g key={i} opacity={grow}>
                <circle cx={260 - spread} cy={rowY} r={r} fill={pair.a} />
                <circle cx={260 + spread} cy={rowY} r={r} fill={pair.b} />
                <text x={260 - spread} y={rowY + r + 24} textAnchor="middle" fontSize="20" fontWeight="700" fill="#334155">{pair.aName}</text>
                <text x={260 + spread} y={rowY + r + 24} textAnchor="middle" fontSize="20" fontWeight="700" fill="#334155">{pair.bName}</text>
                {merge > 0 ? (
                  <g opacity={merge}>
                    <circle cx={260} cy={rowY} r={34 * pop} fill={pair.result} stroke="#fff" strokeWidth="3" />
                    <text x={260} y={rowY + 8} textAnchor="middle" fontSize="22" fontWeight="800" fill="#fff">{pair.resultName}</text>
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
      );
    }
    // 无混色参数时的兜底：彩色圆点转圈（旧行为）
    const colors = ["#e91e63", "#9c27b0", "#2196f3", "#4caf50", "#ff9800", "#795548"];
    return (
      <svg width="480" height="320" viewBox="0 0 480 320" style={{ overflow: "visible" }}>
        <g transform={"translate(240 150) scale(" + scale + ")"}>
          <circle r="80" fill="#fff" stroke={scene.accentColor} strokeWidth="3" />
          {colors.map((c, i) => {
            const angle = (i / colors.length) * Math.PI * 2;
            const cx = Math.cos(angle) * 55;
            const cy = Math.sin(angle) * 55;
            return <circle key={i} cx={cx} cy={cy} r="22" fill={c} opacity={0.7 + interpolate(Math.sin(frame / 8 + i), [-1, 1], [-0.15, 0.15])} />;
          })}
        </g>
        <text x="240" y="275" textAnchor="middle" fontSize="24" fontWeight="700" fill={scene.accentColor}>{text}</text>
      </svg>
    );
  }

  // science / social / default：白底教具卡片 + 深色字，保证任意背景下的可读性
  return (
    <svg width="480" height="320" viewBox="0 0 480 320" style={{ overflow: "visible" }}>
      <rect x="80" y="30" width="320" height="250" rx="32" fill="rgba(255, 255, 255, 0.9)" />
      <g transform={"translate(0 " + bob + ")"}>
        <circle cx="240" cy="150" r="76" fill={scene.accentColor} opacity="0.12" />
        <circle cx="240" cy="150" r="76" fill="none" stroke={scene.accentColor} strokeWidth="4" opacity="0.45" strokeDasharray="14 12" />
        {Array.from({ length: 3 }).map((_, i) => {
          const a = frame / 26 + (i * Math.PI * 2) / 3;
          return <circle key={i} cx={240 + Math.cos(a) * 76} cy={150 + Math.sin(a) * 76} r="8" fill={scene.accentColor} opacity="0.75" />;
        })}
        <text x="240" y="176" textAnchor="middle" fontSize="76" fontWeight="900" fill="#12303a">{text.charAt(0)}</text>
      </g>
    </svg>
  );
};

/**
 * 道具的画布：所有道具调用点都画在同一个 160 单位的盒子里。
 *
 * 这个数字不是"道具的大小"，是**调用点约定的坐标系**（外层 svg 都是
 * viewBox="-80 -80 160 160"，Puppet2D 按 sizePx/160 缩放）。道具真正的尺寸由
 * 外层缩放决定，所以这里固定 160 而不是用 glyph.canvas——否则生成道具
 * （256 盒）会比内置道具大 1.6 倍。
 */
const PROP_BOX = 160;

/**
 * 这一幕某个道具的身高比（道具高 ÷ 角色身高）。
 *
 * 优先级：分镜声明 > 内置标定表 > 0.57（旧常量）。
 * 声明必须压过标定表——模型明确写了"这个水桶占 0.22"，就该按 0.22 画；
 * 标定表只是"没人说的时候"的默认值，不是规则。
 */
const propRatioOf = (scene: GeneratedScene, id?: string): number => {
  const declared = id ? (scene.props || []).find((item) => item.id === id) : undefined;
  if (declared && declared.heightRatio) return declared.heightRatio;
  return propHeightRatio(id);
};

/**
 * 这一幕某个道具的几何。
 *
 * 优先级：分镜声明的 art（装配期现画）→ 内置 markup（自带）。
 * 两条都走到同一个 PropGlyph，所以"内置"和"现画"没有两套绘制代码。
 *
 * 都没有时返回 null：老课的词表可能推出一个不存在的 id，这时什么都不画
 * 才是对的（凭空画个占位方块，等于把一个词表 bug 变成画面 bug）。
 * 而"声明了却画不出来"在装配期就变成了占位件（prop-resolver），到不了这里。
 */
const propGlyphOf = (scene: GeneratedScene, id: string, label?: string) => {
  const declared = (scene.props || []).find((item) => item.id === id);
  const text = label || (declared ? declared.label : "") || PROP_LABELS[id] || id;
  if (declared && declared.art) {
    return {
      id,
      label: text,
      size: PROP_BOX,
      canvas: declared.art.canvas,
      fill: declared.art.fill,
      anchorX: declared.art.anchorX,
      anchorY: declared.art.anchorY,
      markup: declared.art.markup,
      source: declared.art.source,
    } as ScenePropGlyph;
  }
  return builtinPropGlyph(id, text);
};

/**
 * 道具在画面上显示的名字。
 *
 * 三种来源按优先级：分镜声明的 label（现画道具只有这个）→ 内置词表 → 空。
 * 只查 PROP_LABELS 的写法在"道具可以随便起名"之后就漏了：水桶、洒水壶这类
 * 现画道具在词表里没有条目，于是画出来了却没有名字——同一个画面上，内置的
 * 皮球有名字、现画的洒水壶没有，这是最容易被当成"标签功能坏了"的那种不一致。
 */
const propLabelOf = (scene: GeneratedScene, id?: string): string => {
  if (!id) return "";
  const declared = (scene.props || []).find((item) => item.id === id);
  return (declared ? declared.label : "") || PROP_LABELS[id] || "";
};

/**
 * 舞台实际演的是谁，名条就写谁。
 *
 * 装配期的主角是"演员表里第一个有骨架的人"，不一定是 actors[0]——老师、
 * 小朋友这类无骨架条目会被跳过。名条固定取 actors[0] 时，画面在演小熊、
 * 标签却写着老师，孩子会把两个人认混。
 */
const actorLabelOf = (
  actors: Array<{ id?: string; label?: string }> | undefined,
  actorId?: string,
): string | undefined => {
  const list = actors || [];
  if (actorId) {
    const key = actorId.toLowerCase();
    const match = list.find((actor) => (actor.id || "").toLowerCase() === key);
    if (match) return match.label;
  }
  return list[0] ? list[0].label : undefined;
};

/**
 * 把道具画到当前坐标系里：只负责"晃多少"。
 *
 * 为什么是 <g translate(0 半盒+wobble)>：这些调用点都包在 -80..80 的盒子里，
 * 而 PropGlyph 的输出底边中点在原点，平移半个盒子正好对齐——于是不管外层
 * svg 是 150px 还是 300px，道具都落在原来的位置，改渲染层不用重算调用点宽高。
 */
const PropArt: React.FC<{ glyph: ScenePropGlyph | null; frame: number }> = ({ glyph, frame }) => {
  if (!glyph) return null;
  const wobble = Math.sin(frame / 9) * 6;
  return (
    <g transform={"translate(0 " + (PROP_BOX / 2 + wobble) + ")"}>
      <PropGlyph glyph={glyph} height={PROP_BOX} />
    </g>
  );
};

/**
 * 部位编号：声明了 parts 就在道具四周依次点亮 1..N。
 *
 * 有真实尖端（§6.3 的 alpha 凸包顶点）时按尖端放；没有时退回圆周均分——
 * 后者在证据里一定是 parts-degraded，不算 parts 已兑现。
 * 出现节奏跟着本幕时长推进，不抢主体入场的前半段，也保证最后一个编号在收尾前有停留时间。
 */
const PartBadges: React.FC<{
  count: number;
  frame: number;
  duration: number;
  accent: string;
  tips?: Array<{ x: number; y: number }>;
}> = ({ count, frame, duration, accent, tips }) => {
  const n = Math.max(1, Math.min(10, Math.round(Number(count) || 1)));
  const start = duration * 0.1;
  const end = duration * 0.62;
  const realTips = tips && tips.length === n ? tips : null;
  return (
    <g>
      {Array.from({ length: n }, (_, i) => {
        const at = n === 1 ? start : start + ((end - start) * i) / (n - 1);
        const k = Math.max(0, Math.min(1, (frame - at) / 8));
        if (k <= 0.001) return null;
        const angle = -Math.PI / 2 + (i * Math.PI * 2) / n;
        const radius = n <= 3 ? 44 : 56;
        const tip = realTips ? realTips[i] : null;
        const x = tip ? (tip.x - 0.5) * PROP_BOX : Math.cos(angle) * radius;
        const y = tip ? (tip.y - 0.5) * PROP_BOX : Math.sin(angle) * radius;
        return (
          <g key={i} transform={"translate(" + x + " " + y + ") scale(" + k + ")"}>
            <circle r={15} fill={accent} stroke="#ffffff" strokeWidth={4} />
            <text
              x={0}
              y={6}
              textAnchor="middle"
              fontSize={19}
              fontWeight={900}
              fill="#ffffff"
              fontFamily='"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif'
            >
              {i + 1}
            </text>
          </g>
        );
      })}
    </g>
  );
};

/** 从装配期的 art 直接取 glyph：state 的内页/内容物没有独立的 props 条目 */
const glyphFromArt = (id: string, label: string, art: any): ScenePropGlyph | null => {
  if (!art) return null;
  return {
    id,
    label: label || id,
    size: PROP_BOX,
    canvas: art.canvas,
    fill: art.fill,
    anchorX: art.anchorX,
    anchorY: art.anchorY,
    markup: art.markup,
    source: art.source,
  } as ScenePropGlyph;
};

/**
 * 状态切换时刻：stateFrom 是"从第几句旁白开始"，与 TTS 的句起点对齐。
 * 没有时间戳时取幕中偏前的位置——切换要让孩子看见，不能一开场就是终态。
 */
const propStateFrameOf = (scene: GeneratedScene, duration: number, from?: number): number => {
  const fallback = Math.round(duration * 0.32);
  if (from === undefined) return fallback;
  const starts: number[] = [];
  (scene.subtitlePages || []).forEach((page) => {
    const tokens = page.tokens || [];
    const tokenStarts = page.starts || [];
    tokens.forEach((token, i) => {
      if (i === 0 || /[。！？!?；;]/.test(tokens[i - 1] || "")) starts.push(tokenStarts[i] || 0);
    });
  });
  if (!starts.length) return fallback;
  return starts[Math.max(0, Math.min(starts.length - 1, Math.round(from)))];
};

const propStateProgress = (
  scene: GeneratedScene,
  duration: number,
  frame: number,
  declared: { state?: { from?: number } } | undefined,
): number => {
  if (!declared || !declared.state) return 1;
  const start = propStateFrameOf(scene, duration, declared.state.from);
  return Math.max(0, Math.min(1, (frame - start) / 16));
};

/**
 * 道具的唯一画法：几何 + 状态 + 部位编号。
 *
 * 舞台只决定"摆在哪"，不决定"画成什么"。徽章/矢量演出幕以前直接调
 * PropArt，丢掉 state——「切成四份」的苹果在递接弧线上一直是完整的。
 * 现在所有舞台都从这里画，声明过的状态只有这一条路径兑现。
 */
const PropGlyphNode: React.FC<{
  scene: GeneratedScene;
  id: string;
  label?: string;
  frame: number;
  duration: number;
  accent: string;
}> = ({ scene, id, label, frame, duration, accent }) => {
  const declared = (scene.props || []).find((item) => item.id === id);
  const baseGlyph = propGlyphOf(scene, id, label);
  const st = declared ? declared.state : undefined;
  const p = propStateProgress(scene, duration, frame, declared as any);
  let body: React.ReactNode = <PropArt glyph={baseGlyph} frame={frame} />;
  if (st && st.kind === "split") {
    const center = declared && declared.usage ? declared.usage.contentCenter : undefined;
    const cx = center ? (center.x - 0.5) * PROP_BOX : 0;
    const cy = center ? (center.y - 0.5) * PROP_BOX : 0;
    const pieces = Math.max(2, Math.min(8, Math.round(st.pieces) || 2));
    const clipId = "prop-split-" + scene.id + "-" + id;
    body = (
      <g>
        <defs>
          {Array.from({ length: pieces }, (_, i) => {
            const a0 = (i / pieces) * Math.PI * 2 - Math.PI / 2;
            const a1 = ((i + 1) / pieces) * Math.PI * 2 - Math.PI / 2;
            const r = 260;
            const x0 = cx + Math.cos(a0) * r;
            const y0 = cy + Math.sin(a0) * r;
            const x1 = cx + Math.cos(a1) * r;
            const y1 = cy + Math.sin(a1) * r;
            const d =
              "M " + cx + " " + cy + " L " + x0 + " " + y0 +
              " A " + r + " " + r + " 0 0 1 " + x1 + " " + y1 + " Z";
            return (
              <clipPath key={i} id={clipId + "-" + i}>
                <path d={d} />
              </clipPath>
            );
          })}
        </defs>
        {Array.from({ length: pieces }, (_, i) => {
          const aMid = ((i + 0.5) / pieces) * Math.PI * 2 - Math.PI / 2;
          const dx = Math.cos(aMid) * p * 18;
          const dy = Math.sin(aMid) * p * 18;
          return (
            <g key={i} transform={"translate(" + dx + " " + dy + ")"}>
              <g clipPath={"url(#" + clipId + "-" + i + ")"}>
                <PropArt glyph={baseGlyph} frame={frame} />
              </g>
            </g>
          );
        })}
      </g>
    );
  } else if (st && st.kind === "open") {
    const showsGlyph =
      declared && declared.stateArt && declared.stateArt.shows
        ? glyphFromArt(String(st.shows), String(st.shows), declared.stateArt.shows)
        : null;
    body = (
      <g>
        <g opacity={0.5}>
          <PropArt glyph={baseGlyph} frame={frame} />
        </g>
        <g opacity={p}>
          <rect x={-58} y={-64} width={116} height={96} rx={12} fill="#fffdf4" stroke={accent} strokeWidth={3} />
          <text x={0} y={-42} textAnchor="middle" fontSize={16} fontWeight={900} fill={accent}>
            {String(st.shows).slice(0, 6)}
          </text>
          {showsGlyph ? (
            <g transform="translate(0 24) scale(0.42)">
              <PropArt glyph={showsGlyph} frame={frame} />
            </g>
          ) : null}
        </g>
      </g>
    );
  } else if (st && (st.kind === "empty" || st.kind === "full")) {
    const slots = declared && declared.usage && declared.usage.slots ? declared.usage.slots : [];
    const contentsGlyph =
      st.kind === "full"
        ? declared && declared.stateArt && declared.stateArt.contents
          ? glyphFromArt(String(st.contents), String(st.contents), declared.stateArt.contents)
          : propGlyphOf(scene, String(st.contents).toLowerCase(), String(st.contents))
        : null;
    body = (
      <g>
        <PropArt glyph={baseGlyph} frame={frame} />
        {st.kind === "full" && contentsGlyph
          ? slots.map((slot, i) => (
              <g
                key={i}
                opacity={p}
                transform={
                  "translate(" + ((slot.x - 0.5) * PROP_BOX) + " " + ((slot.y - 0.5) * PROP_BOX) + ")"
                }
              >
                <g transform="scale(0.3)">
                  <PropArt glyph={contentsGlyph} frame={frame} />
                </g>
              </g>
            ))
          : null}
      </g>
    );
  }
  return (
    <g>
      {body}
      {declared && declared.parts ? (
        <PartBadges
          count={declared.parts}
          tips={declared.usage ? declared.usage.tips : undefined}
          frame={frame}
          duration={duration}
          accent={accent}
        />
      ) : null}
    </g>
  );
};

/**
 * 矢量角色：优先用素材库的动物 SVG（32x32 viewBox 的精细 path，放大不失真），
 * 用纯代码驱动动画——入场弹性、呼吸起伏、身体前倾、手臂递出/接过/挥手。
 * 交互幕要同时出现两个不同角色，characterAssetSrc 每幕只解析一个主角，
 * 装配层下发各自的 assetSrc（库→生成→显式占位）；旧任务没有 assetSrc 时
 * 才保留原来的矢量/emoji 兼容路径。
 */
const ActorFigure: React.FC<{
  actor: InteractionActorView;
  frame: number;
  facing: 1 | -1;
  gesture: "offer" | "receive" | "wave" | "idle";
  accent: string;
  /** 群像时整体缩小；单人幕缺省 1，与改动前逐像素一致 */
  sizeScale?: number;
}> = ({ actor, frame, facing, gesture, accent, sizeScale = 1 }) => {
  const hasVector = !!actor.assetSrc || VECTOR_ANIMAL_IDS.indexOf(actor.id) >= 0;
  /**
   * 字形按"是谁"解析，不再兜底狼：演员表里的妈妈/老师/小朋友没有动物 id，
   * 旧实现一律画 \u{1F43A}，QA 连续两轮判"人物画成动物"。动物走 id 表，
   * 查不到按 label 查名词词典；两者都查不到画首字徽章——宁可画"明"，
   * 也不能把一个孩子画成狼。
   */
  const animalEmoji = ANIMAL_EMOJI_MAP[actor.id];
  const emoji = animalEmoji || lookupEmoji(actor.label);
  const hasHumanoidArms =
    ["bear", "monkey", "cat", "dog", "fox", "wolf", "panda", "mouse"].indexOf(actor.id) >= 0 ||
    (!animalEmoji && !!emoji);
  // 入场弹性：每幕开头角色从小到大弹入
  const enter = spring({ frame, fps: 30, config: { damping: 13, stiffness: 140 } });
  const scale = (0.55 + enter * 0.45) * sizeScale;
  // 呼吸起伏
  const bob = Math.sin(frame / 14) * 7;
  // 身体前倾：递出时向前探身，挥手时轻微摇摆
  const lean =
    gesture === "offer"
      ? interpolate(Math.sin(frame / 9), [-1, 1], [-9, 7])
      : gesture === "wave"
        ? interpolate(Math.sin(frame / 8), [-1, 1], [-6, 6])
        : 0;
  // 手臂摆动：代码绘制的手臂随手势摆动
  const armAngle =
    gesture === "offer"
      ? interpolate(Math.sin(frame / 9 + 0.7), [-1, 1], [-24, 18])
      : gesture === "receive"
        ? interpolate(Math.sin(frame / 11 + 1), [-1, 1], [-14, 20])
        : gesture === "wave"
          ? interpolate(Math.sin(frame / 5), [-1, 1], [-40, 32])
          : 0;
  const isStar = actor.id === "starfish" || /海星/.test(actor.label);
  const isShellActor = actor.id === "shell" || /贝壳|扇贝/.test(actor.label);
  const walkX = Math.sin(frame / 38) * 70;
  const limb = [0,1,2,3,4].map((k) => Math.sin(frame / 5 + k * 1.256) * 16);
  return (
    <div style={{ position: "absolute", display: "flex", flexDirection: "column", alignItems: "center", transform: "translateX(" + walkX + "px) scale(" + scale + ")" }}>
      <div style={{ position: "relative", transform: "translateY(" + (bob - Math.abs(Math.sin(frame / 6)) * 14) + "px) rotate(" + (lean + Math.sin(frame / 6) * 4) * facing + "deg)" }}>
        {isShellActor ? (
          <svg width="360" height="360" viewBox="0 0 200 200" style={{ filter: "drop-shadow(0 22px 18px rgba(0,0,0,0.25))" }}>
            <path d="M100 168 L28 108 Q12 62 52 38 Q72 14 100 24 Q128 14 148 38 Q188 62 172 108 Z" fill="#ffb6c9" stroke="#d96c8a" strokeWidth="5" strokeLinejoin="round" />
            {[38,62,84,100,116,138,162].map((x,k)=>(<path key={k} d={"M100 164 L"+x+" "+(k===3?28:44)} stroke="#e58aa5" strokeWidth="5" strokeLinecap="round" fill="none" />))}
            <rect x="78" y="158" width="44" height="18" rx="8" fill="#d96c8a" />
            <circle cx="88" cy="122" r="5" fill="#333" /><circle cx="112" cy="122" r="5" fill="#333" />
            <path d="M89 134 Q100 142 111 134" fill="none" stroke="#333" strokeWidth="4" strokeLinecap="round" />
          </svg>
        ) : isStar ? (
          <svg width="360" height="360" viewBox="0 0 200 200" style={{ filter: "drop-shadow(0 22px 18px rgba(0,0,0,0.25))" }}>
            {limb.map((a, k) => (<g key={k} transform={"rotate(" + (k * 72 + a) + " 100 100)"}><path d="M100 112 L72 52 Q100 2 128 52 Z" fill="#ff8c42" stroke="#e56b1f" strokeWidth="5" strokeLinejoin="round" /><circle cx="100" cy="46" r="6" fill="#ffd9a8" /><circle cx="100" cy="70" r="5" fill="#ffd9a8" /></g>))}
            <circle cx="100" cy="100" r="30" fill="#ff8c42" />
            <circle cx="88" cy="94" r="5" fill="#333" /><circle cx="112" cy="94" r="5" fill="#333" />
            <path d="M88 108 Q100 118 112 108" fill="none" stroke="#333" strokeWidth="4" strokeLinecap="round" />
          </svg>
        ) : (<>
        <div
          style={{
            width: 320,
            height: 320,
            borderRadius: "50%",
            background: "rgba(255,255,255,0.95)",
            border: "8px solid " + accent,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 22px 40px rgba(0,0,0,0.16)",
            position: "relative",
            overflow: "hidden",
          }}
        >
          {hasVector ? (
            <Img
              src={actor.assetSrc?.startsWith("data:") ? actor.assetSrc : staticFile(actor.assetSrc || "assets/vector/animals/" + actor.id + ".svg")}
              style={{ width: 288, height: 288, objectFit: "contain", transform: "scaleX(" + facing + ")" }}
            />
          ) : emoji ? (
            <span
              style={{
                fontSize: 194,
                lineHeight: 1,
                fontFamily: '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif',
                transform: "scaleX(" + facing + ")",
              }}
            >
              {emoji}
            </span>
          ) : (
            <span
              style={{
                width: 240,
                height: 240,
                borderRadius: "50%",
                background: accent,
                color: "#fff",
                fontSize: 120,
                fontWeight: 900,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {actor.label.slice(0, 1)}
            </span>
          )}
        </div>
        </>)}
        {gesture !== "idle" && hasHumanoidArms ? (
          <div
            style={{
              position: "absolute",
              right: facing > 0 ? -40 : "auto",
              left: facing < 0 ? -40 : "auto",
              bottom: 26,
              width: 96,
              height: 96,
              transform: "rotate(" + armAngle * facing + "deg)",
              transformOrigin: "bottom center",
            }}
          >
            <svg width="96" height="96" viewBox="0 0 96 96" style={{ overflow: "visible" }}>
              <path d="M48 94 L48 42" stroke={accent} strokeWidth="24" strokeLinecap="round" />
              <circle cx="48" cy="34" r="22" fill="#F6C9A0" stroke={accent} strokeWidth="5" />
            </svg>
          </div>
        ) : null}
      </div>
      <div
        style={{
          marginTop: 20,
          padding: "10px 30px",
          borderRadius: 999,
          background: accent,
          color: "#fff",
          fontSize: 40,
          fontWeight: 900,
          whiteSpace: "nowrap",
        }}
      >
        {actor.label}
      </div>
    </div>
  );
};

/** 矢量演员舞台：没有程序化骨架的动物也用自己的真实 SVG 演出，不借用小熊骨架。 */
const VectorPerformanceStage: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const frame = useLocalFrame();
  const vp = scene.interaction!.vectorPerformance!;
  const actor = scene.interaction!.actors.find((item) => item.id === vp.actorId) || scene.interaction!.actors[0];
  const accent = scene.accentColor || "#4d96ff";
  const total = vp.steps.reduce((sum, step) => sum + step.durationFrames, 0) || duration;
  const scaled = (frame / Math.max(1, duration)) * total;
  let cursor = 0;
  let stepIndex = 0;
  for (let i = 0; i < vp.steps.length; i += 1) {
    if (scaled < cursor + vp.steps[i].durationFrames || i === vp.steps.length - 1) {
      stepIndex = i;
      break;
    }
    cursor += vp.steps[i].durationFrames;
  }
  const step = vp.steps[stepIndex];
  const local = Math.max(0, scaled - cursor);
  const progress = interpolate(local, [0, Math.max(1, step.durationFrames)], [0, 1], { extrapolateRight: "clamp" });
  const moving = step.motion === "walk" || step.motion === "enter";
  /**
   * 群像：同一形象的 N 个演员（契约 actors[].count>1）。槽位复用
   * stage/count-layout 的参数，主角色（索引 0）仍是气泡/道具/轨迹的锚点。
   * 人数越多整体越小，出发与到达都按"整队宽度"收进画面。
   */
  const ensembleCount = Math.max(1, Math.min(4, Math.round(Number(vp.ensembleCount) || 1)));
  const ensembleLayout = countLayout(ensembleCount);
  const memberScale = ensembleCount >= 4 ? 0.6 : ensembleCount >= 2 ? 0.76 : 1;
  const memberStep = 340 * memberScale;
  const groupSpan = (ensembleCount - 1) * memberStep;
  const offsets = ensembleLayout.slots.map((slot) => (slot.x - ensembleLayout.slots[0].x) * groupSpan);
  const x = moving ? 300 + progress * Math.max(0, 900 - groupSpan) : 770;
  const groupCenter = x + (offsets[0] + offsets[offsets.length - 1]) / 2;
  const bob = Math.sin(frame / (moving ? 6 : 14)) * (moving ? 5 : 7);
  const tilt = step.motion === "sit" ? -5 : step.motion === "cheer" ? Math.sin(frame / 7) * 3 : 0;
  // 气泡只属于旁白里被引用的那一句：有时间轴时按真实起止显示，
  // 没有时间轴（旧任务）才回退到 speechAt → 幕末的旧行为。
  const bubbleWindow = speechWindowFor(scene, duration, vp.speech);
  const speaking =
    !!vp.speech &&
    (bubbleWindow.kind === "timed"
      ? speechBubbleVisibleAt(bubbleWindow, frame)
      : vp.speechAt === undefined || scaled >= total * vp.speechAt);
  const gesture = step.motion === "point" || step.motion === "wave" || step.motion === "cheer"
    ? "wave"
    : step.motion === "hold"
      ? "receive"
      : "idle";
  const propId = vp.propId;
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      <SceneBackdrop scene={scene} frame={frame} />
      {moving ? (
        <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
          <path d="M270 782 C420 754 560 812 710 780 S1040 754 1190 782" fill="none" stroke="#D7EFE2" strokeWidth="18" strokeLinecap="round" opacity="0.9" />
          <path d="M250 801 C410 773 570 831 730 799" fill="none" stroke="#FFFFFF" strokeWidth="7" strokeLinecap="round" opacity="0.8" />
          {[0, 1, 2].map((i) => (
            <path key={i} d={"M " + (x - 205 - i * 28) + " " + (590 + i * 34) + " l -52 0"} stroke={accent} strokeWidth="8" strokeLinecap="round" opacity={0.42 - i * 0.08} />
          ))}
        </svg>
      ) : null}
      {offsets.map((offset, i) => (
        <div
          key={"ensemble-" + i}
          style={{ position: "absolute", left: x + offset, top: 390 + bob, transform: "rotate(" + tilt + "deg)" }}
        >
          <ActorFigure
            actor={actor}
            frame={Math.max(0, frame - i * 5)}
            facing={1}
            gesture={gesture}
            accent={accent}
            sizeScale={memberScale}
          />
        </div>
      ))}
      {propId ? (
        <>
          <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
            <path d={"M " + (x + 190) + " 620 Q 1180 530 1320 610"} fill="none" stroke={accent} strokeWidth="7" strokeDasharray="14 16" opacity="0.55" />
            <path d="M1294 586 L1322 610 L1292 634" fill="none" stroke={accent} strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div style={{ position: "absolute", left: 1280, top: 490 }}>
            <svg width="260" height="260" viewBox="-80 -80 160 160" style={{ overflow: "visible", filter: "drop-shadow(0 14px 16px rgba(0,0,0,0.2))" }}>
              <PropGlyphNode scene={scene} id={propId} frame={frame} duration={duration} accent={accent} />
            </svg>
            <div style={{ textAlign: "center", fontSize: 34, fontWeight: 900, color: accent }}>{propLabelOf(scene, propId)}</div>
          </div>
        </>
      ) : null}
      {speaking ? <SpeechBubble text={vp.speech || ""} side="left" accent={accent} frame={frame} /> : null}
      {step.motion === "cheer" || step.motion === "wave" ? (
        <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
          {[0, 1, 2].map((i) => {
            const cx = groupCenter + 170 + i * 58;
            const cy = 330 - Math.sin(frame / 8 + i) * 22;
            return <path key={i} d={"M " + cx + " " + (cy - 18) + " v 36 M " + (cx - 18) + " " + cy + " h 36"} stroke="#FFD666" strokeWidth="8" strokeLinecap="round" />;
          })}
        </svg>
      ) : null}
    </AbsoluteFill>
  );
};

/** 说话气泡：挂在说话者头顶，尾巴朝向听者。几何常量同时供名条避让估算使用。 */
const SPEECH_BUBBLE_TOP = 120;
const SPEECH_BUBBLE_EDGE = 380;
const SPEECH_BUBBLE_MAX_WIDTH = 620;
const SPEECH_BUBBLE_FONT = 46;
const SPEECH_BUBBLE_PAD_X = 40;
const SPEECH_BUBBLE_PAD_Y = 26;
const SPEECH_BUBBLE_BORDER = 6;
const SPEECH_BUBBLE_TAIL = 30;

const SpeechBubble: React.FC<{ text: string; side: "left" | "right"; accent: string; frame: number }> = ({
  text,
  side,
  accent,
  frame,
}) => {
  const pop = spring({ frame, fps: 30, config: { damping: 12, stiffness: 160 } });
  return (
    <div
      style={{
        position: "absolute",
        top: SPEECH_BUBBLE_TOP,
        left: side === "left" ? SPEECH_BUBBLE_EDGE : "auto",
        right: side === "right" ? SPEECH_BUBBLE_EDGE : "auto",
        transform: "scale(" + pop + ")",
        transformOrigin: side === "left" ? "bottom left" : "bottom right",
        maxWidth: SPEECH_BUBBLE_MAX_WIDTH,
        padding: "26px 40px",
        borderRadius: 36,
        background: "#fff",
        border: "6px solid " + accent,
        boxShadow: "0 18px 34px rgba(0,0,0,0.14)",
        fontSize: 46,
        fontWeight: 900,
        color: "#12303a",
        textAlign: "center",
        lineHeight: 1.35,
      }}
    >
      {text}
      <div
        style={{
          position: "absolute",
          bottom: -30,
          left: side === "left" ? 70 : "auto",
          right: side === "right" ? 70 : "auto",
          width: 0,
          height: 0,
          borderLeft: "24px solid transparent",
          borderRight: "24px solid transparent",
          borderTop: "30px solid " + accent,
        }}
      />
    </div>
  );
};

/** 说话气泡放在哪一侧：指认幕/双人幕放左，其余放右（绘制与避让共用同一判断） */
function speechBubbleSide(puppet: { motion: string; partner?: unknown }): "left" | "right" {
  return puppet.motion === "point" || puppet.partner ? "left" : "right";
}

/**
 * 估算气泡占据的屏幕矩形（含边框与尾巴）。
 *
 * 只给名条避让用：气泡的实际宽高由浏览器排版决定，这里按字符宽度估一个
 * 偏保守的上界——名条宁可多让一点，也不要压着字。几何常量与 SpeechBubble
 * 共用，避免"画在一处、量在另一处"。
 */
function estimateSpeechBubbleRect(text: string, side: "left" | "right") {
  let em = 0;
  for (const ch of text) {
    if (ch === "·" || ch === " ") em += 0.5;
    else em += (ch.codePointAt(0) || 0) > 0x2e7f ? 1 : 0.56;
  }
  const maxLine = Math.max(
    1,
    Math.floor((SPEECH_BUBBLE_MAX_WIDTH - 2 * SPEECH_BUBBLE_PAD_X) / SPEECH_BUBBLE_FONT),
  );
  const lines = Math.max(1, Math.ceil(em / maxLine));
  const contentWidth = Math.min(SPEECH_BUBBLE_MAX_WIDTH, em * SPEECH_BUBBLE_FONT);
  const width = contentWidth + 2 * SPEECH_BUBBLE_PAD_X + 2 * SPEECH_BUBBLE_BORDER;
  const height =
    2 * SPEECH_BUBBLE_PAD_Y + lines * SPEECH_BUBBLE_FONT * 1.35 + 2 * SPEECH_BUBBLE_BORDER + SPEECH_BUBBLE_TAIL;
  const x = side === "left" ? SPEECH_BUBBLE_EDGE : 1920 - SPEECH_BUBBLE_EDGE - width;
  return { x, y: SPEECH_BUBBLE_TOP, width, height };
}

/**
 * 按角色关系演出画面：把"谁对谁做什么"变成确定性的摆位与动作。
 * 这是画面与台词匹配的关键——不再只是"角色居中 + 道具两侧"。
 */
/**
 * 背景：任何"有人物"的幕都站在同一处场地里。
 *
 * 二维演员（Puppet2D）和三维舞台（ThreeActionStage）各自持有自己的相机——
 * 它们要用同一条投影画角色，所以相机不能从这里往下传。剩下两种舞台
 * （双人徽章、巨图特写）此前仍画旧 habitat 屏保，同一节课因此出现三种背景：
 * 只有全身木偶幕站在公园里，双人幕和特写幕站在"另一片草地"。
 *
 * 这里给它们补上同一个世界。景别固定 wide：这两种舞台本身是"特写/半身"的
 * 构图，背景要是也跟着推近，就只剩一堵围栏了。
 */
const SceneBackdrop: React.FC<{ scene: GeneratedScene; frame: number }> = ({ scene, frame }) => {
  if (scene.background || scene.visualAssets?.backgroundProvider === "generated" || scene.visualAssets?.backgroundProvider === "svgFallback") return <SceneBackground scene={scene} />;
  if ((scene.backgroundStyle || "environment") !== "environment") return null;
  const rain = /下雨|雨滴|雨水|雨声|\brain(?:ing|y)?\b/i.test(
    (scene.narration || "") + " " + (scene.visualDescription || ""),
  );
  // WorldLayer 的晴空配方带太阳，会整层盖住 SceneBackground 的雨天。
  // 雨幕改走同一套冷色雨天背景，角色仍由上层舞台绘制。
  if (rain) return <SceneBackground scene={scene} />;
  const world = normalizeWorld(scene.world);
  if (!world) return null;
  return <WorldLayer world={world} camera={cameraForWorld(world, "wide")} frame={frame} />;
};

const ActionStage: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const frame = useLocalFrame();
  const it = scene.interaction!;
  const accent = scene.accentColor || "#4d96ff";
  const actors = it.actors || [];
  const giver = actors.find((a) => a.role === "giver") || actors[0];
  const receiver = actors.find((a) => a.role === "receiver") || actors[1];
  const speaker = actors.find((a) => a.role === "speaker") || actors[0];
  const helperA = actors[0];
  const helperB = actors[1];
  // 气泡时间窗与字幕同一时间轴：引言结束于它所在那一屏的收尾，不再挂到整幕。
  const bubbleWindow = speechWindowFor(scene, duration, it.speech);
  // 逐句焦点：这一幕讲到谁，谁亮起。匹配只认本幕演员 label / 道具名（精确相等），
  // 不猜别名；没有 beats 的旧分镜不强调，保持旧画面。
  const focusCue = beatFocusAt(scene.choreography?.beats, frame);
  const focusEnv = focusEnvelope(focusCue, frame);
  const focused = (label?: string): boolean => {
    const text = String(label ?? "").trim();
    return !!focusCue && text.length > 0 && focusCue.focus === text;
  };
  const emphasis = (label?: string) =>
    focused(label)
      ? {
          transform: "scale(" + (1 + focusEnv.pop).toFixed(4) + ")",
          transformOrigin: "50% 100%",
          filter: "drop-shadow(0 0 " + Math.round(10 + 8 * focusEnv.glow) + "px " + accent + "AA)",
        }
      : undefined;

  /**
   * 2D 降级：三维舞台不可用时（three 依赖缺失、VIDEO_3D_STAGE=off、动作未登记）
   * 仍然要演出滑梯和拍球，否则这两个新动词会一路走到最后的 return null，
   * 整幕只剩背景和字幕。降级版只保留"位移 + 节奏"这两个孩子能看懂的信息，
   * 不假装有接触——接触是 3D 分支的职责。
   */
  if (it.verb === "slide" && helperA) {
    const t = interpolate(frame, [0, duration * 0.86], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const travel = Math.pow(t, 1.5);
    const x = 300 + travel * 980;
    const y = 250 + travel * 470;
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <svg width={1920} height={1080} viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
          <polygon points="250,210 1740,900 1740,986 250,296" fill="#ffb347" stroke="#e08b2f" strokeWidth={7} />
          <polygon points="250,210 1740,900 1740,930 250,240" fill="#ffd08a" opacity={0.7} />
          <rect x="120" y="180" width="150" height="18" rx="9" fill="#cf9a63" />
          <rect x="120" y="180" width="18" height={760} fill="#cf9a63" />
          <rect x="252" y="180" width="18" height="760" fill="#cf9a63" />
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x="128" y={300 + i * 170} width="132" height="16" rx="8" fill="#cf9a63" />
          ))}
        </svg>
        <div style={{ position: "absolute", left: x, top: y, transform: "rotate(24deg)" }}>
          <ActorFigure actor={helperA} frame={frame} facing={1} gesture="wave" accent={accent} />
        </div>
      </AbsoluteFill>
    );
  }

  if (it.verb === "dribble" && helperA) {
    // 与 3D 分支同一套节奏：周期边界是球落地，熊掌在最高点搭上球顶
    const period = 18;
    const phase = (frame % period) / period;
    const lift = Math.abs(Math.sin(Math.PI * phase));
    const ballX = 1240;
    const ballY = 800 - lift * 300;
    const squash = 1 - 0.12 * Math.max(0, 1 - lift * 4);
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <div style={{ position: "absolute", left: 380, top: 430 }}>
          <ActorFigure actor={helperA} frame={frame} facing={1} gesture="offer" accent={accent} />
        </div>
        <svg width={1920} height={1080} viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
          <ellipse cx={ballX} cy="905" rx={120 - lift * 50} ry={26 - lift * 10} fill="#1b2a33" opacity={0.16} />
          <g transform={"translate(" + ballX + " " + ballY + ") scale(" + (1 / squash).toFixed(3) + " " + squash.toFixed(3) + ")"}>
            <circle cx="0" cy="0" r="86" fill="#ef5f58" stroke="#c8443e" strokeWidth={6} />
            <path d="M -86 0 A 86 86 0 0 1 86 0" fill="none" stroke={accent} strokeWidth={14} opacity={0.85} />
            <path d="M 0 -86 A 86 86 0 0 1 0 86" fill="none" stroke={accent} strokeWidth={14} opacity={0.85} />
          </g>
        </svg>
      </AbsoluteFill>
    );
  }

  // 递给：左角色把道具沿弧线送到右角色手边
  if (it.verb === "handover" && giver && receiver) {
    const t = interpolate(frame, [duration * 0.18, duration * 0.72], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });
    const ease = 1 - Math.pow(1 - t, 3);
    const propX = 640 + ease * 560;
    const propY = 590 - Math.sin(ease * Math.PI) * 96;
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <div style={{ position: "absolute", left: 300, top: 430, ...emphasis(giver.label) }}><ActorFigure actor={giver} frame={frame} facing={1} gesture="offer" accent={accent} /></div>
        <div style={{ position: "absolute", left: 1300, top: 430, ...emphasis(receiver.label) }}><ActorFigure actor={receiver} frame={frame} facing={-1} gesture="receive" accent={accent} /></div>
        {it.propId ? (
          <>
            <svg width={1920} height={1080} viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0 }}>
              <path
                d={"M 660 620 Q 960 440 1260 620"}
                fill="none"
                stroke={accent}
                strokeWidth={9}
                strokeDasharray="18 20"
                opacity={0.5}
              />
              <path d={"M 1240 596 L 1270 620 L 1240 644"} fill="none" stroke={accent} strokeWidth={12} strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div style={{ position: "absolute", left: propX - 90, top: propY - 90, ...emphasis(it.propId ? propLabelOf(scene, it.propId) : undefined) }}>
              <svg width={180} height={180} viewBox="-80 -80 160 160" style={{ overflow: "visible", filter: "drop-shadow(0 14px 16px rgba(0,0,0,0.2))" }}>
                <PropGlyphNode scene={scene} id={it.propId} frame={frame} duration={duration} accent={accent} />
              </svg>
            </div>
          </>
        ) : null}
        {it.speech && speechBubbleVisibleAt(bubbleWindow, frame) ? <SpeechBubble text={it.speech} side="right" accent={accent} frame={frame} /> : null}
      </AbsoluteFill>
    );
  }

  // 一起抬：两个角色并排，合力把道具抬起来（道具在中间上下起伏 + 闪光）
  if (it.verb === "lift-together" && helperA && helperB) {
    const lift = Math.sin(frame / 12) * 18;
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <div style={{ position: "absolute", left: 260, top: 470, ...emphasis(helperA.label) }}><ActorFigure actor={helperA} frame={frame} facing={1} gesture="wave" accent={accent} /></div>
        <div style={{ position: "absolute", left: 1360, top: 470, ...emphasis(helperB.label) }}><ActorFigure actor={helperB} frame={frame} facing={-1} gesture="wave" accent={accent} /></div>
        {it.propId ? (
          <div style={{ position: "absolute", left: 810, top: 540 + lift, ...emphasis(propLabelOf(scene, it.propId)) }}>
            <svg width={300} height={300} viewBox="-80 -80 160 160" style={{ overflow: "visible", filter: "drop-shadow(0 18px 20px rgba(0,0,0,0.2))" }}>
              <PropGlyphNode scene={scene} id={it.propId} frame={frame} duration={duration} accent={accent} />
            </svg>
          </div>
        ) : null}
      </AbsoluteFill>
    );
  }

  // 说话：说话者一侧 + 气泡；第二个角色作为听话对象
  if (it.verb === "speak" && speaker) {
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <div style={{ position: "absolute", left: 1180, top: 430, ...emphasis(speaker.label) }}><ActorFigure actor={speaker} frame={frame} facing={-1} gesture="wave" accent={accent} /></div>
        {actors[1] ? (
          <div style={{ position: "absolute", left: 300, top: 470, ...emphasis(actors[1].label) }}><ActorFigure actor={actors[1]} frame={frame} facing={1} gesture="idle" accent={accent} /></div>
        ) : null}
        {/* 说话者站在右侧，气泡必须挂在同一侧，否则看起来像左边角色在说 */}
        {it.speech && speechBubbleVisibleAt(bubbleWindow, frame) ? <SpeechBubble text={it.speech} side="right" accent={accent} frame={frame} /> : null}
      </AbsoluteFill>
    );
  }

  // 指认 / 手持：单角色 + 道具，箭头从角色指向道具
  if ((it.verb === "point" || it.verb === "hold") && helperA) {
    return (
      <AbsoluteFill style={{ overflow: "hidden" }}>
        <SceneBackdrop scene={scene} frame={frame} />
        <div style={{ position: "absolute", left: 360, top: 430, ...emphasis(helperA.label) }}><ActorFigure actor={helperA} frame={frame} facing={1} gesture={it.verb === "point" ? "wave" : "receive"} accent={accent} /></div>
        {it.propId ? (
          <div style={{ position: "absolute", left: 1300, top: 480, ...emphasis(propLabelOf(scene, it.propId)) }}>
            <svg width={260} height={260} viewBox="-80 -80 160 160" style={{ overflow: "visible", filter: "drop-shadow(0 14px 16px rgba(0,0,0,0.2))" }}>
              <PropGlyphNode scene={scene} id={it.propId} frame={frame} duration={duration} accent={accent} />
            </svg>
            <div style={{ textAlign: "center", fontSize: 34, fontWeight: 900, color: accent }}>{propLabelOf(scene, it.propId)}</div>
          </div>
        ) : null}
        {it.speech && speechBubbleVisibleAt(bubbleWindow, frame) ? <SpeechBubble text={it.speech} side="left" accent={accent} frame={frame} /> : null}
      </AbsoluteFill>
    );
  }

  return null;
};

const TopicVisual: React.FC<{ scene: GeneratedScene }> = ({ scene }) => {
  const frame = useLocalFrame();
  const pulse = interpolate(Math.sin(frame / 10), [-1, 1], [0.94, 1.04]);
  const drift = scene.action === "run"
    ? interpolate(frame, [0, Math.max(90, scene.durationFrames || 180)], [-90, 80], { extrapolateRight: "clamp" })
    : 0;
  const bob = interpolate(Math.sin(frame / (scene.action === "run" ? 5 : 14)), [-1, 1], [-8, 8]);
  const roarScale = scene.action === "roar" ? interpolate(Math.sin(frame / 6), [-1, 1], [1.0, 1.045]) : 1;
  if (scene.visualAssets?.characterAssetSrc) {
    const isVector = scene.visualAssets.assetProvider === "vector" || scene.visualAssets.characterAssetSrc.endsWith(".svg");
    const boxW = isVector ? 620 : 660;
    const boxH = isVector ? 470 : 420;
    const imgW = isVector ? 460 : 640;
    const imgH = isVector ? 470 : 400;
    return (
      <div style={{ position: "relative", width: boxW, height: boxH }}>
        <Img
          src={scene.visualAssets.characterAssetSrc.startsWith("data:") ? scene.visualAssets.characterAssetSrc : staticFile(scene.visualAssets.characterAssetSrc)}
          style={{
            position: "absolute",
            left: (boxW - imgW) / 2 + drift,
            bottom: scene.action === "swim" ? 26 + bob : bob,
            width: imgW,
            height: imgH,
            objectFit: "contain",
            transform: "scale(" + roarScale + ")",
            filter: isVector
              ? "drop-shadow(0 26px 32px rgba(18, 52, 22, 0.28))"
              : "drop-shadow(0 22px 24px rgba(23, 50, 20, 0.28))",
          }}
        />
        {scene.action === "roar" ? (
          <svg width="560" height="370" viewBox="0 0 560 370" style={{ position: "absolute", inset: 0 }}>
            <g fill="none" stroke="#ffb703" strokeWidth="8" strokeLinecap="round" opacity="0.75">
              <path d="M390 120 C455 82 508 86 548 108" />
              <path d="M394 160 C462 152 514 162 552 194" />
            </g>
          </svg>
        ) : null}
      </div>
    );
  }
  const knownInlineAnimals = ["tiger", "rabbit", "monkey"];
  const animalKey = knownInlineAnimals.includes(scene.assetKey)
    ? scene.assetKey
    : knownInlineAnimals.find((key) => (scene.assetTags || []).includes(key)) || null;
  if (animalKey === "tiger") return <TigerSvg scene={scene} />;
  if (animalKey === "rabbit") return <RabbitSvg scene={scene} />;
  if (animalKey === "monkey") return <MonkeySvg scene={scene} />;
  // Non-animal topics or unconfigured animals with no emoji
  if (scene.assetKey === "topic" && scene.domain) {
    return <DomainVisual scene={scene} />;
  }
  const emoji = ANIMAL_EMOJI_MAP[scene.assetKey] || ANIMAL_EMOJI_MAP[(scene.assetTags || []).find((t) => ANIMAL_EMOJI_MAP[t]) || ""] || "";
  const orbitR = interpolate(Math.sin(frame / 14), [-1, 1], [90, 110]);
  return (
    <svg width="480" height="320" viewBox="0 0 480 320" style={{ overflow: "visible" }}>
      <rect x="26" y="10" width="428" height="300" rx="34" fill="rgba(255, 255, 255, 0.9)" />
      <circle cx="240" cy="150" r={orbitR * pulse} fill={scene.accentColor} opacity="0.12" />
      <circle cx="240" cy="150" r="72" fill={scene.accentColor} opacity="0.2" />
      {Array.from({ length: 6 }).map((_, i) => {
        const angle = (i / 6) * Math.PI * 2 + frame * 0.02;
        const rx = 110 + interpolate(Math.sin(frame / 12 + i), [-1, 1], [-8, 8]);
        const ry = 80 + interpolate(Math.cos(frame / 10 + i), [-1, 1], [-6, 6]);
        const cx = 240 + Math.cos(angle) * rx;
        const cy = 150 + Math.sin(angle) * ry;
        return <circle key={i} cx={cx} cy={cy} r={16 + (i % 3) * 4} fill={scene.accentColor} opacity={0.15 + (i % 3) * 0.08} />;
      })}
      {emoji ? (
        <text x="240" y="165" textAnchor="middle" fontSize="120" dominantBaseline="central">{emoji}</text>
      ) : (
        <text x="240" y="162" textAnchor="middle" fontSize="44" fontWeight="900" fill="#12303a">{scene.onScreenText || scene.title}</text>
      )}
    </svg>
  );
};

const SUB_OPEN = /^[（(\[【《“‘]/;
const SUB_CLOSE = /[，。！？；：、,.!?;:）)\]】》”’…—]$/;
const SUB_PUNCT = /[，。！？；：、,.!?;:）)\]】》”’…—]/;
const SUB_SENTENCE_END = /[。！？!?；;]$/;

/** UTF-16 slice 会劈开 emoji；有 Intl.Segmenter 时按用户看到的完整字形分页。 */
const splitGraphemes = (text: string): string[] => {
  const Segmenter = (Intl as any).Segmenter;
  if (!Segmenter) return Array.from(text || "");
  return Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(text || ""), (entry: any) => entry.segment);
};

/** 按标点切分旁白，保证每屏不超过 maxLines 行、每行不超过 maxChars 个完整字形。 */
const splitNarration = (text: string, maxChars: number, maxLines: number): string[] => {
  const chars = splitGraphemes(String(text || "").trim());
  const limit = maxChars * maxLines;
  const out: string[] = [];
  let from = 0;
  while (from < chars.length) {
    if (chars.length - from <= limit) {
      out.push(chars.slice(from).join(""));
      break;
    }
    let cut = -1;
    for (let i = Math.min(chars.length, from + limit); i > from + Math.floor(limit * 0.6); i--) {
      const prev = chars[i - 1];
      const next = chars[i] || "";
      if (SUB_SENTENCE_END.test(prev) && !SUB_OPEN.test(next)) {
        cut = i;
        break;
      }
    }
    const minCut = from + Math.max(1, Math.floor(limit * 0.6));
    if (cut < 0) cut = from + limit;
    // 与后端 splitSubtitlePages 同规则：避免最后一页只剩一个字。
    if (chars.length - cut < 3 && cut > minCut) {
      let adjusted = Math.max(minCut, cut - (3 - (chars.length - cut)));
      for (let i = adjusted; i > minCut; i--) {
        if (SUB_PUNCT.test(chars[i - 1])) {
          adjusted = i;
          break;
        }
      }
      cut = adjusted;
    }
    // 与后端 splitSubtitlePages 同规则：下一页不能以标点开头（回退切点可能
    // 正好落在逗号前，标点属于前一个分句，跟着本屏走）。
    while (cut < chars.length && SUB_PUNCT.test(chars[cut]) && cut - from <= limit + 2) {
      cut += 1;
    }
    out.push(chars.slice(from, cut).join(""));
    from = cut;
  }
  return out.length > 0 ? out : [""];
};

/**
 * 帧冻结：场景放完后会多留一个转场窗口让下一场把它顶走。这段时间里子组件如果
 * 继续按真实帧跑，各自的"结尾淡出"会先把内容清空——那正是切换瞬间整屏只剩
 * 标题和字幕的来源。用 context 把子组件的帧钉在收尾淡出之前，画面保持"满"。
 */
const FrameOverride = React.createContext<number | null>(null);

const useLocalFrame = (): number => {
  const frame = useCurrentFrame(); // 真实帧：本函数自己不能走 useLocalFrame，会递归
  const frozen = React.useContext(FrameOverride);
  return frozen === null ? frame : Math.min(frame, frozen);
};

/**
 * beats 解释器：当前帧落在哪一拍、拍内进度、已揭示/已讲过的主体。
 * 没有编排数据返回 null——所有消费方据此走原路径，旧分镜像素级不变。
 * 拍与拍之间有空隙时保持上一拍（焦点不闪断），场景结尾停在最后一拍的终态。
 */
const beatStateAt = (scene: GeneratedScene, frame: number) => {
  const ch = scene.choreography;
  if (!ch || !ch.beats || ch.beats.length === 0) return null;
  const beats = ch.beats;
  let idx = -1;
  for (let i = 0; i < beats.length; i += 1) {
    if (frame >= beats[i].startFrame) idx = i;
    else break;
  }
  const current = idx >= 0 ? beats[idx] : null;
  const span = current ? Math.max(1, current.endFrame - current.startFrame) : 1;
  const beatProgress = current
    ? Math.max(0, Math.min(1, (frame - current.startFrame) / span))
    : 0;
  const revealed = new Set<string>();
  const spoken: string[] = [];
  for (const b of beats) {
    if (frame >= b.startFrame) {
      for (const r of b.reveal || []) revealed.add(r);
      if (b.focus) spoken.push(b.focus);
    }
  }
  return {
    current,
    idx,
    count: beats.length,
    beatProgress,
    revealed,
    spoken,
    amplitude: ch.profile && ch.profile.amplitude ? ch.profile.amplitude : 1,
    popFrame: current ? frame - current.startFrame : 0,
  };
};

/** focus/reveal 写的可能是节点 id、label 或 subject，统一解析成节点 id */
const resolveFocusId = (
  graph: SceneGraphView | undefined,
  focus?: string,
): string | undefined => {
  if (!focus || !graph) return undefined;
  for (const n of graph.nodes) {
    if (n.id === focus || n.label === focus || n.subject === focus) return n.id;
  }
  return undefined;
};

/** 有词级时间戳时，换页提前几帧露出下一句（0.2s），给观众预读的时间 */
const SUB_PRE_ROLL = 6;
/** 两屏之间至少隔多少帧，避免相邻两句挤在同一秒里来回翻 */
const SUB_MIN_PAGE = 12;
const SUB_MAX_CHARS = 26;
const SUB_MAX_LINES = 2;

/** 把一屏文字切成"字+尾随标点"的 token，标点不单独占一拍。 */
const subtitleTokens = (text: string): string[] => {
  const out: string[] = [];
  for (const ch of splitGraphemes(text)) {
    if (out.length > 0 && SUB_CLOSE.test(ch)) out[out.length - 1] += ch;
    else if (out.length > 0 && SUB_OPEN.test(out[out.length - 1])) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
};

const tokenWidth = (token: string): number => splitGraphemes(token).length;

/**
 * 主动分成最多两行，不在中文行首丢闭标点，也不让开引号/括号孤零零落在行尾。
 * timed cue 与 fallback 共用这一套排版，换页时不会因为 browser 自动换行突然多出三行。
 */
const subtitleTokenLines = (tokens: string[], maxChars = SUB_MAX_CHARS): string[][] => {
  if (tokens.length <= maxChars) return [tokens];
  const total = tokens.reduce((sum, token) => sum + tokenWidth(token), 0);
  const target = Math.ceil(total / 2);
  let best = Math.max(1, Math.min(tokens.length - 1, target));
  let bestScore = Number.POSITIVE_INFINITY;
  // 按完整字形宽度选切点，而不是按 token 个数猜：标点会粘在前一个字上，
  // token 数接近一半时实际宽度可能已经超行。遍历全部合法切点可覆盖这种偏斜。
  for (let i = 1; i < tokens.length; i += 1) {
    const leftChars = splitGraphemes(tokens.slice(0, i).join(""));
    const rightChars = splitGraphemes(tokens.slice(i).join(""));
    if (leftChars.length > maxChars || rightChars.length > maxChars) continue;
    if (SUB_OPEN.test(leftChars[leftChars.length - 1] || "") || (tokens[i] && SUB_CLOSE.test(tokens[i]))) continue;
    const punctuationBonus = SUB_SENTENCE_END.test(leftChars[leftChars.length - 1] || "") ? -12 : 0;
    const score = Math.abs(leftChars.length - target) + punctuationBonus;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return [tokens.slice(0, best), tokens.slice(best)];
};

const compactSubtitleText = (text: string): string => splitGraphemes(text).join("").replace(/\s+/g, "");

/** 整条时间轴有一个坏页就整体回退，避免静默少词而不是完整展示旁白。 */
const validSubtitleTimeline = (scene: GeneratedScene, duration: number): boolean => {
  const pages = scene.subtitlePages;
  if (!Array.isArray(pages) || pages.length === 0) return false;
  let previousStart = -1;
  let joined = "";
  for (const page of pages) {
    if (!page || !Array.isArray(page.tokens) || !Array.isArray(page.starts) || page.tokens.length === 0) return false;
    if (page.tokens.length !== page.starts.length) return false;
    if (page.tokens.some((token) => typeof token !== "string" || !token)) return false;
    if (page.tokens.reduce((sum, token) => sum + tokenWidth(token), 0) > SUB_MAX_CHARS * SUB_MAX_LINES) return false;
    for (let i = 0; i < page.starts.length; i += 1) {
      const start = page.starts[i];
      if (!Number.isFinite(start) || start < 0 || start > duration || start < previousStart) return false;
      previousStart = start;
    }
    joined += page.tokens.join("");
  }
  return compactSubtitleText(joined) === compactSubtitleText(scene.narration || "");
};

/**
 * 气泡的时间窗：气泡是旁白"某一句话"在画面上的视图，出现与消失都要跟着它。
 *  - 有真实 TTS 词边界、且台词引用旁白原文 → timed：首字发音帧 .. 所在字幕页收尾。
 *  - 台词不在旁白里、或旧任务没有时间戳 → untimed：调用方沿用旧回退
 *    （没有引用就不冒充"这一句"；生成期另有 speech-ungrounded 反馈让模型改台词）。
 */
const speechWindowFor = (
  scene: GeneratedScene,
  duration: number,
  speech: string | undefined,
): SpeechWindow => {
  if (!speech) return { kind: "untimed" };
  if (!validSubtitleTimeline(scene, duration)) return { kind: "untimed" };
  const window = speechBubbleWindow(scene.subtitlePages, speech, duration);
  return window.kind === "ungrounded" ? { kind: "untimed" } : window;
};

/**
 * 字幕轨：按场景时长把旁白分成若干屏逐屏推进，屏内逐字跟读（karaoke）。
 *
 * 为什么不再整屏刷出：整屏一次性出现后，接下来几秒画面没有任何视觉事件，观众
 * 只能盯着不动的字。实测（measure-motion.py）字幕带"有节奏"的帧只占 0.6 次/秒，
 * 最长 5.9 秒一个字都不动；逐字点亮后是 4.5 次/秒、最长空档 1.7 秒。
 *
 * 点亮时刻有两档：
 * 1. scene.subtitlePages 存在（后端拿到 TTS 词边界）→ 按真实发音帧点亮，误差 ≤1 帧。
 * 2. 不存在 → 按屏长均分估算（每字 perPage/字数，上限 10 帧/字）。
 *    估算口径与真实语音偏中位 0.56s、最大 1.36s，只作为拿不到时间戳时的兜底。
 */
const SubtitleTrack: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const frame = useLocalFrame();
  // 有时间戳且整条文本/时序都合法才用真实的；坏页整体回退，绝不静默少词。
  const useTimed = validSubtitleTimeline(scene, duration);
  const timed = useTimed ? scene.subtitlePages! : [];
  const fallbackPages = useTimed ? [] : splitNarration(scene.narration || "", SUB_MAX_CHARS, SUB_MAX_LINES);
  const pageCount = Math.max(1, useTimed ? timed.length : fallbackPages.length);
  const perPage = Math.max(1, duration / pageCount);

  // 每屏起帧：后端下发了 displayStart 就直接用（页间插过静音时，"提前几帧露出"
  // 已经不成立）；没有就按第一个字的真实发音帧提前 SUB_PRE_ROLL 帧露出，
  // 让下一句先以暗字出现（观众能预读），也让换页不卡在"字已经念出来才出现"。
  const pageStarts: number[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    const explicit = useTimed ? timed[i].displayStart : undefined;
    if (typeof explicit === "number" && Number.isFinite(explicit) && (i === 0 || Math.round(explicit) >= pageStarts[i - 1])) {
      pageStarts.push(Math.max(0, Math.round(explicit)));
      continue;
    }
    if (i === 0) {
      pageStarts.push(0);
      continue;
    }
    const raw = useTimed ? Math.max(0, timed[i].starts[0] - SUB_PRE_ROLL) : i * perPage;
    pageStarts.push(Math.max(pageStarts[i - 1] + SUB_MIN_PAGE, raw));
  }
  let pageIndex = 0;
  for (let i = 0; i < pageCount; i += 1) if (frame >= pageStarts[i]) pageIndex = i;
  const local = frame - pageStarts[pageIndex];
  const enterRamp = interpolate(local, [0, Math.min(8, perPage * 0.3)], [0, 1], { extrapolateRight: "clamp" });
  // 换页时底板常驻、只让文字接上。底板跟着淡出会在每次换页留 1~6 帧"整屏没有字幕"，
  // 实测 33 秒里 55 帧（最长连段 9 帧）；底板不动之后观感是"上一句换成下一句"。
  const capsuleOpacity = pageIndex === 0 ? enterRamp : 1;
  const lift = pageIndex === 0 ? interpolate(local, [0, Math.min(10, perPage * 0.35)], [12, 0], { extrapolateRight: "clamp" }) : 0;
  const textOpacity = pageIndex === 0 ? 1 : interpolate(local, [0, 3], [0.6, 1], { extrapolateRight: "clamp" });
  const accent = scene.accentColor || "#4d96ff";

  const tokens = useTimed ? timed[pageIndex].tokens : subtitleTokens(fallbackPages[pageIndex] || "");
  const current = tokens.join("");
  const font = tokenWidth(current) > 20 ? 36 : 40;
  let subtitleTokenOffset = 0;
  const subtitleRows = subtitleTokenLines(tokens).map((line) => {
    const start = subtitleTokenOffset;
    subtitleTokenOffset += line.length;
    return { line, start };
  });

  // 已念到几个字：timed 直接比真实发音帧；否则按屏长均分算拍
  let spoken: number;
  if (useTimed) {
    const starts = timed[pageIndex].starts;
    spoken = 0;
    while (spoken < starts.length && frame >= starts[spoken]) spoken += 1;
  } else {
    // 按屏长铺满：每字 perPage/字数 帧。封顶 10 帧/字（3 字/秒），再慢观众会以为卡住了。
    const beat = Math.min(10, perPage / Math.max(1, tokens.length));
    spoken = Math.min(tokens.length, Math.floor(local / Math.max(1, beat)) + 1);
  }

  return (
    <div style={{ position: "absolute", left: 120, right: 120, bottom: 36, display: "flex", justifyContent: "center", zIndex: 30, pointerEvents: "none" }}>
      <div
        style={{
          maxWidth: 1180,
          width: "fit-content",
          boxSizing: "border-box",
          borderRadius: 24,
          // 底板覆盖完整两行文字，不再用顶部透明渐变；未读字也保持可读对比度。
          background: "rgba(5, 15, 23, 0.92)",
          padding: "16px 34px",
          color: "#fff",
          fontSize: font,
          lineHeight: 1.28,
          fontWeight: 800,
          textAlign: "center",
          letterSpacing: 1,
          lineBreak: "strict",
          overflowWrap: "anywhere",
          opacity: capsuleOpacity,
          transform: "translateY(" + lift + "px)",
        }}
      >
        <span style={{ opacity: textOpacity, display: "block" }}>
          {subtitleRows.map((row, rowIndex) => (
            <span key={rowIndex} style={{ display: "block", whiteSpace: "nowrap" }}>
              {row.line.map((tk, i) => {
                const tokenIndex = row.start + i;
                const isSpoken = tokenIndex < spoken;
                // 未念到的字留 86% 亮度占位：布局不跳、观众能预判句子长短，
                // 点亮时是"变亮"而不是"凭空长出一块白"。
                const isCurrent = tokenIndex === spoken - 1;
                return (
                  <span
                    key={tokenIndex}
                    style={{
                      // 当前朗读字保持白色（笔画始终可读），用下划线而非实心染色+强光晕标记；
                      // 之前的 22px 蓝色光晕会把「色/蓝」这类字糊成一团彩色圆点，看起来像 emoji。
                      // 未念到的字也要可读：QA 多次把 0.68 亮度的"预读字"判成
                      // 半透明/低对比度字幕（尤其截在换页附近）。保留 86% 亮度，
                      // 与已念字仍能靠下划线+高光区分。
                      color: isSpoken ? "#fff" : "rgba(255,255,255,0.86)",
                      textShadow: isCurrent ? "0 1px 3px rgba(0,0,0,0.9)" : "0 1px 2px rgba(0,0,0,0.65)",
                      textDecoration: isCurrent ? "underline" : "none",
                      textDecorationColor: isCurrent ? accent : "transparent",
                      textDecorationThickness: isCurrent ? 4 : 0,
                      textUnderlineOffset: isCurrent ? 7 : 0,
                    }}
                  >
                    {tk}
                  </span>
                );
              })}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
};

/** 落地阴影：把主体锚在地面上，避免悬空的贴纸感 */
const GroundShadow: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const frame = useLocalFrame();
  const pulse = interpolate(Math.sin(frame / 16), [-1, 1], [0.96, 1.04]);
  const alpha = interpolate(frame, [0, 20, duration - 20, duration], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <svg width="1920" height="1080" viewBox="0 0 1920 1080" style={{ position: "absolute", inset: 0, opacity: alpha }}>
      <ellipse cx={960} cy={768} rx={392 * pulse} ry={44 * pulse} fill="#1B4D2A" opacity="0.10" />
      <ellipse cx={960} cy={768} rx={262 * pulse} ry={28 * pulse} fill="#1B4D2A" opacity="0.22" />
    </svg>
  );
};

/**
 * 受控画板的类型镜像（渲染侧）。
 * 校验与契约在后端 figure-spec.ts，这里是模板自带的一份，改一处要改两处。
 */
const FIGURE_W = 1600;
const FIGURE_H = 640;

type FigureShapeView =
  | { kind: "arc"; cx: number; cy: number; r: number; from: number; to: number; stroke: string; width: number }
  | { kind: "line"; x1: number; y1: number; x2: number; y2: number; stroke: string; width: number }
  | { kind: "rect"; x: number; y: number; w: number; h: number; rx: number; fill: string; stroke?: string; strokeWidth?: number }
  | { kind: "circle"; cx: number; cy: number; r: number; fill: string; stroke?: string; strokeWidth?: number }
  | { kind: "curve"; x1: number; y1: number; c1x: number; c1y: number; c2x: number; c2y: number; x2: number; y2: number; stroke: string; width: number }
  | { kind: "polygon"; points: string; fill: string; stroke?: string; strokeWidth?: number }
  | { kind: "subjectIcon"; subject: string; x: number; y: number; size: number; iconSrc?: string };

type FigureGlyphView = FigureShapeView & { reveal: number; id?: string };
type FigureLabelView = { text: string; x: number; y: number; color?: string };
type FigureView = { shapes: FigureGlyphView[]; labels?: FigureLabelView[] };

type GraphNodeView = {
  id: string;
  label: string;
  subject: string;
  role: string;
  sign?: string;
  swell?: string;
};
type SceneGraphView = { relation: string; caption?: string; nodes: GraphNodeView[] };

type GraphItem = {
  node: GraphNodeView;
  x: number;
  y: number;
  size: number;
  delay: number;
  /** 入场起点（屏幕坐标）：group 从散落处聚拢、split 从整体里散开，都靠这一项 */
  enterFrom?: { x: number; y: number };
  /** growth 关系下节点要"现场长大"，入场从小比例缓慢放大而不是弹一下 */
  grow?: boolean;
  /**
   * 状态变化的窗口，取值是这一屏的叙事进度 0→1。
   * 和 delay 的区别：delay 是"入场在第几帧"，窗口是"这段内容讲到哪儿了才长出/涨满"。
   * 前者是装饰动画，讲完就停在原地；后者单调推进，画面跟着讲解一起走。
   */
  growWindow?: [number, number];
};
type GraphEdge = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx?: number;
  my?: number;
  delay: number;
};
/**
 * 一段运动路径：复用已算好的连线，光点沿着箭头走，位置和画面上的箭头严格一致。
 * target 是光点"正走向"的节点——它决定此刻谁亮起来。
 */
type GraphFlow = {
  edges: GraphEdge[];
  loop: boolean;
  phase?: number;
  target: string[];
  /**
   * 这条路径"讲的是谁"——落点可能不是它。group 的箭头是"成员 → 类别"，
   * 光点全落在类别上，可旁白念的是成员（苹果、香蕉、葡萄…最后才是水果）。
   * 缺省与 target 相同；只有 group 会填成成员。
   */
  focus?: string[];
};
type GraphLayout = {
  items: GraphItem[];
  edges: GraphEdge[];
  flows: GraphFlow[];
  divider?: { x: number; y1: number; y2: number };
  container?: { x: number; y: number; w: number; h: number };
};

/**
 * 布局是纯函数：同一张图永远得到同一坐标。
 * 关系类型决定排布拓扑，节点只提供数据——这是"任意主题都能出片"的关键，
 * 因为新增主题不需要新增代码，只需要改数据。
 */
const layoutGraph = (graph: SceneGraphView): GraphLayout => {
  const nodes = graph.nodes || [];
  const n = nodes.length;
  const items: GraphItem[] = [];
  const edges: GraphEdge[] = [];

  if (graph.relation === "cycle") {
    const cx = 960;
    // 底部节点（含标签）必须留在字幕条上方：字幕条顶边在 y≈860，所以圆心+短轴 ≤ 714
    // 放大一档（卡 186→232、横半径 268→322）：原来整组只占 722×590，画面 62% 是空背景，
    // 任何局部动效都被空白稀释——实测中段活跃块只有 4.2%，而 4 张 186 卡全动也只够 6.7% 屏。
    // 顶部卡顶 188 仍在 caption 底边（≈174）之下，底部标签落到 856，都没越界。
    const cy = 500;
    const rx = 322;
    const ry = 196;
    const size = 232;
    nodes.forEach((node, i) => {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      items.push({
        node,
        x: cx + Math.cos(a) * rx,
        y: cy + Math.sin(a) * ry,
        size,
        delay: 8 + i * 9,
      });
    });
    for (let i = 0; i < n; i += 1) {
      const a1 = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const a2 = -Math.PI / 2 + ((i + 1) / n) * Math.PI * 2;
      const mid = a1 + (a2 - a1) / 2;
      edges.push({
        x1: cx + Math.cos(a1) * (rx + 104),
        y1: cy + Math.sin(a1) * (ry + 104),
        x2: cx + Math.cos(a2) * (rx + 104),
        y2: cy + Math.sin(a2) * (ry + 104),
        mx: cx + Math.cos(mid) * (rx + 182),
        my: cy + Math.sin(mid) * (ry + 182),
        delay: 26 + i * 11,
      });
    }
    return {
      items,
      edges,
      flows: [{ edges, loop: true, target: nodes.map((_, i) => nodes[(i + 1) % n].id) }],
    };
  }

  if (graph.relation === "growth") {
    const baseline = 712;
    const spacing = Math.min(408, 1490 / Math.max(1, n - 1));
    const startX = 960 - ((n - 1) * spacing) / 2;
    // 依次长大：每个节点占一段叙事窗口，前一个长完才轮到下一个，观众能看出先后
    const slot = 0.9 / Math.max(1, n);
    nodes.forEach((node, i) => {
      // 末节点要"长成大树"，尺寸差是叙事本身；整体抬高 14% 让后段有生长空间
      const size = 196 + i * 44;
      items.push({
        node,
        x: startX + i * spacing,
        y: baseline - size / 2,
        size,
        delay: 8 + i * 12,
        grow: true,
        growWindow: [i * slot, (i + 1) * slot],
      });
    });
    for (let i = 0; i < n - 1; i += 1) {
      const a = items[i];
      const b = items[i + 1];
      edges.push({
        x1: a.x + a.size / 2 + 12,
        y1: a.y,
        x2: b.x - b.size / 2 - 12,
        y2: b.y,
        delay: 20 + i * 12,
      });
    }
    return { items, edges, flows: [{ edges, loop: false, target: nodes.slice(1).map((v) => v.id) }] };
  }

  if (graph.relation === "compare") {
    // 对照组是"两块并排比大小"，卡太小就看不出差别；放大到 300，
    // 左右各占 1/6 屏宽，中间留出分隔线两侧的气口
    const size = 300;
    const left = nodes[0];
    const right = nodes[1] || nodes[0];
    items.push({ node: left, x: 520, y: 492, size, delay: 8 });
    items.push({ node: right, x: 1400, y: 492, size, delay: 18 });
    return {
      items,
      edges: [],
      flows: [],
      divider: { x: 960, y1: 318, y2: 706 },
    };
  }

  if (graph.relation === "group" || graph.relation === "split") {
    const parent = nodes[0];
    const children = nodes.slice(1);
    // 整体放大一档：父卡 190/200→216/228、子卡 168/156→192/180。
    // 父卡下移 14px、子卡下移 14px，两者间距没变，但整组更靠近画面中心的安全区，
    // 子卡标签底边仍在字幕条（y≈860）之上。
    const parentSize = graph.relation === "group" ? 216 : 228;
    const parentY = graph.relation === "group" ? 292 : 286;
    items.push({ node: parent, x: 960, y: parentY, size: parentSize, delay: 8 });
    const spacing = Math.min(350, 1420 / Math.max(1, children.length));
    const startX = 960 - ((children.length - 1) * spacing) / 2;
    const childY = graph.relation === "group" ? 660 : 672;
    const flows: GraphFlow[] = [];
    children.forEach((node, i) => {
      const size = graph.relation === "group" ? 192 : 180;
      const x = startX + i * spacing;
      // 起点要落在"类别/整体"的标签胶囊下面，否则三条箭头会在标签上糊成一团
      const top = parentY + parentSize / 2 + 58;
      const bottom = childY - size / 2 - 6;
      items.push({
        node,
        x,
        y: childY,
        size,
        delay: 20 + i * 10,
        // split：部件从整体里"散开"；group：成员从散落处"聚拢"到类别下
        enterFrom:
          graph.relation === "split"
            ? { x: 960, y: parentY }
            : { x: 960 + Math.cos(0.5 + i * 1.35) * 620, y: 470 + Math.sin(0.5 + i * 1.35) * 330 },
      });
      edges.push(
        graph.relation === "group"
          ? // 归类是"成员 → 类别"，箭头朝上，光点也跟着往回流
            { x1: x, y1: bottom, x2: 960, y2: top, delay: 16 + i * 10 }
          : { x1: 960, y1: top, x2: x, y2: bottom, delay: 16 + i * 10 },
      );
      flows.push({
        edges: [edges[edges.length - 1]],
        loop: false,
        phase: i * 0.22,
        // 光点即将到达的那一端：split 是部件，group 是类别
        target: [graph.relation === "group" ? parent.id : node.id],
        // 而这条路径讲的对象永远是成员自己——group 的类别要等旁白最后点名，
        // 不能因为它在地理上是箭头终点，就让它从入场起一直霸占高亮。
        focus: [node.id],
      });
    });
    if (graph.relation === "group" && children.length > 0) {
      const left = startX - 148;
      const right = startX + (children.length - 1) * spacing + 148;
      // 高度要包住节点下方的标签胶囊，否则虚线框会从标签中间穿过
      return {
        items,
        edges,
        flows,
        container: { x: left, y: childY - 132, w: right - left, h: 320 },
      };
    }
    return { items, edges, flows };
  }

  // chain：横向依次推进，节点等距
  // 卡 206→244、步距 500→528：环形排布放大后，链条也得跟上，
  // 否则同一支片子里"水循环"那张满屏、"食物链"那张缩在中间，观感不连续。
  const size = 244;
  const spacing = Math.min(528, 1600 / Math.max(1, n - 1));
  const startX = 960 - ((n - 1) * spacing) / 2;
  nodes.forEach((node, i) => {
    items.push({ node, x: startX + i * spacing, y: 500, size, delay: 8 + i * 11 });
  });
  for (let i = 0; i < n - 1; i += 1) {
    edges.push({
      x1: startX + i * spacing + size / 2 + 14,
      y1: 500,
      x2: startX + (i + 1) * spacing - size / 2 - 14,
      y2: 500,
      delay: 22 + i * 11,
    });
  }
  return { items, edges, flows: [{ edges, loop: false, target: nodes.slice(1).map((v) => v.id) }] };
};

/**
 * 光点沿路径取点：把每段连线的长度累加，先定位落在哪一段，再在段内插值。
 * 曲线段用二次贝塞尔公式，和 GraphConnector 画的路径完全重合，所以光点看起来
 * 就是"贴着箭头在走"，而不是另走一条看不见的线。
 */
const edgeLength = (edge: GraphEdge): number => {
  const chord = Math.sqrt((edge.x2 - edge.x1) ** 2 + (edge.y2 - edge.y1) ** 2);
  if (edge.mx === undefined || edge.my === undefined) return chord;
  const leg1 = Math.sqrt((edge.mx - edge.x1) ** 2 + (edge.my - edge.y1) ** 2);
  const leg2 = Math.sqrt((edge.x2 - edge.mx) ** 2 + (edge.y2 - edge.my) ** 2);
  return (leg1 + leg2 + chord) / 2;
};

const pointOnEdge = (edge: GraphEdge, u: number): { x: number; y: number } => {
  if (edge.mx === undefined || edge.my === undefined) {
    return { x: edge.x1 + (edge.x2 - edge.x1) * u, y: edge.y1 + (edge.y2 - edge.y1) * u };
  }
  const k = 1 - u;
  return {
    x: k * k * edge.x1 + 2 * k * u * edge.mx + u * u * edge.x2,
    y: k * k * edge.y1 + 2 * k * u * edge.my + u * u * edge.y2,
  };
};

/** t ∈ [0,1) 在全路径上的位置；loop=true 时首尾相接，否则到头即定住（配合透明度淡出重来） */
const flowPoint = (
  flow: GraphFlow,
  t: number,
): { x: number; y: number; segment: number; local: number } => {
  const lengths = flow.edges.map(edgeLength);
  const total = lengths.reduce((sum, v) => sum + v, 0) || 1;
  let remain = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lengths.length; i += 1) {
    if (remain <= lengths[i] || i === lengths.length - 1) {
      const u = lengths[i] > 0 ? Math.min(1, remain / lengths[i]) : 0;
      const point = pointOnEdge(flow.edges[i], u);
      return { ...point, segment: i, local: u };
    }
    remain -= lengths[i];
  }
  return { x: flow.edges[0].x1, y: flow.edges[0].y1, segment: 0, local: 0 };
};

/**
 * 抽象概念的示意符号。水蒸气、力气、时间没有实体形状，但"看不见的东西"只有
 * 六种画法：能数的、会上升的、有高低的、在流动的、跟时间有关的、说不清的其他。
 * 六种都是画法而不是主题，所以任何抽象概念都能落到其中一种，不会出现空占位。
 */
const AbstractSign: React.FC<{
  sign: string;
  size: number;
  accent: string;
  /** 这一屏的叙事进度 0→1：count/rise/level/time 跟着它单调推进，讲完就停在终态 */
  progress: number;
}> = ({ sign, size, accent, progress }) => {
  const frame = useLocalFrame();
  const box = { width: size * 0.74, height: size * 0.74 };
  const at = Math.max(0, Math.min(1, progress));

  if (sign === "count") {
    // 数到第几个就亮几个：已经数过的不熄灭，讲完停在满格
    const shown = Math.round(at * 9);
    return (
      <svg viewBox="0 0 100 100" style={box}>
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => {
          const lit = i < shown;
          const newest = i === shown - 1;
          return (
            <circle
              key={i}
              cx={24 + (i % 3) * 26}
              cy={24 + Math.floor(i / 3) * 26}
              r={lit ? (newest ? 9.2 : 8) : 6}
              fill={accent}
              opacity={lit ? 0.95 : 0.2}
            />
          );
        })}
      </svg>
    );
  }

  if (sign === "rise") {
    // 珠子真的从底部升到顶部，升上去的留在上面不回落——这才是"水蒸气跑上去了"
    const columns = [28, 50, 72];
    return (
      <svg viewBox="0 0 100 100" style={box}>
        {columns.map((x, i) => (
          <path
            key={"g" + i}
            d={"M " + x + " 92 Q " + (x + 9) + " 74 " + x + " 56 Q " + (x - 9) + " 38 " + x + " 18"}
            fill="none"
            stroke={accent}
            strokeWidth="4"
            strokeDasharray="6 8"
            opacity="0.26"
          />
        ))}
        {columns.map((x, i) => {
          const begin = i * 0.16;
          const local = Math.max(0, Math.min(1, (at - begin) / Math.max(0.12, 1 - begin)));
          return (
            <circle
              key={"d" + i}
              cx={x + Math.sin(local * Math.PI * 1.6 + i) * 6}
              cy={92 - local * 74}
              r={7.5 - local * 2.5}
              fill={accent}
              opacity={0.22 + local * 0.7}
            />
          );
        })}
      </svg>
    );
  }

  if (sign === "level") {
    // 液面上升：单调往上，只用极小的呼吸量避免看起来像贴图
    const level = 0.1 + at * 0.78 + Math.sin(frame / 40) * 0.008;
    return (
      <svg viewBox="0 0 100 100" style={box}>
        <rect x="34" y="12" width="32" height="76" rx="16" fill="none" stroke={accent} strokeWidth="5" opacity="0.35" />
        <rect x="40" y={84 - 70 * level} width="20" height={70 * level} rx="10" fill={accent} opacity="0.85" />
        <line x1="72" y1="28" x2="82" y2="28" stroke={accent} strokeWidth="4" opacity="0.5" />
        <line x1="72" y1="50" x2="82" y2="50" stroke={accent} strokeWidth="4" opacity="0.5" />
        <line x1="72" y1="72" x2="82" y2="72" stroke={accent} strokeWidth="4" opacity="0.5" />
      </svg>
    );
  }

  if (sign === "flow") {
    return (
      <svg viewBox="0 0 100 100" style={box}>
        {[0, 1, 2].map((i) => {
          const p = ((frame * 1.5 + i * 30) % 90) / 90;
          const x = 6 + p * 64;
          return (
            <path
              key={i}
              d={"M " + x + " 33 L " + (x + 17) + " 50 L " + x + " 67"}
              fill="none"
              stroke={accent}
              strokeWidth="9"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.18 + p * 0.75}
            />
          );
        })}
      </svg>
    );
  }

  if (sign === "time") {
    // 表针随讲解走完一圈，停下时指向终点，而不是永远匀速空转
    const angle = at * Math.PI * 2 - Math.PI / 2;
    return (
      <svg viewBox="0 0 100 100" style={box}>
        <circle cx="50" cy="50" r="34" fill="none" stroke={accent} strokeWidth="6" opacity="0.75" />
        <line
          x1="50"
          y1="50"
          x2={50 + Math.cos(angle) * 26}
          y2={50 + Math.sin(angle) * 26}
          stroke={accent}
          strokeWidth="7"
          strokeLinecap="round"
        />
        <circle cx="50" cy="50" r="5" fill={accent} />
      </svg>
    );
  }

  const spin = frame * 0.9;
  return (
    <svg viewBox="0 0 100 100" style={box}>
      <circle
        cx="50"
        cy="50"
        r="32"
        fill="none"
        stroke={accent}
        strokeWidth="4"
        strokeDasharray="9 11"
        opacity="0.5"
        transform={"rotate(" + spin + " 50 50)"}
      />
      {[0, 1, 2, 3, 4, 5].map((i) => {
        const a = (frame / 70) * Math.PI * 2 + (i / 6) * Math.PI * 2;
        return <circle key={i} cx={50 + Math.cos(a) * 32} cy={50 + Math.sin(a) * 32} r="4.5" fill={accent} opacity="0.8" />;
      })}
      <circle cx="50" cy="50" r={9 + Math.sin(frame / 9) * 1.6} fill={accent} opacity="0.9" />
    </svg>
  );
};

const GraphConnector: React.FC<{ edge: GraphEdge; accent: string }> = ({ edge, accent }) => {
  const frame = useLocalFrame();
  const { fps } = useVideoConfig();
  const progress = spring({
    frame: frame - edge.delay,
    fps,
    config: { damping: 22, stiffness: 88, mass: 1 },
  });
  if (progress <= 0.002) return null;

  const curved = edge.mx !== undefined && edge.my !== undefined;
  const d = curved
    ? "M " + edge.x1 + " " + edge.y1 + " Q " + edge.mx + " " + edge.my + " " + edge.x2 + " " + edge.y2
    : "M " + edge.x1 + " " + edge.y1 + " L " + edge.x2 + " " + edge.y2;
  const length = curved
    ? 520
    : Math.sqrt((edge.x2 - edge.x1) * (edge.x2 - edge.x1) + (edge.y2 - edge.y1) * (edge.y2 - edge.y1));
  const angle = curved
    ? Math.atan2(edge.y2 - (edge.my as number), edge.x2 - (edge.mx as number))
    : Math.atan2(edge.y2 - edge.y1, edge.x2 - edge.x1);
  const deg = (angle * 180) / Math.PI;

  return (
    <g opacity={progress}>
      <path
        d={d}
        stroke={accent}
        strokeWidth={6}
        strokeLinecap="round"
        fill="none"
        strokeDasharray={length}
        strokeDashoffset={length * (1 - progress)}
        opacity={0.72}
      />
      <polygon
        points="-3,-10 17,0 -3,10"
        transform={"translate(" + edge.x2 + "," + edge.y2 + ") rotate(" + deg + ")"}
        fill={accent}
        opacity={0.8}
      />
    </g>
  );
};

const GraphBadge: React.FC<{
  item: GraphItem;
  iconSrc?: string;
  /** 旁白说到风险时切换的材质，例如从安全缩壳切换到可见裂纹。 */
  warningIconSrc?: string;
  warningFrame?: number;
  accent: string;
  active: boolean;
  /** 光点已经走过这个节点：留一道细边，表示"这一步讲完了" */
  visited?: boolean;
  /** 对比关系只强调边框/高光，不改变卡片尺寸，避免孩子把大小当成区别 */
  equalScale?: boolean;
  storyProgress: number;
  /** 这个名字被念到的那一段（场景内相对帧）；缺省 = 没有配音/词没命中，回退整屏均摊 */
  cueWindow?: { start: number; end: number } | null;
  /**
   * 入场帧覆盖：卡片要在这个词被念到之前落位。
   * 只在"按固定阶梯排队会晚于点名"时才会传（星形拓扑的成员卡），
   * 其余关系保持既定的入场节奏不变。
   */
  enterAt?: number;
  /** beats 解释器给出的本拍状态；null/缺省 = 原路径（公式在 amp=1 时逐像素等价） */
  beat?: {
    motion: string;
    beatProgress: number;
    popFrame: number;
    amplitude: number;
    delayOverride?: number;
  } | null;
}> = ({ item, iconSrc, warningIconSrc, warningFrame, accent, active, visited, equalScale, storyProgress, cueWindow, enterAt, beat }) => {
  const frame = useLocalFrame();
  const { fps } = useVideoConfig();
  const warningVisible =
    !!warningIconSrc && warningFrame !== undefined && frame >= warningFrame;
  const warningFade = warningVisible
    ? Math.max(0, Math.min(1, (frame - (warningFrame || 0)) / 6))
    : 0;
  /**
   * 语义动作的时间基。有锚点就只在"念到这个词 → 这句话说完"之间推进：
   * 锚点之前停在起点（旁白还没提它，不该先演），窗口结束停在终态。
   * 没有锚点退回整屏均摊，与旧行为逐像素一致。
   */
  const actionProgress = cueWindow
    ? Math.max(0, Math.min(1, (frame - cueWindow.start) / Math.max(1, cueWindow.end - cueWindow.start)))
    : storyProgress;
  // 揭示 gating：被某拍 reveal 的节点推迟到那一拍才入场（stagger 拍内再错开）
  // enterAt 只做"提前"，不推迟——它解决的是"话已经说了、卡片还没飞到"，
  // 不是"还没讲到就不要出现"，后者会改掉 split 的"整体摊开给人看"。
  const enterDelay =
    beat && beat.delayOverride !== undefined
      ? beat.delayOverride
      : enterAt !== undefined
        ? Math.min(enterAt, item.delay)
        : item.delay;
  const enter = spring({
    frame: frame - enterDelay,
    fps,
    config: { damping: 13, stiffness: 150, mass: 0.85 },
  });
  // 从远处飞进框里（group 聚拢 / split 散开）要比原地弹出更慢，用近乎无回弹的曲线
  const travel = item.enterFrom
    ? spring({ frame: frame - enterDelay, fps, config: { damping: 26, stiffness: 62, mass: 1.1 } })
    : enter;
  // growth 要"现场长大"：尺寸由这一屏的叙事进度决定，讲到它才撑起来，讲过了保持满格。
  // 用 smoothstep 而不是 spring，是因为 spring 会在入场时一冲就没，与讲解位置脱钩。
  const growLocal = item.growWindow
    ? Math.max(
        0,
        Math.min(
          1,
          (storyProgress - item.growWindow[0]) / Math.max(0.001, item.growWindow[1] - item.growWindow[0]),
        ),
      )
    : 0;
  const growEase = growLocal * growLocal * (3 - 2 * growLocal);
  // 体量变化（云越积越厚、冰块化掉）：幅度固定 28%，够看出变化又不会挤到邻居。
  // growth 关系已经有逐节点长大，不再叠一层，否则同一张卡片会长两次。
  // beats 路径下 swell 拍的体量跟着「本拍进度」走，讲到哪涨到哪，而不是整屏均摊。
  const swellT = beat && beat.motion === "swell" ? beat.beatProgress : actionProgress;
  const swellK = !item.grow
    ? item.node.swell === "grow"
      ? 1 + 0.28 * swellT
      : item.node.swell === "shrink"
        ? 1 - 0.28 * swellT
        : 1
    : 1;
  // 焦点分三档：讲到的推到前面并持续呼吸，讲过的归位，还没讲到的退到后面。
  // 改之前只有被点亮的那张卡在动（占画面约 4%），其余 96% 面积完全静止，
  // 实测中段 99% 的相邻帧几乎没有像素变化——不是没有动效，是动的那块太小。
  // 呼吸幅度 4%、周期约 36 帧：180px 的卡每帧位移约 1.2px，刚好过"看得出在动"的阈值。
  // 再快会像心跳，再慢就回到亚像素。
  // 年龄幅度：amp=1（原路径）时 1+0.16=1.16、呼吸 0.05，与旧公式完全一致；
  // 3-4 岁 amp=1.25 → 焦点更大、呼吸更明显，5-6 岁 amp=1.12 → 稍快稍收敛。
  const amp = beat ? beat.amplitude : 1;
  const focusK = equalScale
    ? 1
    : active
      ? 1 + 0.16 * amp + Math.sin(frame / 5.7) * 0.05 * amp
      : visited
        ? 0.97
        : 0.86;
  // spring-pop 拍：焦点主体带弹性过冲地弹出（低阻尼 spring 天然有过冲），
  // 落定后回到呼吸档。只在 beats 路径且本拍 motion=spring-pop 时生效。
  const popK =
    beat && beat.motion === "spring-pop" && active
      ? 0.62 + 0.38 * spring({ frame: beat.popFrame, fps, config: { damping: 8, stiffness: 170, mass: 0.7 } })
      : 1;
  const scale = (item.grow ? 0.42 + growEase * 0.58 : 0.55 + enter * 0.45) * focusK * swellK * popK;
  const dx = item.enterFrom ? (item.enterFrom.x - item.x) * (1 - travel) : 0;
  const dy = item.enterFrom ? (item.enterFrom.y - item.y) * (1 - travel) : 0;
  // 对比幕刻意不缩放焦点卡，否则孩子会把大小当成区别；但完全静止又会让长句
  // 变成数秒的冻结帧。所有关系图节点都做 6px 缓慢漂移：既保留“同样大”的语义，
  // 也让未点亮节点、旁白停顿和风险提示期间仍有像素变化。
  const ambientY = Math.sin(frame / 14 + item.x / 220) * 6;
  const role = item.node.role;
  const radius = role === "subject" || role === "abstract" ? "50%" : 34;
  // 抽象节点靠内部符号表达"看不见"，卡框就和其他节点统一成实线，两种虚线叠在一起太乱
  const border = active
    ? "4px solid " + accent
    : visited
      ? "3px solid " + accent
      : "3px solid rgba(255,255,255,0.9)";
  const size = item.size;
  // 没图标时用标签文字顶上：两个字才能看出是什么，一个字会被误读（「水果」变「水」）
  const glyph = item.node.label.slice(0, 2);
  const glyphSize = glyph.length > 1 ? size * 0.3 : size * 0.46;

  return (
    <div
      style={{
        position: "absolute",
        left: item.x - size / 2,
        top: item.y - size / 2,
        width: size,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        // 退后的节点同时降透明度：只缩小不降透明度，看起来像"画小了"而不是"退到后面"。
        // 保留下限 0.84——5-6 岁看的画面，未讲到的词也得看得清，不能淡到读不出。
        opacity: enter * (active ? 1 : visited ? 0.92 : 0.82),
        // 位移留在外层，缩放只作用在图形盒上：标签不跟着缩放，
        // 否则小尺寸时「幼苗」缩到 13px 根本看不清
        transform: "translate(" + dx + "px, " + (dy + ambientY) + "px)",
      }}
    >
      <div
        style={{
          position: "relative",
          width: size,
          height: size,
          transform: "scale(" + scale + ")",
          // 以底边为锚：长大的时候是"往上顶"，底部始终踩在地面线上
          transformOrigin: "center bottom",
        }}
      >
        {active ? (
          <div
            style={{
              position: "absolute",
              left: -12,
              top: -12,
              width: size + 24,
              height: size + 24,
              borderRadius: radius === "50%" ? "50%" : 46,
              border: "5px solid " + accent,
              // 光环跟着同一个呼吸周期走：两处不同频会互相打架，看起来像抖动而不是呼吸
              opacity: 0.3 + Math.sin(frame / 5.7) * 0.12 * amp,
            }}
          />
        ) : null}
        {warningVisible ? (
          <div
            style={{
              position: "absolute",
              left: -24 - warningFade * 8,
              top: -24 - warningFade * 8,
              width: size + 48 + warningFade * 16,
              height: size + 48 + warningFade * 16,
              borderRadius: radius === "50%" ? "50%" : 54,
              border: "8px solid #D9534F",
              boxShadow: "0 0 0 10px rgba(217,83,79,0.14), 0 0 30px rgba(217,83,79,0.38)",
              opacity: warningFade * (0.72 + Math.sin(frame / 4.2) * 0.2),
              transform: "scale(" + (0.96 + warningFade * 0.04) + ")",
            }}
          />
        ) : null}
        <div
          style={{
            width: size,
            height: size,
            borderRadius: radius,
            background: "rgba(255,255,255,0.95)",
            border,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            boxShadow: "0 18px 30px rgba(18, 48, 24, 0.18)",
            overflow: "hidden",
          }}
        >
          {iconSrc ? (
            <Img
              src={staticFile(iconSrc)}
              style={{ width: size * 0.84, height: size * 0.84, objectFit: "contain" }}
            />
          ) : role === "abstract" ? (
            <AbstractSign
              sign={item.node.sign || "orb"}
              size={size}
              accent={accent}
              progress={actionProgress}
            />
          ) : (
            <div
              style={{
                fontSize: glyphSize,
                fontWeight: 900,
                color: accent,
                lineHeight: 1,
                letterSpacing: 2,
              }}
            >
              {glyph}
            </div>
          )}
          {warningVisible ? (
            <Img
              src={staticFile(warningIconSrc!)}
              style={{
                position: "absolute",
                inset: "4%",
                width: "92%",
                height: "92%",
                objectFit: "contain",
                opacity: warningFade,
                filter: "drop-shadow(0 0 9px rgba(217,83,79,0.72))",
                transform: "scale(" + (0.9 + warningFade * 0.12) + ")",
              }}
            />
          ) : null}
        </div>
      </div>
      <div
        style={{
          marginTop: 10,
          borderRadius: 14,
          background: active ? accent : "rgba(255,255,255,0.9)",
          color: active ? "#ffffff" : "#12303a",
          padding: "4px 16px",
          fontSize: 30,
          fontWeight: 900,
          whiteSpace: "nowrap",
        }}
      >
        {item.node.label}
      </div>
    </div>
  );
};

/** 一颗光点走完一整条路径的帧数：让它慢到能看清"经过了哪个概念" */
const FLOW_PERIOD = 84;
/**
 * 一条边挂词后的最短时长（帧）。旁白把两个概念连着念时（"水汽·云"），
 * 边只有五六帧就走完，肉眼只看到闪烁——这种段不挂词，整条路径回退时钟。
 */
const FLOW_MIN_SEG = 12;

/** 数学角 → 屏幕坐标点（y 轴翻转）。与后端 figure-spec.ts 的 shapeBounds 用同一套约定 */
const figurePointAt = (cx: number, cy: number, r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy - r * Math.sin(rad) };
};

/**
 * 圆弧路径。
 *
 * 方向这件事踩过坑：数学角增大在 SVG（y 向下）里是逆时针，对应 sweep-flag 0。
 * 写反的话 ∩ 会变成 ∪ —— 彩虹的弧顶跑到画面外，看着像"彩虹埋在地里"，
 * 而在代码和设计文档上都完全看不出问题，只有渲染出来才知道。
 */
const figureArcPath = (s: Extract<FigureShapeView, { kind: "arc" }>) => {
  let from = s.from;
  let to = s.to;
  let sweep = 0;
  if (to < from) {
    from = s.to;
    to = s.from;
    sweep = 1;
  }
  const start = figurePointAt(s.cx, s.cy, s.r, from);
  const end = figurePointAt(s.cx, s.cy, s.r, to);
  const largeArc = to - from > 180 ? 1 : 0;
  return "M " + start.x + " " + start.y + " A " + s.r + " " + s.r + " 0 " + largeArc + " " + sweep + " " + end.x + " " + end.y;
};

/** 单个图元。生长动画按图元类型给不同写法：线用描边生长，面用展开 */
const FigureShapePart: React.FC<{ glyph: FigureGlyphView; p: number }> = ({ glyph, p }) => {
  if (p <= 0.001) return null;

  if (glyph.kind === "subjectIcon") {
    // 有素材时由 FigureStage 的 <Img> 叠层渲染（SVG <image> 不走 delayRender，
    // 会在图片加载完成前截帧）；这里只画"没找到素材"的占位圆
    if (glyph.iconSrc) return null;
    const r = glyph.size / 2;
    return (
      <g opacity={Math.min(1, p * 2)}>
        <circle cx={glyph.x} cy={glyph.y} r={r * (0.7 + p * 0.3)} fill="#E8F0F8" stroke="#8B9AA8" strokeWidth={6} />
        <text
          x={glyph.x}
          y={glyph.y + glyph.size * 0.14}
          textAnchor="middle"
          fontSize={glyph.size * 0.42}
          fontWeight={900}
          fill="#5A6B7B"
        >
          {glyph.subject.slice(0, 1)}
        </text>
      </g>
    );
  }

  if (glyph.kind === "arc") {
    const len = glyph.r * Math.abs(glyph.to - glyph.from) * (Math.PI / 180);
    // 整圈弧（0→360）用 path 画不出来：起点终点重合，A 命令退化成一个点。
    // 实测太阳系的 8 条轨道只剩几段虚线，整张图像"什么都没画"。
    // 整圈一律走 <circle>。
    if (Math.abs(glyph.to - glyph.from) >= 355) {
      return (
        <circle
          cx={glyph.cx}
          cy={glyph.cy}
          r={glyph.r}
          fill="none"
          stroke={glyph.stroke}
          strokeWidth={glyph.width}
          strokeDasharray={len}
          strokeDashoffset={len * (1 - p)}
        />
      );
    }
    return (
      <path
        d={figureArcPath(glyph)}
        fill="none"
        stroke={glyph.stroke}
        strokeWidth={glyph.width}
        strokeLinecap="round"
        strokeDasharray={len}
        strokeDashoffset={len * (1 - p)}
      />
    );
  }

  if (glyph.kind === "line") {
    const len = Math.hypot(glyph.x2 - glyph.x1, glyph.y2 - glyph.y1);
    return (
      <line
        x1={glyph.x1}
        y1={glyph.y1}
        x2={glyph.x2}
        y2={glyph.y2}
        stroke={glyph.stroke}
        strokeWidth={glyph.width}
        strokeLinecap="round"
        strokeDasharray={len}
        strokeDashoffset={len * (1 - p)}
      />
    );
  }

  if (glyph.kind === "curve") {
    // 贝塞尔弧长没有解析解，用起/中/终三点折线近似足够驱动描边生长
    const midX = (glyph.x1 + 3 * glyph.c1x + 3 * glyph.c2x + glyph.x2) / 8;
    const midY = (glyph.y1 + 3 * glyph.c1y + 3 * glyph.c2y + glyph.y2) / 8;
    const len =
      (Math.hypot(midX - glyph.x1, midY - glyph.y1) + Math.hypot(glyph.x2 - midX, glyph.y2 - midY)) * 1.04;
    return (
      <path
        d={
          "M " + glyph.x1 + " " + glyph.y1 + " C " + glyph.c1x + " " + glyph.c1y + " " + glyph.c2x + " " + glyph.c2y + " " + glyph.x2 + " " + glyph.y2
        }
        fill="none"
        stroke={glyph.stroke}
        strokeWidth={glyph.width}
        strokeLinecap="round"
        strokeDasharray={len}
        strokeDashoffset={len * (1 - p)}
      />
    );
  }

  if (glyph.kind === "circle") {
    // 圆从中心长出来，比淡入更像"画上去的"
    const grow = 0.45 + p * 0.55;
    return (
      <circle
        cx={glyph.cx}
        cy={glyph.cy}
        r={glyph.r * grow}
        fill={glyph.fill}
        // 校验层只给"离底色太近"的图元补轮廓（纯白雨珠、月亮），其余为 undefined
        stroke={glyph.stroke}
        strokeWidth={glyph.strokeWidth}
        opacity={Math.min(1, p * 2.2)}
      />
    );
  }

  if (glyph.kind === "rect") {
    const grow = 0.86 + p * 0.14;
    return (
      <rect
        x={glyph.x + (glyph.w * (1 - grow)) / 2}
        y={glyph.y + (glyph.h * (1 - grow)) / 2}
        width={glyph.w * grow}
        height={glyph.h * grow}
        rx={glyph.rx}
        fill={glyph.fill}
        stroke={glyph.stroke}
        strokeWidth={glyph.strokeWidth}
        opacity={Math.min(1, p * 2)}
      />
    );
  }

  return (
    <polygon
      points={glyph.points}
      fill={glyph.fill}
      stroke={glyph.stroke}
      strokeWidth={glyph.strokeWidth}
      opacity={Math.min(1, p * 2)}
    />
  );
};

/**
 * 受控画板渲染。
 *
 * 这一层只做三件事：坐标不出界、图元白名单、按 reveal 顺序生长。
 * "画得好不好看"不在代码里判断 —— 那是 LLM 交上来的几何本身的质量，
 * 由后端几何校验（覆盖率/居中/弧半径/标签压图）先拦一道。
 */
const FigureStage: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const frame = useLocalFrame();
  const figure = scene.figure as FigureView;
  const accent = scene.accentColor || "#3E63DD";
  const bs = beatStateAt(scene, frame);

  // 扣掉入场和收尾，剩下的就是"讲到哪儿了"，与字幕同一条时间轴
  const linearProgress = Math.max(0, Math.min(1, (frame - 10) / Math.max(20, duration - 22)));
  // beats 路径：画到第几笔由「第几拍」决定——旁白讲到哪，颜色就长到哪，
  // 而不是整屏按固定斜率匀速生长（旧路径，无 beats 时保留）。
  const progress = bs
    ? bs.idx < 0
      ? 0
      : Math.max(0, Math.min(1, (bs.idx + bs.beatProgress) / bs.count))
    : linearProgress;
  const maxReveal = Math.max(0.0001, ...figure.shapes.map((s) => s.reveal));
  // 最后一个图元必须留够生长窗口，且要在讲解说完之前画完 —— 否则字幕讲完七种颜色，
  // 最内两圈还在长。可用区间收到 0.78，窗口 0.14，最后一道在 0.92 收笔。
  const waveSize = 0.14;
  const revealAt = (value: number) => (value / maxReveal) * (1 - waveSize - 0.08);
  const activeReveal = new Set<string>((bs && bs.current && bs.current.reveal) || []);
  const shapeProgress = (glyph: FigureGlyphView) => {
    const scheduled = Math.max(0, Math.min(1, (progress - revealAt(glyph.reveal)) / waveSize));
    // 当前旁白拍已经点名的图元必须在这一拍内出现，不能仍等全局 reveal 阈值。
    // 否则“一道道小棱”讲到一半，画面还只有空壳（QA 连续两轮实测）。
    if (bs && glyph.id && activeReveal.has(glyph.id)) {
      return Math.max(scheduled, Math.min(1, 0.28 + bs.beatProgress * 0.72));
    }
    return scheduled;
  };
  const labelProgress = Math.max(0, Math.min(1, (progress - 0.6) / 0.2));

  // 标签跟拍：被某拍 reveal/focus 点名的标签，在那一拍开始后 12 帧内浮现；
  // 没被编排点名的沿用旧的 0.6 阈值（无 beats 时全部走这条，逐像素不变）。
  const labelBeat: Record<string, number> = {};
  if (bs && scene.choreography) {
    for (const b of scene.choreography.beats) {
      const names = (b.reveal || []).slice();
      if (b.focus) names.push(b.focus);
      for (const name of names) {
        if (labelBeat[name] === undefined) labelBeat[name] = b.startFrame;
      }
    }
  }
  const labelAt = (text: string) => {
    const at = labelBeat[text];
    if (at === undefined) return labelProgress;
    return Math.max(0, Math.min(1, (frame - at) / 12));
  };
  const focusedLabel = bs && bs.current ? bs.current.focus : undefined;
  const cameraCues =
    scene.cameraCues && scene.cameraCues.length > 0
      ? scene.cameraCues
      : deriveCameraCues(scene.choreography ? scene.choreography.beats : [], {
          ageAmplitude: bs ? bs.amplitude : 1,
        });
  const pushK = cameraCuePushAt(cameraCues, frame);

  // subjectIcon 素材层：<Img> 走 delayRender，截帧前保证图片已加载
  const iconGlyphs = figure.shapes.filter(
    (g): g is Extract<FigureGlyphView, { kind: "subjectIcon" }> => g.kind === "subjectIcon" && !!g.iconSrc
  );

  const canvas = (
    <>
    <svg
      width={FIGURE_W}
      height={FIGURE_H}
      viewBox={"0 0 " + FIGURE_W + " " + FIGURE_H}
      style={{
        position: "absolute",
        left: (1920 - FIGURE_W) / 2,
        // 画布底边必须落在字幕条（顶边约 845）之上，否则弧的落脚点被字幕吃掉
        top: 196,
        overflow: "visible",
      }}
    >
      {figure.shapes.map((glyph, i) => (
        <FigureShapePart key={"f" + i} glyph={glyph} p={shapeProgress(glyph)} />
      ))}
      {(figure.labels || []).map((label, i) => {
        const lp = labelAt(label.text);
        if (lp <= 0) return null;
        const focused = focusedLabel === label.text;
        const boxW = label.text.length * 34 + 20;
        return (
          <g key={"fl" + i}>
            {focused ? (
              <rect
                x={label.x - boxW / 2}
                y={label.y - 36}
                width={boxW}
                height={50}
                rx={12}
                fill="none"
                stroke={accent}
                strokeWidth={4}
                opacity={0.85 * lp}
              />
            ) : null}
            <text
              x={label.x}
              y={label.y + (1 - lp) * 14}
              textAnchor="middle"
              fontSize={34}
              fontWeight={900}
              fill={label.color || "#12303a"}
              // 白色描边垫底：实测"太阳"这种两字标签会正好落在太阳圆面上，
              // 颜色关系和图形撞在一起就读不出来。文字的可读性由模板兜住，不指望模型摆准。
              stroke="#FFFFFF"
              strokeWidth={9}
              strokeLinejoin="round"
              paintOrder="stroke"
              opacity={lp}
            >
              {label.text}
            </text>
          </g>
        );
      })}
    </svg>
    {iconGlyphs.map((glyph, i) => {
      const p = shapeProgress(glyph);
      if (p <= 0.001) return null;
      const grow = 0.6 + p * 0.4;
      return (
        <Img
          key={"fi" + i}
          src={staticFile(glyph.iconSrc as string)}
          style={{
            position: "absolute",
            left: (1920 - FIGURE_W) / 2 + glyph.x - glyph.size / 2,
            top: 196 + glyph.y - glyph.size / 2,
            width: glyph.size,
            height: glyph.size,
            objectFit: "contain",
            opacity: Math.min(1, p * 2),
            transform: "scale(" + grow + ")",
          }}
        />
      );
    })}
    </>
  );

  if (pushK <= 0) return canvas;
  const focusLabel = (figure.labels || []).find((l) => l.text === focusedLabel);
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        transform: "scale(" + (1 + pushK) + ")",
        transformOrigin: focusLabel
          ? (1920 - FIGURE_W) / 2 + focusLabel.x + "px " + (196 + focusLabel.y) + "px"
          : "center center",
      }}
    >
      {canvas}
    </div>
  );
};

/** 找到旁白里某个提示第一次出现的帧；优先用 TTS 字边界，旧任务才按字数比例回退。 */
const narrationCueFrame = (scene: GeneratedScene, pattern: RegExp): number | null => {
  const pages = scene.subtitlePages || [];
  const chars: Array<{ ch: string; start: number }> = [];
  for (const page of pages) {
    for (let i = 0; i < (page.tokens || []).length; i += 1) {
      const token = String(page.tokens[i] || "");
      const start = Number(page.starts?.[i]);
      if (!token || !Number.isFinite(start)) continue;
      for (const ch of Array.from(token)) chars.push({ ch, start });
    }
  }
  if (chars.length) {
    pattern.lastIndex = 0;
    const hit = pattern.exec(chars.map((item) => item.ch).join(""));
    return hit ? chars[hit.index]?.start ?? null : null;
  }
  const narration = String(scene.narration || "");
  pattern.lastIndex = 0;
  const hit = pattern.exec(narration);
  if (!hit || !narration.length) return null;
  const durationFrames = Math.max(2, scene.durationFrames || 180);
  return Math.min(
    durationFrames - 1,
    Math.round(durationFrames * (hit.index + hit[0].length) / narration.length),
  );
};

/**
 * 同侧地面道具的中心 x：这一侧已经摆过东西（outer = 已占最外沿）时，从它
 * 外面接排，并留 0.12 的缝；否则用该尺寸的默认槽位。按"第几个槽位"推步长
 * 不知道前一组是 N 份并排（5 个苹果横宽 1.3），第二组会直接压上去。
 */
const floorSlotForGroup = (
  side: 1 | -1,
  desired: number,
  span: number,
  outer?: number,
): number => {
  if (outer === undefined) return desired;
  return side < 0
    ? Math.min(desired, outer - 0.12 - span / 2)
    : Math.max(desired, outer + 0.12 + span / 2);
};

/**
 * @sky 的每一组各占一条横向轨道：先声明的在上，后面的依次往下排。
 * 相邻两条带心的距离按两组的半高之和再加一条缝——只按下方一组的尺寸
 * 排队，月亮这种更大的图形会压到下一组的标签上。
 */
const skyBandRows = (sizes: number[], start = 1.35): number[] => {
  const rows = sizes.map(() => start);
  let cursor = start;
  for (let i = sizes.length - 1; i >= 0; i -= 1) {
    rows[i] = cursor;
    if (i > 0) cursor += (sizes[i] + sizes[i - 1]) / 2 + 0.1;
  }
  return rows;
};

/**
 * 子道具字号必须认得挂点间距：按原尺寸画，5 个苹果会叠成一个红色团块。
 * 同一组里最近的两个中心之间，至少容得下 92% 的间距。
 */
const fitChildGlyphSize = (
  size: number,
  centers: Array<{ x: number; y: number }>,
): number => {
  if (centers.length < 2) return size;
  let minGap = Infinity;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = i + 1; j < centers.length; j += 1) {
      minGap = Math.min(
        minGap,
        Math.hypot(centers[i].x - centers[j].x, centers[i].y - centers[j].y),
      );
    }
  }
  const fit = minGap * 0.92;
  return Number.isFinite(fit) && fit > 0 ? Math.min(size, fit) : size;
};

/** 旁白说“在叶子上发现蜗牛”时，指认幕必须真的把蜗牛放到叶片上，而不是各画各的。 */
const pointedLeafCarrier = (
  props: Array<{ id: string; label?: string; place?: string }>,
  propId?: string,
  propLabel = "",
  pointing = false,
): string | undefined => {
  if (!pointing || !propId || !/蜗牛|snail/i.test(propId + " " + propLabel)) return undefined;
  return props.find(
    (item) =>
      item.place === "floor" &&
      item.id !== propId &&
      /叶|leaf/i.test(String(item.id || "") + " " + String(item.label || "")),
  )?.id;
};

type NarrationGraphAnchor = { id: string; at: number };

/** 焦点只跟旁白词边界走；流光是否挂词不影响孩子此刻应该看哪个节点。 */
const applyNarrationGraphFocus = (
  activeIds: Set<string>,
  visitedIds: Set<string>,
  anchorOrder: NarrationGraphAnchor[] | null,
  frame: number,
): void => {
  if (!anchorOrder) return;
  let spokenId: string | null = null;
  let spokenIndex = -1;
  for (let i = 0; i < anchorOrder.length; i += 1) {
    if (anchorOrder[i].at > frame) break;
    spokenId = anchorOrder[i].id;
    spokenIndex = i;
  }
  if (!spokenId) return;
  activeIds.clear();
  activeIds.add(spokenId);
  for (let i = 0; i < spokenIndex; i += 1) visitedIds.add(anchorOrder[i].id);
};

/** reveal 只负责“出现”，不负责“此刻看谁”；有旁白锚点时始终保留单一焦点。 */
const buildBeatActiveIds = (
  spokenId: string | null,
  focusId: string | null | undefined,
  revealedIds: Array<string | null | undefined>,
  narrationAnchored: boolean,
): string[] => {
  const ids: string[] = [];
  const primary = spokenId || focusId;
  if (primary) ids.push(primary);
  if (!narrationAnchored) {
    for (const id of revealedIds) {
      if (id && ids.indexOf(id) < 0) ids.push(id);
    }
  }
  return ids;
};

const isRedundantSceneCaption = (caption: string, title: string): boolean => {
  const key = (value: string) =>
    value.replace(/[，。！？、,:;.!?\s]/g, "").replace(/家|壳/g, "");
  const a = key(caption);
  const b = key(title);
  // 只隐藏归一化后完全相同的近义标题；子串包含关系会误删“每只蜗牛的花纹都不一样”这类有效信息。
  return !!a && a === b;
};

const SceneGraphStage: React.FC<{ scene: GeneratedScene; duration: number }> = ({
  scene,
  duration,
}) => {
  const frame = useLocalFrame();
  const graph = scene.sceneGraph as SceneGraphView;
  // 关系图在旁白停顿时也要保持生命感。只动单个小卡片，在 720p 兼容成片上
  // 仍可能被 freezedetect 判定为大面积冻结；整张图缓慢漂浮 4px 并轻微呼吸，
  // 连线、容器和所有节点一起变化，不改变教学关系或尺寸对比。
  const graphDriftY = Math.sin(frame / 18) * 4;
  const graphBreath = 1 + Math.sin(frame / 36) * 0.003;
  const sceneTitle = scene.onScreenText || scene.title;
  const icons = scene.graphIcons || {};
  const crackFrame = narrationCueFrame(scene, /啄裂|裂纹|啄破|crack/i);
  const crackNodeId =
    crackFrame === null
      ? undefined
      : graph.nodes.find((node) => {
          const icon = String(icons[node.id] || "");
          if (/snail-retracted|snail-shell-cracked/.test(icon)) return true;
          return /缩进|躲进|retract|hide/i.test(String(node.label || "")) && /蜗牛|snail/i.test(
            String(node.subject || node.label || ""),
          );
        })?.id;
  const layout = layoutGraph(graph);
  const count = Math.max(1, graph.nodes.length);
  const warmup = 18;
  /**
   * 这一屏的叙事进度 0→1：扣掉入场和收尾，中间的才是"讲解"发生的时间。
   * 它单调推进、不回头、有终态，所以符号和尺寸能跟着讲解走完，
   * 而不是播完入场动画就停在原地空转。
   */
  const storyStart = warmup;
  const storyEnd = Math.max(storyStart + 40, duration - 28);
  const storyProgress = Math.max(0, Math.min(1, (frame - storyStart) / (storyEnd - storyStart)));
  // 每个节点自己的动作时间窗（后端按词边界算好）。缺省或探针关掉时退回整屏均摊。
  const cueWindows: Record<string, { start: number; end: number }> =
    scene.anchorSigns === false ? {} : scene.actionAnchors || {};

  // 光点沿箭头前进：走到哪个节点，哪个节点亮起来。这就是"状态变化"——
  // 画面不再是一次性排好版就静止，而是持续看得出"事情正在发生"。
  //
  // 它原来挂在 storyProgress 上：光点按整屏时钟匀速走，"到达某节点"的那一帧与旁白
  // 念到这个词没有任何关系。挂词之后一条边 = "从 A 说到 B 的那段话"，走到 B 的那一帧
  // 正好是念到 B 的那一帧。这件事比节点自己的动作更要紧：光点决定谁亮着，
  // 而"亮着"就是孩子在看的那个概念——提前亮就是提前把注意力搬走。
  //
  // 三条边界：
  // 1. 边的时间窗由节点的 cueWindows 反推；任一环节缺词就整条路径回退时钟驱动，
  //    不做部分下发——半条挂词、半条挂钟，画面上会出现两套节奏。
  // 2. 一段短于 FLOW_MIN_SEG 帧（0.4s）看不清"经过了什么"，同样回退。
  // 3. 循环关系的最后一段（回到起点）在旁白里没有对应的"到达"，落在本屏收尾帧上。
  const flowCueOn = scene.flowAnchors !== false;
  const cueSpokenFrames = flowCueOn
    ? Object.keys(cueWindows)
      .map((id) => cueWindows[id].start)
      .sort((a, b) => a - b)
    : [];
  /** 旁白在这帧之前最后念到的是哪一帧——它是"这一条边从哪里动身"的起点 */
  const spokenBefore = (f: number): number | null => {
    let prev: number | null = null;
    for (let i = 0; i < cueSpokenFrames.length; i += 1) {
      if (cueSpokenFrames[i] < f - 1) prev = cueSpokenFrames[i];
      else break;
    }
    return prev;
  };
  /** 一条路径的到达时刻表：stops[0] 动身，stops[i+1] 到达 target[i]。任一环不成立返回 null */
  const flowStops = (flow: GraphFlow): number[] | null => {
    if (!flowCueOn) return null;
    const targets = flow.target;
    if (!targets || targets.length === 0) return null;
    // 路径段数与到达节点数必须一一对应，否则 t 与 stops 无法逐段对齐
    if (flow.edges.length !== targets.length) return null;
    const arrive = (id: string): number | null => (cueWindows[id] ? cueWindows[id].start : null);
    const first = arrive(targets[0]);
    if (first === null) return null;
    // group 是"归入"：成员被点名的那一刻从成员出发，飞到类别被点名的那一刻落地。
    // split（散开）、chain/cycle（推进）是另一个方向：上一个被念到的节点就是出发地，
    // 到达帧由落点自己的词给出。两者不能共用一个 depart 推导——
    // group 的落点（类别）在旁白末尾才出现，按"上一个被念到的节点"推，
    // 三条路径会全部挤到同一帧出发、同一帧到达，错开走的收益被整块抹掉。
    if (flow.focus && flow.focus[0] && flow.focus[0] !== targets[0]) {
      const depart = arrive(flow.focus[0]);
      const land = arrive(targets[0]);
      if (depart === null || land === null) return null;
      if (land - depart < FLOW_MIN_SEG) return null;
      return [depart, land];
    }
    const depart = spokenBefore(first);
    if (depart === null) return null;
    const stops: number[] = [depart];
    for (let i = 0; i < targets.length; i += 1) {
      if (flow.loop && i === targets.length - 1) {
        stops.push(Math.max(stops[stops.length - 1] + FLOW_MIN_SEG, storyEnd));
        continue;
      }
      const at = arrive(targets[i]);
      if (at === null) return null;
      stops.push(at);
    }
    for (let i = 1; i < stops.length; i += 1) {
      if (stops[i] - stops[i - 1] < FLOW_MIN_SEG) return null;
    }
    return stops;
  };
  /**
   * 帧 → 路径参数 t。按每条边的时长分段、边内线性，所以"一条边正好走完一段话"；
   * t 的区间边界按边长归一，光点仍贴着箭头走，不另走一条看不见的线。
   */
  const tAtStops = (flow: GraphFlow, stops: number[]): number => {
    const lengths = flow.edges.map(edgeLength);
    const total = lengths.reduce((a, b) => a + b, 0) || 1;
    const bounds: number[] = [0];
    let acc = 0;
    for (let i = 0; i < lengths.length; i += 1) {
      acc += lengths[i];
      bounds.push(acc / total);
    }
    if (frame <= stops[0]) return 0;
    for (let i = 0; i < stops.length - 1; i += 1) {
      if (frame <= stops[i + 1]) {
        const span = Math.max(1, stops[i + 1] - stops[i]);
        const u = (frame - stops[i]) / span;
        return bounds[i] + u * (bounds[i + 1] - bounds[i]);
      }
    }
    // 走完一整条路径：循环关系继续一圈一圈转，其余停在终点
    if (flow.loop) {
      return (1 + (frame - stops[stops.length - 1]) / FLOW_PERIOD) % 1;
    }
    return 1;
  };

  const flowCount = layout.flows.length;
  const tokens = layout.flows.map((flow, index) => {
    const stops = flowStops(flow);
    if (stops) {
      const t = tAtStops(flow, stops);
      // 讲完之后循环关系还会继续转（"一圈又一圈"），但高亮不能再跟着转：
      // 转一圈 2.8 秒，被点亮的节点每 21 帧换一个，孩子会以为刚讲完的概念又开始了。
      // 转完第一圈就把焦点钉在最后讲到的那个概念上，光点继续绕只是"还在循环"的提示。
      const done = flow.loop && frame >= stops[stops.length - 1];
      return {
        flow,
        t,
        anchored: true,
        done,
        finalId: done ? flow.target[flow.target.length - 2] || flow.target[0] : "",
        alpha: flow.loop ? 0.95 : t < 0.94 ? 1 : Math.max(0, (1 - t) / 0.06),
        point: flowPoint(flow, t),
      };
    }
    if (flow.loop) {
      // 循环关系（水循环）本来就无止境，按固定周期一直转是对的
      const raw = (frame - warmup) / FLOW_PERIOD;
      const t = ((raw % 1) + 1) % 1;
      return { flow, t, anchored: false, done: false, finalId: "", alpha: 0.95, point: flowPoint(flow, t) };
    }
    // 多条独立路径（split 散开 / group 聚拢）必须错开走。
    // 原来所有路径共用一个 storyProgress：5 条光点同时出发、同时到达，
    // 5 个部件在同一帧一起亮起来——整屏从头到尾只有 1 个视觉事件。
    // 实测中段 140 帧里只有 1 帧有明显变化，这就是"呆板"的直接来源。
    // 单条路径（chain，一环扣一环）保持原来的"整屏一次走完"，不能被切开。
    const spread = flowCount > 1 ? 0.58 : 0;
    const slot = flowCount > 1 ? spread / flowCount : 0;
    const begin = index * slot;
    const span = Math.max(0.3, 1 - spread);
    const t = Math.max(0, Math.min(1, (storyProgress - begin) / span));
    return {
      flow,
      t,
      anchored: false,
      done: false,
      finalId: "",
      alpha: t < 0.94 ? 1 : Math.max(0, (1 - t) / 0.06),
      point: flowPoint(flow, t),
    };
  });
  const activeIds = new Set<string>();
  const visitedIds = new Set<string>();
  /**
   * 星形拓扑（split/group）里，"谁亮着"不能由光点推断——一屏上是 N 条互不相交的路径，
   * 每条只管自己那一个成员。
   *
   * group 的箭头是"成员 → 类别"，光点全部落在类别上，于是实测出来：
   * 三个成员（苹果、香蕉、葡萄）从头到尾 0 帧被点亮过，而"水果"从入场结束第 18 帧
   * 就亮着，比旁白念到它（第 71 帧）早 53 帧——整整 1.8 秒的注意力挂在一个还没讲的词上。
   *
   * 这里的口径改成"旁白念到谁，谁就亮"：按被念到的先后排一次序，取本帧之前最后一次点名。
   * 光点退回它本来的职责——"归入/散开"的手势，不再兼任焦点调度。
   * 只有全部节点都能锚定时才这样走；有节点没被念到（旧缓存）就整体回退光点推导，
   * 不做部分下发：半屏挂词半屏挂钟，画面上是两种节奏同时存在。
   */
  const starRelation = graph.relation === "split" || graph.relation === "group";
  /**
   * 节点按"被念到的先后"排好的表；覆盖率不够时是 null。
   * 星形拓扑用它决定谁亮着；带拍的分镜用它决定焦点落在谁身上（见下面的 beats 分支）。
   *
   * 门槛是"能不能定位到词"，不是"一个不漏"：单字节点（云、风、雨）在旁白里出现
   * 两次以上时，逐字匹配会静默挂错位置，锚点建设本来就跳过它——要求全命中等于让
   * 这类场景永远用不上按词调度。所以按覆盖率放行：70% 以上的节点能定位就按词走，
   * 定位不到的那个保持"没被讲到"的状态（旁白里确实没有它，亮它才是错的）。
   */
  const anchoredNodes = graph.nodes.filter((node) => cueWindows[node.id]);
  const anchorOrder =
    scene.anchorSigns !== false &&
    anchoredNodes.length >= 2 &&
    anchoredNodes.length >= Math.ceil(graph.nodes.length * 0.7)
      ? anchoredNodes
          .map((node) => ({ id: node.id, at: cueWindows[node.id].start }))
          .sort((a, b) => a.at - b.at)
      : null;
  const starSpoken = starRelation ? anchorOrder : null;
  /**
   * 星形成员"同时被点名"的合并。
   *
   * 旁白并列列举（「苹果、香蕉和葡萄」）时，词与词只隔 15-22 帧——逐个交棒的话
   * 每个成员只亮半秒，孩子还没看清就换人了，看起来只是闪了一下。这类写法提示词
   * 压不住（实测规则上线前后"间隔 <36 帧"的相邻对都是 27-28%，见
   * scripts/probe-star-cadence.ts），所以在画面上兜：连着念出来的一组名字一起亮，
   * 这更接近"孩子听到的是一串名字"这件事本身。
   *
   * 阈值 26 帧（0.87 秒）：真实配音下"纯名单"的相邻间隔是 15-23 帧、"每项带半句"是
   * 30-36 帧、"每项整句"是 73-83 帧。26 帧落在两档之间的空档里，只吃纯名单那一档。
   * 取 20 帧会漏：s5「苹果、香蕉和葡萄」里苹果@1、香蕉@24 相隔 23 帧，第一个名字
   * 仍会单独闪 23 帧才轮到另外两个。
   */
  const STAR_MERGE_GAP = 26;
  const starGroups = starSpoken
    ? starSpoken.reduce<Array<{ ids: string[]; at: number; lastAt: number }>>((groups, item) => {
        const prev = groups[groups.length - 1];
        // 跟"组里上一个名字"比，不是跟组首比：三个名字依次隔 23/16 帧时，跟组首比
        // 会让第三个掉出组去（40-1=39），结果第一个名字单独亮、后两个一起亮。
        if (prev && item.at - prev.lastAt < STAR_MERGE_GAP) {
          prev.ids.push(item.id);
          prev.lastAt = item.at;
        } else {
          groups.push({ ids: [item.id], at: item.at, lastAt: item.at });
        }
        return groups;
      }, [])
    : null;
  /**
   * 成员卡片的入场帧：按"这个词被念到"倒推，而不是按 8/20/30/40 的固定阶梯排队。
   * 实测「都是水果」：香蕉第 24 帧被念到，卡片第 30 帧才起步、飞到落位在第 48 帧——
   * 这个词整句讲完了，画面上还没有这张卡（测量里连一次亮起都读不到）；
   * 葡萄晚 17 帧；苹果的作品在第 1 帧，卡片第 20 帧才入场，一次都没亮过。
   * 只在会晚于点名时才提前（min 比较），split 那种"先把整体摊开"的节奏不变。
   */
  const cueEnterAt: Record<string, number> = {};
  if (starRelation && flowCueOn) {
    const span = 20; // 从远处飞入的 spring 约 20 帧落位
    layout.items.forEach((item, index) => {
      const cue = cueWindows[item.node.id];
      // 第一个节点是这一屏的主题（整体/类别），画面得先立起来
      if (!cue || index === 0) return;
      const at = Math.max(0, cue.start - span);
      if (at < item.delay) cueEnterAt[item.node.id] = at;
    });
  }
  if (starGroups) {
    let spokenGroup = -1;
    for (let i = 0; i < starGroups.length; i += 1) {
      if (starGroups[i].at <= frame) spokenGroup = i;
      else break;
    }
    // 不套入场门槛（warmup）：星形拓扑的第一个词往往就是全片第一个字
    // （"苹果、香蕉和葡萄…"里「苹果」在旁白第 1 帧），等入场结束再点亮，
    // 第一个成员只剩几帧亮着就交棒了。这里提前点亮不会露馅——
    // 卡片自己还在飞入，亮着的胶囊只会跟着卡片一起进场。
    // 连着念出来的一组（间隔 <20 帧）整组一起亮：这段声音是一口气说完的，
    // 画面上分成三次闪烁反而不对。
    if (spokenGroup >= 0) {
      starGroups[spokenGroup].ids.forEach((id) => activeIds.add(id));
    }
    // 点过名的退到"讲过了"档：成员一个个沉下去，画面能看出"已经归进去几个"
    for (let i = 0; i < Math.max(0, spokenGroup); i += 1) {
      starGroups[i].ids.forEach((id) => visitedIds.add(id));
    }
  } else if (frame >= warmup) {
    tokens.forEach((token) => {
      if (token.done) {
        // 第一圈已经走完：焦点钉在最后讲到的概念上，光点继续转但不改高亮
        if (token.finalId) activeIds.add(token.finalId);
        return;
      }
      const seg = Math.max(0, Math.min(token.flow.target.length - 1, token.point.segment));
      // 时钟驱动时走到一段的一半才把高亮交给下一个节点：不这么做，光点刚离开 A
      // 就把 B 点亮，看起来像"还没讲到就抢先发光"。
      // 挂词驱动时改成"到达才点亮"——到达那一刻就是这个词被念出来的那一刻，
      // 提前半段点亮等于把注意力提前搬到一个还没讲的概念上。
      // 高亮的对象取 focus（这条路径讲的是谁），不是 target（箭头落在哪）：
      // group 两者相反，用 target 会让类别一路霸屏、成员一次不亮。
      // 只在挂词驱动时才换口径——时钟驱动必须与改动前逐像素一致（老任务重渲不变）。
      const focusIds = token.anchored && token.flow.focus ? token.flow.focus : token.flow.target;
      const fromId = seg === 0 ? graph.nodes[0].id : focusIds[seg - 1];
      const toId = focusIds[seg];
      const handoff = token.anchored ? 0.999 : 0.5;
      const target = token.point.local >= handoff ? toId : fromId;
      if (target) activeIds.add(target);
      // 走过的节点留一道细边：画面能累积出"已经讲到第几步"
      if (!token.flow.loop) {
        token.flow.target.slice(0, seg).forEach((id) => visitedIds.add(id));
        // split/group 的路径只有一段（target 只有一个元素），seg 恒为 0，
        // 上面那句永远不触发。补一条"走到终点即讲完"，否则每次切换都像从头开始。
        if (token.t >= 0.995) visitedIds.add(toId);
      }
    });
  }
  // 没有路径的关系（compare / split）靠逐个点亮来做对照。
  // 原来这里写死除以 2：200 帧的场景 5 个节点只有前 2 个被点亮过，
  // 后 3 个从头到尾停在"没讲到"的状态——一半内容没被强调过，画面也自然停住了。
  if (layout.flows.length === 0) {
    const half = Math.max(30, (duration - warmup) / Math.max(1, count));
    const index = frame < warmup ? 0 : Math.floor((frame - warmup) / half) % count;
    const current = Math.min(count - 1, index);
    activeIds.add(graph.nodes[current].id);
    // 讲过的留一道细边，画面能累积出"讲到第几个了"；否则每一拍都像重新开始
    for (let i = 0; i < current; i += 1) visitedIds.add(graph.nodes[i].id);
  }
  // 焦点与流光分开：即使图上节点顺序和旁白不同、流光退回时钟，当前讲解对象
  // 仍必须跟着真实词边界走。总结幕尤其容易“四张卡一直等权”，孩子不知道此刻
  // 该看哪一张。星形拓扑有独立的并列分组规则，不在这里覆盖。
  if (anchorOrder && !starRelation) {
    applyNarrationGraphFocus(activeIds, visitedIds, anchorOrder, frame);
  }
  // split/group 的第一个节点是这一屏的主题（「大树由这些组成」里的"大树"）。
  // 焦点转到部件之后它会落到"还没讲到"那一档，跟着一起缩到 0.86——
  // 主题跟着配角退场是错的，至少保住"讲过了"的档位。
  // 挂词驱动时这条兜底反而错：group 的类别排在旁白最后（"它们都是水果"），
  // 还没念到就先标成"讲过了"等于提前给它降档。交给上面的顺序判定即可。
  if (!starSpoken && (graph.relation === "split" || graph.relation === "group")) {
    visitedIds.add(graph.nodes[0].id);
  }

  // ---- beats 解释器分支 ----
  // 分镜带句级编排时，焦点/揭示/入场全部改由拍驱动；上面的光点推导只服务
  // 无 beats 的旧分镜（已缓存任务重渲逐像素不变的回归边界）。
  const bs = beatStateAt(scene, frame);
  const beatDelays: Record<string, number> = {};
  const edgeGate = new Map<GraphEdge, number>();
  let beatDot: { x: number; y: number } | null = null;
  const cameraCues =
    scene.cameraCues && scene.cameraCues.length > 0
      ? scene.cameraCues
      : deriveCameraCues(scene.choreography ? scene.choreography.beats : [], {
          ageAmplitude: bs ? bs.amplitude : 1,
        });
  let pushK = 0;
  let pushOrigin = "center center";
  if (bs) {
    activeIds.clear();
    visitedIds.clear();
    const cur = bs.current;
    /**
     * 这一帧旁白念到的是谁。拍解释器只拿它决定"谁亮着、光点停哪"：
     * 一拍往往覆盖好几句话，而 beat.focus 只能写一个主体——
     * 实测 a1（8 句 / 2 拍）的第 2 拍覆盖 5 句、focus 写的是「雨滴」，
     * 于是「水汽」「白云」从头到尾 0 帧亮起，而「雨滴」在旁白第 126 帧就亮、
     * 一直到第 244 帧才真的念到它。
     * 拍仍然负责怎么演（动效、揭示、入场、相机），只是不再兼任焦点调度。
     */
    let spokenNow: string | null = null;
    if (anchorOrder) {
      for (const item of anchorOrder) {
        if (item.at <= frame) spokenNow = item.id;
        else break;
      }
    }
    const activeNow = buildBeatActiveIds(
      spokenNow,
      cur ? resolveFocusId(graph, cur.focus) : null,
      cur ? (cur.reveal || []).map((name) => resolveFocusId(graph, name)) : [],
      !!anchorOrder,
    );
    activeNow.forEach((id) => activeIds.add(id));
    // 讲过/揭示过的退到"已讲"档，但当前拍正在讲的不算讲过
    bs.spoken.forEach((name) => {
      const id = resolveFocusId(graph, name);
      if (id && !activeIds.has(id)) visitedIds.add(id);
    });
    bs.revealed.forEach((name) => {
      const id = resolveFocusId(graph, name);
      if (id && !activeIds.has(id)) visitedIds.add(id);
    });
    // 按词走时，"已经念过的"由词决定：念过但此刻不是焦点的退到"已讲"档
    if (spokenNow && anchorOrder) {
      for (const item of anchorOrder) {
        if (item.at <= frame && item.id !== spokenNow) visitedIds.add(item.id);
      }
    }
    if (graph.relation === "split" || graph.relation === "group") {
      visitedIds.add(graph.nodes[0].id);
    }
    // 入场 gating：节点第一次被 reveal/focus 的那一拍才弹出来。
    // stagger 拍内再按序错开 7 帧——"一个接一个"而不是"一起亮"。
    // 没被任何拍提到的节点不写 delay，沿用 item.delay 正常入场（当背景陪衬）。
    for (const b of scene.choreography ? scene.choreography.beats : []) {
      const names = (b.reveal || []).slice();
      if (b.focus) names.push(b.focus);
      names.forEach((name, i) => {
        const id = resolveFocusId(graph, name);
        if (!id) return;
        const at = b.startFrame + (b.motion === "stagger" ? i * 7 : 0);
        if (beatDelays[id] === undefined || at < beatDelays[id]) beatDelays[id] = at;
      });
    }
    // 焦点滑移点： replaces 多条流光。讲到谁，光点就从上一个主体滑到谁身上，
    // 18 帧 smoothstep——比瞬移看得清"焦点转移"，比沿边流光更贴旁白。
    // 停靠在卡片右上角而不是中心：中心会被卡片自己盖住，光点等于没画。
    // 有锚点时"讲到谁"就是旁白此刻念到的那个词（spokenNow），不是拍里写的 focus——
    // 一拍覆盖多句时，focus 只能写一个，光点会一路停在一个还没被念到的节点上。
    if (cur || spokenNow) {
      const curId = spokenNow || (cur ? resolveFocusId(graph, cur.focus) : undefined);
      const curItem = curId ? layout.items.find((it) => it.node.id === curId) : undefined;
      if (curItem) {
        const all = scene.choreography ? scene.choreography.beats : [];
        const prev = cur && bs.idx > 0 ? all[bs.idx - 1] : null;
        // 出发地：上一个被念到的节点（按词）或上一拍的焦点（按拍）
        let prevId: string | undefined;
        if (spokenNow && anchorOrder) {
          const at = anchorOrder.findIndex((item) => item.id === spokenNow);
          prevId = at > 0 ? anchorOrder[at - 1].id : undefined;
        } else {
          prevId = prev ? resolveFocusId(graph, prev.focus) : undefined;
        }
        const prevItem = prevId ? layout.items.find((it) => it.node.id === prevId) : undefined;
        const corner = (it: GraphItem) => ({ x: it.x + it.size * 0.62, y: it.y - it.size * 0.62 });
        const from = corner(prevItem || curItem);
        const to = corner(curItem);
        // 滑移窗口：按词时从"这个词被念到"起算，按拍时从拍开场起算
        const glideFrom = spokenNow && cueWindows[spokenNow] ? cueWindows[spokenNow].start : cur ? cur.startFrame : 0;
        const glide = Math.max(0, Math.min(1, (frame - glideFrom) / 18));
        const ease = glide * glide * (3 - 2 * glide);
        let x = from.x + (to.x - from.x) * ease;
        let y = from.y + (to.y - from.y) * ease;
        // orbit：光点绕主体小幅公转，表示"围着它看"（行星绕太阳这类）
        if (cur && cur.motion === "orbit") {
          x += Math.cos(frame / 9) * 14;
          y += Math.sin(frame / 9) * 14;
        }
        beatDot = { x, y };
        // camera-push：整屏向焦点缓慢推近，幅度与节奏由镜头 cue 统一派生
        if (cur && cur.motion === "camera-push") {
          pushK = cameraCuePushAt(cameraCues, frame);
          pushOrigin = curItem.x + "px " + curItem.y + "px";
        }
      }
    }
    // 连线跟揭示走：两端都入场了箭头才画出来，否则箭头指向一片空白
    for (const flow of layout.flows) {
      let gate = 0;
      for (const id of flow.target) {
        const it = layout.items.find((x) => x.node.id === id);
        const at = beatDelays[id] !== undefined ? beatDelays[id] : it ? it.delay : 0;
        if (at > gate) gate = at;
      }
      for (const e of flow.edges) edgeGate.set(e, gate);
    }
  }

  const stage = (
    <>
      <svg
        width={1920}
        height={1080}
        viewBox="0 0 1920 1080"
        style={{ position: "absolute", inset: 0 }}
      >
        {layout.container ? (
          <rect
            x={layout.container.x}
            y={layout.container.y}
            width={layout.container.w}
            height={layout.container.h}
            rx={40}
            fill="rgba(255,255,255,0.28)"
            stroke={scene.accentColor}
            strokeWidth={3}
            strokeDasharray="18 14"
            opacity={0.7}
          />
        ) : null}
        {layout.divider ? (
          <line
            x1={layout.divider.x}
            y1={layout.divider.y1}
            x2={layout.divider.x}
            y2={layout.divider.y2}
            stroke="rgba(18, 48, 24, 0.42)"
            strokeWidth={6}
            strokeDasharray="18 18"
          />
        ) : null}
        {layout.edges.map((edge, i) =>
          bs ? (
            <g
              key={"e" + i}
              opacity={Math.max(0, Math.min(1, (frame - (edgeGate.get(edge) || 0)) / 12))}
            >
              <GraphConnector edge={edge} accent={scene.accentColor} />
            </g>
          ) : (
            <GraphConnector key={"e" + i} edge={edge} accent={scene.accentColor} />
          ),
        )}
        {bs
          ? null
          : tokens.map((token, i) => {
            const head = token.point;
            const trail = [1, 2, 3].map((k) => flowPoint(token.flow, Math.max(0, token.t - k * 0.04)));
            return (
              <g key={"t" + i} opacity={token.alpha}>
                {trail.map((p, k) => (
                  <circle key={k} cx={p.x} cy={p.y} r={11 - k * 2.2} fill={scene.accentColor} opacity={0.3 - k * 0.08} />
                ))}
                <circle cx={head.x} cy={head.y} r={20} fill={scene.accentColor} opacity={0.16} />
                <circle cx={head.x} cy={head.y} r={12} fill="#ffffff" opacity={0.95} />
                <circle cx={head.x} cy={head.y} r={7} fill={scene.accentColor} />
              </g>
            );
          })}
      </svg>
      {layout.items.map((item) => (
        <GraphBadge
          key={item.node.id}
          item={item}
          iconSrc={icons[item.node.id]}
          warningIconSrc={
            crackNodeId === item.node.id
              ? "assets/lesson/animals/snail-shell-cracked.svg"
              : undefined
          }
          warningFrame={crackNodeId === item.node.id ? crackFrame ?? undefined : undefined}
          accent={scene.accentColor}
          active={activeIds.has(item.node.id)}
          visited={visitedIds.has(item.node.id)}
          equalScale={graph.relation === "compare"}
          storyProgress={storyProgress}
          cueWindow={cueWindows[item.node.id] || null}
          enterAt={cueEnterAt[item.node.id]}
          beat={
            bs && bs.current
              ? {
                motion: activeIds.has(item.node.id) ? bs.current.motion : "focus-ring",
                beatProgress: bs.beatProgress,
                popFrame: bs.popFrame,
                amplitude: bs.amplitude,
                delayOverride: beatDelays[item.node.id],
              }
              : null
          }
        />
      ))}
      {bs && beatDot ? (
        // 顶层光点：画在卡片之上才不会被焦点卡自己盖住（停靠在卡片右上角外）
        <svg
          width={1920}
          height={1080}
          viewBox="0 0 1920 1080"
          style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        >
          <circle cx={beatDot.x} cy={beatDot.y} r={20} fill={scene.accentColor} opacity={0.16} />
          <circle cx={beatDot.x} cy={beatDot.y} r={12} fill="#ffffff" opacity={0.95} />
          <circle cx={beatDot.x} cy={beatDot.y} r={7} fill={scene.accentColor} />
        </svg>
      ) : null}
      {graph.caption && !isRedundantSceneCaption(graph.caption, sceneTitle) ? (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 132,
            display: "flex",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              borderRadius: 16,
              background: "rgba(255,255,255,0.82)",
              padding: "6px 28px",
              fontSize: 32,
              fontWeight: 900,
              color: scene.accentColor,
            }}
          >
            {graph.caption}
          </div>
        </div>
      ) : null}
    </>
  );

  return (
    <AbsoluteFill
      style={{
        transform: "translateY(" + graphDriftY + "px) scale(" + graphBreath + ")",
        transformOrigin: "center center",
      }}
    >
      {pushK > 0 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: "scale(" + (1 + pushK) + ")",
            transformOrigin: pushOrigin,
          }}
        >
          {stage}
        </div>
      ) : (
        stage
      )}
    </AbsoluteFill>
  );
};

/** 转场时长：12 帧 = 0.4s，短到不打断讲解，长到能看清是"推上来" */
const SCENE_SLIDE_FRAMES = 12;

const contractOfScene = (scene: GeneratedScene) =>
  scene.setting || (scene.props && scene.props.length) || scene.template === "action.track"
    ? {
        ...(scene.setting ? { setting: scene.setting } : {}),
        ...(scene.props && scene.props.length ? { props: scene.props } : {}),
        ...(scene.template === "action.track" && scene.templateParams
          ? { track: scene.templateParams as { cells: string[]; runner?: string; path?: number[]; highlight?: number[]; quote?: string } }
          : {}),
      }
    : undefined;

const NativeTemplateStage: React.FC<{ scene: GeneratedScene; duration: number }> = ({ scene, duration }) => {
  const contract = contractOfScene(scene);
  return (
  <AnimatedSceneRouter
    data={{
      title: scene.title,
      subtitle: scene.caption || scene.onScreenText,
      bgColor: scene.backgroundStyle === "plain" ? "#FFFFFF" : scene.backgroundStyle === "environment" ? "#F7FFF9" : "#FCFEFF",
      accentColor: scene.accentColor,
      layout: "hero",
      narration: scene.narration,
      durationFrames: duration,
      subtitlePages: scene.subtitlePages,
      characterAssets: scene.characterAssets,
      backgroundAssetSrc: scene.visualAssets?.backgroundAssetSrc,
      whiteboard: scene.whiteboard as TeachingSlide['whiteboard'],
      ...(contract ? { contract } : {}),
      animationTemplate: {
        id: scene.template as AnimationTemplateId,
        params: scene.templateParams || {},
      },
    }}
  />
  );
};

/**
 * 道具舞台：兑现契约声明的道具语义，但这一幕没有角色动作可演。
 *
 * 方案 §3.3 的让位顺序：原生模板（能力表能全部兑现）→ Puppet2D/道具舞台 →
 * action.* → 关系图 → 标准页。图板、关系图、三维舞台都不读 props，让它们
 * 压过契约等于"声明了却没画"（§0.2）。道具按与 Puppet2D 同一条投影摆上去：
 * 世界坐标 × ppu，标签向上避让。背景、标题和字幕仍由 SceneLayer 统一负责。
 */
const PropStage: React.FC<{
  scene: GeneratedScene;
  props: Array<{
    x: number;
    y: number;
    size: number;
    label?: string;
    /** 标签挂在整组道具的顶边中点，而不是某一份复制品的头顶 */
    labelAt?: { x: number; y: number };
    node: React.ReactNode;
  }>;
}> = ({ scene, props }) => {
  const frame = useLocalFrame();
  const world = normalizeWorld(scene.world);
  // 时段优先于场地外观：WorldLayer 画的是白天配方，夜/傍晚幕叠上去会自相矛盾。
  // 这种幕只用 SceneLayer 已按时段渲染的 SceneBackground。
  const tod = scene.setting?.timeOfDay;
  const showWorld = world && !scene.background && scene.visualAssets?.backgroundProvider !== "generated" && scene.visualAssets?.backgroundProvider !== "svgFallback" && (!tod || tod === "day");
  const boxes = props.map(propBounds);
  const bounds = unionAll(boxes);
  // 唯一一件立在地面的道具就是这一屏的教学主体，拉到特写；成组或承载在
  // 其他道具上的（树上的苹果、天上的月亮）用全景——但如果整屏只有一件
  // 地面道具、其余都挂在它身上，它就是主体，同样按特写取景（否则背景里
  // 的装饰树比"树上的苹果"还抢眼）。
  const declared = scene.props || [];
  const floorProps = declared.filter(
    (item) => item.place !== "on" && item.place !== "in",
  );
  const anchoredProps = declared.filter(
    (item) => item.place === "on" || item.place === "in",
  );
  const singleSubjectTree =
    floorProps.length === 1 &&
    anchoredProps.length > 0 &&
    anchoredProps.every((item) => item.anchor === floorProps[0].id);
  const soloProp =
    (declared.length === 1 &&
      declared[0].place !== "on" &&
      declared[0].place !== "in") ||
    singleSubjectTree;
  const shot: "wide" | "close" = soloProp ? "close" : "wide";
  const worldCamera = showWorld && world ? cameraForWorld(world, shot, bounds) : null;
  const baseFraming = worldCamera
    ? worldCamera
    : framingFor(
        // 没有场地时取景仍按道具自身的包围盒：被讲解的主体必须占据画面，
        // 而不是缩在角落等角色入场。
        { bounds, subjectHeight: Math.max(0.35, ...props.map((p) => p.size)) },
        shot,
      );
  // 纵向不许顶进标题带：标签画在道具上方，它的行高也要一起避让，否则
  // 最高一排标签会落进标题胶囊。这里把标签预留量并从可用高度里扣掉。
  const labelPad = props.some((p) => p.label) ? 46 : 0;
  const ppu = Math.min(
    baseFraming.ppu,
    (baseFraming.groundY - SUBJECT_TOP - labelPad) / Math.max(0.2, bounds.maxY),
  );
  const framing = { originX: baseFraming.originX, groundY: baseFraming.groundY, ppu };
  // 标签不许互相叠字：承载方（大树）与挂在它身上的子道具（苹果）的标签
  // 锚点只差一个字号的高度，两条都画就糊成一团。碰撞时保留更具体的一方
  // ——尺寸小的那个才是这一屏要讲的对象。
  const labelAnchorOf = (p: { x: number; y: number; size: number; labelAt?: { x: number; y: number } }) =>
    p.labelAt || { x: p.x, y: p.y + p.size / 2 + 0.02 };
  const labelWidthOf = (p: { label?: string }) => String(p.label || "").length * 34;
  const hiddenLabels = new Set<number>();
  {
    const order = props
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.label)
      .sort((a, b) => a.p.size - b.p.size);
    const kept: number[] = [];
    for (const cur of order) {
      const c = labelAnchorOf(cur.p);
      const collides = kept.some((ki) => {
        const k = labelAnchorOf(props[ki]);
        return (
          Math.abs(c.x - k.x) * ppu < (labelWidthOf(cur.p) + labelWidthOf(props[ki])) / 2 + 8 &&
          Math.abs(c.y - k.y) * ppu < 44
        );
      });
      if (collides) hiddenLabels.add(cur.i);
      else kept.push(cur.i);
    }
  }
  const accent = scene.accentColor || "#4d96ff";
  return (
    <AbsoluteFill style={{ overflow: "hidden" }}>
      {showWorld && world && worldCamera ? <WorldLayer world={world} camera={{ ...worldCamera, ppu }} frame={frame} /> : null}
      <svg
        width={1920}
        height={1080}
        viewBox="0 0 1920 1080"
        style={{ position: "absolute", inset: 0, overflow: "visible" }}
      >
        {props.map((p, i) => {
          const px = framing.originX + p.x * framing.ppu;
          const py = framing.groundY - p.y * framing.ppu;
          const sizePx = p.size * framing.ppu;
          return (
            <g key={"prop-" + i} transform={"translate(" + px + " " + py + ")"}>
              {/* node 的绘制盒子是 -80..80，按目标尺寸缩放 */}
              <g transform={"scale(" + sizePx / 160 + ")"}>{p.node}</g>
              {p.label && !hiddenLabels.has(i) ? (
                <text
                  x={p.labelAt ? (p.labelAt.x - p.x) * framing.ppu : 0}
                  y={p.labelAt ? (p.y - p.labelAt.y) * framing.ppu - 8 : -sizePx / 2 - 14}
                  textAnchor="middle"
                  fontSize={34}
                  fontWeight={900}
                  fill={accent}
                  stroke="#ffffff"
                  strokeWidth={6}
                  paintOrder="stroke"
                >
                  {p.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </AbsoluteFill>
  );
};

const SceneLayer: React.FC<{ scene: GeneratedScene; index: number; isLast: boolean }> = ({ scene, index, isLast }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const duration = Math.max(90, scene.durationFrames || 180);
  // 转场：新场景从画面下方推上来，把上一场整块顶走。
  // 试过"整层淡出到根底色"（原方案，实测每处切换亮度从 235 冲到 249、画面内容
  // 归零 3~4 帧）和"圆形遮罩从中心展开"（教学画面的主体就在中心，圆一开先把
  // 主体盖掉）。平移不挑内容位置，全程满屏，也不会两套标题/字幕叠在一起。
  const enterFade = index === 0 ? interpolate(frame, [0, 0.4 * fps], [0, 1], { extrapolateRight: "clamp" }) : 1;
  const tailFade = isLast
    ? interpolate(frame, [duration - 0.4 * fps, duration], [1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      })
    : 1;
  const slide = index === 0 ? 1 : interpolate(frame, [0, SCENE_SLIDE_FRAMES], [0, 1], { extrapolateRight: "clamp" });
  // 起手快、收尾稳：位移不匀才像"推上来"，匀速滑动会显得像掉帧
  const slideY = (1 - Math.pow(slide, 0.55)) * 1080;
  // 自己放完后被下一场顶上：屏内内容同步上移一屏，和下一场的入场拼成一次完整滚动
  const exitP = isLast
    ? 0
    : interpolate(frame, [duration, duration + SCENE_SLIDE_FRAMES], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      });
  const offsetY = Math.round(slideY - exitP * 1080);
  const enter = spring({ frame, fps, config: { damping: 16, stiffness: 110, mass: 0.9 } });
  const stageY = interpolate(enter, [0, 1], [74, 0]);
  const stageScale = interpolate(enter, [0, 1], [0.82, 1]);
  const titleY = interpolate(enter, [0, 1], [-28, 0]);
  const breath = 1 + Math.sin(frame / 24) * 0.008;
  const sway = Math.sin(frame / 40) * 0.9;
  // 关系图自带节点标签，屏幕上再叠一行同义文字只会干扰阅读。
  // 角色动作与解释性画板按“动作是否承载知识”取舍：走路、攀爬、双人接触等
  // 真实动作优先；只有 point/speak/hold 的主持式演出不能把整张关系图删掉。
  // 否则“找找螺旋”会只剩一只兔子，三个被讲解的螺旋全部消失（QA 实测 blocker）。
  const rawFigure = !!(scene.figure && scene.figure.shapes && scene.figure.shapes.length > 0);
  const rawGraph = !!(scene.sceneGraph && scene.sceneGraph.nodes && scene.sceneGraph.nodes.length >= 2);
  // 画板里的树叶/河流等环境锚点是这一幕的空间关系，演员舞台不会自动带上它们。
  // 这类画板不能被“walk”覆盖；只有不承载环境锚点的解释图才让位给真实动作。
  const figureHasEnvironment = (scene.figure?.shapes || []).some(
    (shape) => shape.kind === "subjectIcon" &&
      /树叶|叶片|叶子|树冠|树枝|大树|花朵|草地|河流|水面|云朵|太阳|leaf|tree|flower|grass|river|water|cloud|sun/i.test(
        String(shape.subject || ""),
      ),
  );
  const performanceMotions = scene.interaction
    ? scene.interaction.puppet?.sequence?.map((step) => step.motion) ||
      scene.interaction.vectorPerformance?.steps?.map((step) => step.motion) || [scene.interaction.verb]
    : [];
  /**
   * 契约声明的语义（状态/承载/数量/部位）只有会画道具的舞台能兑现。关系图、
   * 图板、三维舞台都不读 props；让它们按"动作是否承载知识"压过角色舞台，
   * "翻开绘本""树上的苹果"就只剩证据没有画面——违反 §0.2。所以声明了语义的幕，
   * 角色舞台优先。
   */
  const contractSemantics = semanticsOfContractView({
    ...(contractOfScene(scene) || {}),
    // 群像声明在 interaction.actors[].count 上，必须一并送进语义推导，
    // 否则声明了 count 的幕会被当成"无语义"，让位给关系图后只剩一个角色。
    ...(scene.interaction && scene.interaction.actors.length
      ? { interaction: { actors: scene.interaction.actors } }
      : {}),
  });
  const contractNeedsPropStage = hasSemantics(contractSemantics);
  const actionCarriesScene = contractNeedsPropStage || (!figureHasEnvironment && performanceMotions.some((motion) =>
    !["speak", "point", "hold", "wave", "cheer", "idle", "sit"].includes(motion)
  ));
  const hasInteraction =
    !!scene.interaction && (scene.interaction.actors || []).length > 0 &&
    (!(rawFigure || rawGraph) || actionCarriesScene);
  const hasFigure = !hasInteraction && rawFigure;
  // 三维舞台的准入：动作受支持，且后端已把坐标/资产解析成确定值。
  // 命中就取代 2D 演出；关掉（VIDEO_3D_STAGE=off 或依赖缺失）时同一分镜
  // 仍走 ActionStage 的降级分支，内容不变、只是没有接触关系。
  const action3d = hasInteraction ? scene.interaction!.action3d : undefined;
  // 声明了道具语义时，动作的"接触"要让位给能画出道具状态的 2D 舞台
  const use3d = !!action3d && !contractNeedsPropStage && ${JSON.stringify(STAGE_3D_MOTIONS)}.includes(action3d.motion);
  /**
   * 二维全身角色的准入。判断依据是"这一幕的动作需求有没有渲染器能演"，
   * 不是"哪个字段非空"：
   *  - 有 action3d 且受支持 → 3D（能演接触，优先）
   *  - 有 puppet → 2D 全身骨架（爬/走/入场，3D 没有实现也不需要）
   *  - 都没有但有人物交互 → 旧的徽章分支（handover/point，逐步淘汰）
   * 这条顺序改错就会出现"滑梯被降级成沿斜线平移"或"爬楼变成 emoji 卡片"。
   */
  const puppet = hasInteraction && !use3d ? scene.interaction!.puppet : undefined;
  const vectorPerformance = hasInteraction && !use3d ? scene.interaction!.vectorPerformance : undefined;
  /**
   * 动作舞台只演动作参与者。旁白点名却没上台的主角由装配层放进 bystanders，
   * 这里固定站在右下角；没有推导舞台（画板/原生模板/关系图）时不需要。
   */
  const bystanders =
    ((use3d && !!action3d) || !!vectorPerformance || !!puppet) &&
    scene.interaction &&
    Array.isArray(scene.interaction.bystanders)
      ? scene.interaction.bystanders.slice(0, 2)
      : [];
  /**
   * 舞台主体：可画的命名主体按主体尺寸站在表演者两侧。
   * 以前它们和画不出来的人名一起挤在右下角小药丸里（30px 图标），
   * 讲海星的课画面主体却只有小男孩——主体被呈现层降级成了角落提示。
   */
  const stageSubjects =
    ((use3d && !!action3d) || !!vectorPerformance || !!puppet) &&
    scene.interaction &&
    Array.isArray(scene.interaction.stageSubjects)
      ? scene.interaction.stageSubjects.slice(0, 2)
      : [];
  /**
   * 配角：声明演员表里没被动作舞台渲染的角色，站到动作旁边。
   * 欢呼类旁白让配角一起拍手——"小熊在旁边拍手欢呼"不能只剩一只熊。
   */
  const guests =
    ((use3d && !!action3d) || !!puppet) &&
    scene.interaction &&
    Array.isArray(scene.interaction.guests)
      ? scene.interaction.guests.slice(0, 2)
      : [];
  const guestMotion: MotionOp = /拍手|欢呼|鼓掌|加油/.test(
    (scene.narration || "") + " " + (scene.onScreenText || ""),
  )
    ? "clap"
    : "idle";
  const mood = scene.interaction ? scene.interaction.mood : undefined;
  const moodFrom = scene.interaction ? scene.interaction.moodFrom : undefined;
  const accent = scene.accentColor || "#4d96ff";
  // 3D 用冻结后的局部帧：收尾窗口里画面要钉住，不能自己继续动
  const stageFrame = useLocalFrame();
  // 气泡时间窗（帧）：与字幕共用同一条 TTS 时间轴。timed 时气泡只在这一句被念到的
  // 区间里显示；untimed（旧任务/无配音）由 Puppet2D 沿用 speechAt 比例回退。
  const bubbleWindow = speechWindowFor(
    scene,
    duration,
    scene.interaction ? scene.interaction.speech : undefined,
  );
  // 幕内逐句焦点：分镜把"每句讲谁"写进了 beats，表演舞台也按拍强调，
  // 否则三句旁白只有第一句有画面变化（任务 100 scene-3）。无 beats → null，
  // 渲染层退回整幕"标签是旁白子串"的旧判定。
  const focusCue = beatFocusAt(scene.choreography?.beats, stageFrame);
  const shellBeat = scene.snailShellStudy ? beatStateAt(scene, stageFrame) : null;
  const shellComparison = /每只|不一样|各不相同|different|variety/i.test(
    (scene.narration || "") + " " + (scene.onScreenText || ""),
  );
  const sceneTitle = scene.onScreenText || scene.title;
  // 顶部只保留一个标题；专用舞台内部已有解释文字，不再重复同义 onScreenText。
  const shellConcept = "";
  const hasGraph =
    !hasFigure && !hasInteraction && !!(scene.sceneGraph && scene.sceneGraph.nodes && scene.sceneGraph.nodes.length >= 2);
  const backgroundStyle = scene.backgroundStyle || "environment";
  const hasNativeTemplate =
    !!scene.template &&
    isKnownAnimationTemplate(scene.template) &&
    (scene.template !== "language.whiteboard-story" || !!scene.whiteboard);
  /**
   * 原生模板只有在能力表里声明能兑现本幕全部语义时才能演这一幕。模板读不到
   * contract、或者只兑现一部分，都得让位（§0.2、§3.3）——否则"同一条判断"
   * 在后端仲裁和渲染端各写一套，最终成片还是旧画面。
   */
  const hasNativeTemplateStage =
    hasNativeTemplate &&
    (!contractNeedsPropStage ||
      missingCapabilities(capabilityOf(scene.template), contractSemantics).length === 0);
  // 头像分支的取景盒子：贴地用底、离地 92%。徽章没有脚也没有地面，
  // 不算世界坐标，但它同样不能侵入标题带——位置与缩放都从这里来。
  const portrait = portraitFraming();
  // 指认幕的道具槽位：站哪边就把道具放另一边，别挡住角色。坐标与尺寸都不再手写
  /**
   * 指认幕的槽位：站哪边就摆另一边，别挡住角色。
   *
   * 尺寸不再取"统一道具高"（standHeight × 0.57），而是按这个道具自己的
   * 身高比算——苹果 0.1、桌子 0.55。它们以前一样高，孩子看到的是"苹果和
   * 桌子一样大"。间距也必须跟着尺寸走（propSlotForSize），否则小道具会
   * 飘在离角色半个身位的地方。
   */
  const pointSide: 1 | -1 =
    puppet && puppet.start && puppet.end && puppet.end[0] < puppet.start[0] ? -1 : 1;
  const pointSlot = propSlotForSize(
    pointSide,
    // 被指认的教学对象必须看得清。分镜常把蜗牛/叶子写成 0.1，实际只剩几十像素；
    // 对 point 场景设可见性下限，手持道具仍按真实比例，避免苹果被放大成西瓜。
    propSizeFor(Math.max(0.28, propRatioOf(scene, scene.interaction ? scene.interaction.propId : undefined))),
  );

  /** 从装配期的 art 直接取 glyph：state 的内页/内容物没有独立的 props 条目 */
  /** 同一个道具的绘制入口：几何 + 状态 + 部位编号都在 PropGlyphNode 这一条路径上 */
  const propNode = (id: string, label?: string) => (
    <PropGlyphNode scene={scene} id={id} label={label} frame={stageFrame} duration={duration} accent={accent} />
  );

  /** 声明为"拿在手里"的道具：单人手持时跟着手走，不占地面槽位 */
  const sceneHandProp = (scene.props || []).find((item) => item.place === "hand");
  /**
   * 手持道具的唯一来源：动作声明优先于 place。hold/handover/lift-together
   * 才是"这一秒拿着"的语义，place 只是这个道具在场地里的默认摆放；
   * 分镜把抱着的积木写成 floor 时，按 place 走就会把积木留在地上。
   */
  const carriedId = scene.interaction ? scene.interaction.carriedPropId : undefined;
  const carriedCount = scene.interaction ? scene.interaction.carriedCount : undefined;
  const sceneCarryProp = carriedId
    ? { id: carriedId, label: propLabelOf(scene, carriedId), count: carriedCount }
    : sceneHandProp;
  /** 穿戴类道具：跟着角色身体画，不能像地面道具一样摆地上 */
  const wornProps = (scene.props || [])
    .filter((item) => item.place === "worn" && item.id !== carriedId)
    .slice(0, 2)
    .map((item) => ({
      node: propNode(item.id, item.label),
      size: propSizeFor(propRatioOf(scene, item.id)),
      ...(item.count ? { count: item.count } : {}),
    }));

  /**
   * 场地里的道具（世界坐标）。三处合并，同一个 id 只摆一次：
   *  - 指认幕的被指物：站在哪边就摆另一边（pointSlot），别挡住角色；
   *  - 分镜声明的 floor 道具：左右交替排开，同侧后续道具从已占最外沿往外接；
   *  - 声明为 hand 的道具不在这里——它跟着手走（见下面的 carry）。
   *
   * 为什么用 place 判断"是不是声明的"：老分镜的 props 只有 {id,label}，
   * 没有 place 字段，于是这个循环一个都不会收，画面与改动前逐字节一致。
   */
  const stageProps = (() => {
    const list: Array<{
      x: number;
      y: number;
      size: number;
      label?: string;
      labelAt?: { x: number; y: number };
      node: React.ReactNode;
    }> = [];
    const used = new Set<string>();
    // 承载动作声明的道具由 carry 画在手里；再按 place 摆一份就是"手里一个、
    // 地上一个"的重复。分镜的 place 写错（抱着积木却写 floor）也不影响。
    const carriedId = scene.interaction ? scene.interaction.carriedPropId : undefined;
    if (carriedId) used.add(carriedId);
    /** 已摆放道具的世界位置：on/in 的子道具按承载方的真实盒子投影 */
    const placedProps = new Map<string, { x: number; y: number; size: number }>();
    /** 每侧已经占用的最外沿（世界 x）：同侧再摆道具时从它外面接着排 */
    const sideOuter = new Map<1 | -1, number>();
    const propId = scene.interaction ? scene.interaction.propId : undefined;
    // 幕级变量在这里读不出来：puppet 可能不存在（徽章/关系图/纯静态幕），
    // 直接 puppet.motion 会让"没有全身角色"的幕整片渲染失败。
    const motion = puppet ? puppet.motion : undefined;
    const sequence = (puppet && puppet.sequence) || [];
    const isPointing = motion === "point" || sequence.some((step) => step.motion === "point");
    const placeOf = (id?: string) => {
      if (!id) return undefined;
      const hit = (scene.props || []).find((item) => item.id === id);
      return hit ? hit.place : undefined;
    };
    /** 一件道具（含 count 复制品）在世界上占的横向宽度，与 pushPropCopies 同源 */
    const groupSpan = (item: { count?: number }, size: number): number => {
      const n = Math.max(1, Math.min(10, Math.round(Number(item.count) || 1)));
      if (n === 1) return size;
      const layout = countLayout(n);
      return layout.cols * size * Math.min(1, 3.2 / layout.cols) * 1.08;
    };
    /**
     * 显式 count 是数量的唯一来源：声明了 N 个就把同一份 glyph 摆 N 份。
     * 槽位来自 stage/count-layout（与 ActionScene 共享布局参数），这里投影到
     * 世界坐标：x 以原槽位为中心铺开，y 从地面往上叠行。
     * 标签只挂在整组一件上，但锚点是"整组顶边中点"——按第一份的头顶挂，
     * 既会让"五个苹果"看起来只有一个有名字，又会被别组道具盖住。
     */
    const pushPropCopies = (
      item: { id: string; label?: string; count?: number },
      base: { x: number; y: number; size: number },
      label: string,
    ) => {
      const n = Math.max(1, Math.min(10, Math.round(Number(item.count) || 1)));
      const glyph = propNode(item.id, item.label);
      if (n === 1) {
        list.push({
          ...base,
          ...(label ? { label, labelAt: { x: base.x, y: base.y + base.size / 2 + 0.02 } } : {}),
          node: glyph,
        });
        return;
      }
      const layout = countLayout(n);
      // 同行 3 个以内保持原尺寸；再多就缩小，避免 N 个道具把镜头拉得太远
      const copySize = base.size * Math.min(1, 3.2 / layout.cols);
      const gap = copySize * 1.08;
      const width = layout.cols * gap;
      const bottom = Math.max(0, base.y - base.size / 2);
      const groupTop = bottom + copySize + (layout.rows - 1) * gap + 0.02;
      const labelRow = Math.floor(layout.cols / 2);
      layout.slots.forEach((slot, i) => {
        const row = layout.rows === 1 ? 0 : i < layout.cols ? 0 : 1;
        list.push({
          x: base.x + (slot.x - 0.5) * width,
          y: bottom + copySize / 2 + (layout.rows - 1 - row) * gap,
          size: copySize,
          ...(i === labelRow && label
            ? { label, labelAt: { x: base.x, y: groupTop } }
            : {}),
          node: glyph,
        });
      });
    };
    // 指认幕：被指的东西必须画出来，否则"指着空气"比不指更差。
    // 串演幕同理——point 可能不在第一段，光看 puppet.motion 会漏掉道具。
    if (
      propId &&
      scene.setpiece !== "slide" &&
      placeOf(propId) !== "hand" &&
      isPointing
    ) {
      const carrierId = pointedLeafCarrier(
        scene.props || [],
        propId,
        propLabelOf(scene, propId),
        isPointing,
      );
      const carrierSize = carrierId
        ? Math.max(propSizeFor(propRatioOf(scene, carrierId)), pointSlot.size * 1.15)
        : 0;
      if (carrierId) {
        // 承载叶片先画、后画蜗牛；叶片不带文字标签，避免标签盖住壳面花纹。
        used.add(carrierId);
        list.push({
          x: pointSlot.x,
          y: carrierSize / 2,
          size: carrierSize,
          node: propNode(carrierId),
        });
      }
      used.add(propId);
      const pointed = (scene.props || []).find((item) => item.id === propId);
      pushPropCopies(
        pointed || { id: propId, label: propLabelOf(scene, propId) },
        {
          x: pointSlot.x,
          y: carrierSize > 0 ? carrierSize + pointSlot.size / 2 - 0.02 : pointSlot.y,
          size: pointSlot.size,
        },
        propLabelOf(scene, propId),
      );
      sideOuter.set(pointSide, pointSlot.x + (pointSide * groupSpan(pointed || {}, pointSlot.size)) / 2);
    }
    let slot = 0;
    for (const item of scene.props || []) {
      if (
        !item.place ||
        item.place === "hand" ||
        item.place === "worn" ||
        item.place === "on" ||
        item.place === "in"
      ) {
        continue;
      }
      if (used.has(item.id)) continue;
      used.add(item.id);
      const side: 1 | -1 = slot % 2 === 0 ? -1 : 1;
      // 尺寸按这个道具自己的身高比；同侧已经摆过东西时，从它的最外沿
      // 继续往外排。原来按"第几个槽位"推步长，不知道前一组是 N 份并排
      // （5 个苹果横宽 1.3），手这类第二组就会直接落在苹果上。
      const size = propSizeFor(propRatioOf(scene, item.id));
      const span = groupSpan(item, size);
      const desired = propSlotForSize(side, size).x;
      const x = floorSlotForGroup(side, desired, span, sideOuter.get(side));
      sideOuter.set(side, side < 0 ? x - span / 2 : x + span / 2);
      const base = propSlotForSize(side, size);
      const before = list.length;
      pushPropCopies(
        item,
        {
          x,
          y: base.y,
          size,
        },
        item.label || PROP_LABELS[item.id] || "",
      );
      if (list.length > before) {
        placedProps.set(item.id, { x: list[before].x, y: list[before].y, size });
      }
      slot += 1;
    }
    /**
     * on/in：子道具贴着承载方的真实盒子投影（挂点来自装配期的 alpha 几何）。
     * 承载方没画出来时仍留在"上方"而不是地面——把 on/in 悄悄退成 floor 是
     * 方案 §6.4 明确禁止的；缺几何的证据已经写在 contract.degradations。
     *
     * @sky 不是"一个点"，是一整条天空：月亮和星星若共用同一个高度，
     * 月亮会正好糊在中间那颗星星上。每个 @sky 组各占一条轨道，先声明的
     * 在上（月亮），后面的往下叠，互不覆盖。
     */
    const skyGroups = (scene.props || []).filter(
      (item) =>
        (item.place === "on" || item.place === "in") &&
        item.anchor === "@sky" &&
        !used.has(item.id),
    );
    const skyRows = skyBandRows(
      skyGroups.map((item) => propSizeFor(propRatioOf(scene, item.id))),
    );
    const skyBandY = new Map<string, number>();
    skyGroups.forEach((item, i) => skyBandY.set(item.id, skyRows[i]));
    for (const item of scene.props || []) {
      if (item.place !== "on" && item.place !== "in") continue;
      if (used.has(item.id)) continue;
      used.add(item.id);
      let size = propSizeFor(propRatioOf(scene, item.id));
      const slots =
        item.usage && item.usage.slots && item.usage.slots.length
          ? item.usage.slots
          : [{ x: 0.5, y: 0.12 }];
      const anchorId = item.anchor || "";
      const anchor = anchorId === "@sky" ? null : placedProps.get(anchorId);
      const centers = slots.map((point) => {
        if (anchorId === "@sky") {
          return {
            x: (point.x - 0.5) * 1.6,
            y: (skyBandY.get(item.id) ?? 1.35) - point.y * 0.35,
          };
        }
        if (anchor) {
          return {
            x: anchor.x + (point.x - 0.5) * anchor.size,
            y: anchor.y + anchor.size / 2 - point.y * anchor.size + size / 2,
          };
        }
        return { x: (point.x - 0.5) * 1.1, y: 0.95 };
      });
      // 挂点决定位置，字号必须认得这些挂点的间距：5 个苹果的原尺寸在
      // 半个树冠里放不下时，不收缩就会叠成一个红色团块。
      size = fitChildGlyphSize(size, centers);
      const minX = Math.min(...centers.map((c) => c.x - size / 2));
      const maxX = Math.max(...centers.map((c) => c.x + size / 2));
      const maxY = Math.max(...centers.map((c) => c.y + size / 2));
      const labelAt = { x: (minX + maxX) / 2, y: maxY + 0.02 };
      centers.forEach((center, i) => {
        list.push({
          x: center.x,
          y: center.y,
          size,
          ...(i === 0 && item.label ? { label: item.label, labelAt } : {}),
          node: propNode(item.id, item.label),
        });
      });
    }
    return list.length ? list : undefined;
  })();

  /**
   * 声明了道具语义、却没有角色动作/能力匹配的原生模板时，画面只剩道具可画。
   * 关系图和"标准页"都读不懂 place/anchor/count/state，让它们演这一幕就是 §0.2
   * 禁止的"写了没画"；这里排到它们前面。
   */
  const propStageProps =
    contractNeedsPropStage && !hasNativeTemplateStage && !hasInteraction ? stageProps : undefined;

  return (
    // 冻结在"子组件开始收尾淡出"之前（各组件都在 duration 前 ~12 帧起淡出）。
    // 钉在最后一帧反而会停在淡出的末态上，画面是半透明的。
    <FrameOverride.Provider value={isLast ? null : Math.max(0, duration - 14)}>
    <AbsoluteFill
      style={{
        opacity: Math.min(enterFade, tailFade),
        transform: offsetY !== 0 ? "translateY(" + offsetY + "px)" : undefined,
        backgroundColor: backgroundStyle === "environment" ? "#f7fff9" : "#fcfeff",
        overflow: "hidden",
      }}
    >
      {!hasNativeTemplateStage ? <SceneBackground scene={scene} /> : null}
      {/* 地面阴影只在有地面的环境背景里成立；中性背景没有地面，投影会变成"悬空的黑影" */}
      {!hasNativeTemplateStage && backgroundStyle === "environment" ? <GroundShadow scene={scene} duration={duration} /> : null}
      {scene.snailShellStudy ? (
        <SnailShellStudyStage
          mode={scene.snailShellStudy}
          frame={stageFrame}
          duration={duration}
          accent={accent}
          concept={shellConcept}
          comparison={shellComparison}
          treeRingComparison={/年轮|tree\s+rings?/i.test(
            (scene.narration || "") + " " + (scene.onScreenText || ""),
          )}
          houseAnalogy={/房子|房间|house|room/i.test(scene.narration || "")}
          badgeVisible={!!(shellBeat && shellBeat.current && (shellBeat.current.reveal || []).indexOf("observer-badge") >= 0)}
        />
      ) : hasNativeTemplateStage ? (
        <NativeTemplateStage scene={scene} duration={duration} />
      ) : propStageProps ? (
        <PropStage scene={scene} props={propStageProps} />
      ) : hasFigure ? (
        <FigureStage scene={scene} duration={duration} />
      ) : use3d && action3d ? (
        <ThreeActionStage
          frame={stageFrame}
          world={scene.world}
          scene={{
            motion: action3d.motion,
            actorId: action3d.actorId,
            rig: action3d.rig,
            start: action3d.start,
            end: action3d.end,
            bounce: action3d.bounce,
            ballRestY: action3d.ballRestY,
            durationFrames: action3d.durationFrames,
            accent,
            label: actorLabelOf(scene.interaction!.actors, action3d.actorId),
            // 三维幕也要给动作道具一个可读的标签与聚焦环：分镜声明了"皮球"，
            // 画面只画一个球没有任何标注，QA 会判"被讲解的元素没有焦点"。
            // 焦点判定在渲染层做（标签是旁白子串），这里只交原始信息。
            narration: scene.narration || "",
            propLabel: propLabelOf(scene, scene.interaction!.propId),
            guests: guests.map((guest) => ({
              rig: guest.rig,
              label: guest.label,
              motion: guestMotion === "clap" ? "clap" : "idle",
            })),
            mood,
            moodFrom,
          }}
        />
      ) : vectorPerformance ? (
        <VectorPerformanceStage scene={scene} duration={duration} />
      ) : puppet ? (
        <Puppet2D
          frame={stageFrame}
          scene={{
            motion: puppet.motion,
            // 场地随"这一幕的数据"一起传：它是场景的一部分（这一幕发生在哪个
            // 世界的哪个位置），不是渲染器的全局配置。
            world: scene.world,
            backgroundAssetSrc: scene.background || scene.visualAssets?.backgroundProvider === "generated" || scene.visualAssets?.backgroundProvider === "svgFallback" ? scene.visualAssets?.backgroundAssetSrc : undefined,
            // 标签是否是旁白子串，决定它按不按"被讲解物"给可见性下限——
            // 判定在渲染层做，装配层只把旁白原样交过去。
            narration: scene.narration || "",
            setpiece: scene.setpiece,
            rig: puppet.rig,
            start: puppet.start,
            end: puppet.end,
            steps: puppet.steps,
            sequence: puppet.sequence,
            // 用场景的真实帧数（已按旁白音频拉长），不用分镜时的估算：
            // 差 20~30 帧就是"动作演完了人还僵在那儿"。
            durationFrames: duration,
            accent,
            // 双人幕的名条要同时点名两个人：只写主角时观众会把另一个身体当成
            // 主角的一部分（角色标注不对称，QA 连续判 minor）。
            label: [actorLabelOf(scene.interaction!.actors, puppet.actorId), puppet.partner?.label]
              .filter((value): value is string => !!value)
              .filter((value, i, arr) => arr.indexOf(value) === i)
              .join(" · "),
            // 焦点匹配必须用单人名字：名条是合并串，和句级 focus 永远对不上。
            mainLabel: actorLabelOf(scene.interaction!.actors, puppet.actorId),
            focus: focusCue,
            // 指认幕必须把被指的东西画出来，否则"指着空气"比原来的小图标更差。
            // 道具由这里渲染（PropArt 只在这个文件里），Puppet2D 只负责摆位置。
            // 串演幕同理：point 可能不在第一段，光看 puppet.motion 会漏掉道具。
            // 第二个人：与主角色共用一台相机、各自的播放表（见 Puppet2D 的 coStar）
            coStar:
              puppet.partner && puppet.partner.rig
                ? {
                    rig: puppet.partner.rig,
                    label: puppet.partner.label,
                    motion: puppet.partner.motion,
                    durationFrames: duration,
                  }
                : undefined,
            // 群像：同一形象的多个身体，槽位与错峰由 Puppet2D 计算
            ensemble: puppet.ensemble,
            mood,
            moodFrom,
            guests: guests.map((guest) => ({
              rig: guest.rig,
              label: guest.label,
              motion: guestMotion,
            })),
            worn: wornProps,
            // 手里的东西：位置由两人的手算出来（Puppet2D 的 carry），
            // 所以"递到手里"不是一条写死的屏幕弧线，而是两只手的距离在变
            carry:
              puppet.partner && puppet.carryBy && scene.interaction!.propId
                ? {
                    node: propNode(scene.interaction!.propId),
                    // 手里的东西与地上的是同一个尺寸协议：道具高 = 身高 × 比例。
                    // 以前这里硬编码 0.36，同一个苹果拿在手里和放在地上是两种大小。
                    size: propSizeFor(propRatioOf(scene, scene.interaction!.propId)),
                    label: propLabelOf(scene, scene.interaction!.propId),
                    by: puppet.carryBy,
                    ...(carriedCount ? { count: carriedCount } : {}),
                  }
                : sceneCarryProp
                  ? {
                      // 单人手持："小熊拿着苹果走过来"。以前这类幕只在 point 时摆道具，
                      // 于是"拿着"两个字在画面上什么都没发生——苹果根本没出现。
                      node: propNode(sceneCarryProp.id, sceneCarryProp.label),
                      size: propSizeFor(propRatioOf(scene, sceneCarryProp.id)),
                      label: sceneCarryProp.label,
                      by: "self" as const,
                      ...(sceneCarryProp.count ? { count: sceneCarryProp.count } : {}),
                    }
                  : undefined,
            props: stageProps,
            overlay: scene.interaction!.speech ? (
              <SpeechBubble
                text={scene.interaction!.speech}
                side={speechBubbleSide(puppet)}
                accent={accent}
                frame={stageFrame}
              />
            ) : undefined,
            bubbleRect: scene.interaction!.speech
              ? estimateSpeechBubbleRect(scene.interaction!.speech, speechBubbleSide(puppet))
              : undefined,
            overlayFrom:
              bubbleWindow.kind === "timed"
                ? bubbleWindow.from / Math.max(1, duration)
                : scene.interaction!.speechAt,
            // 收场时刻：这句旁白念完（所在字幕屏收尾）就淡出，不再挂到整幕。
            overlayUntil:
              bubbleWindow.kind === "timed"
                ? Math.min(1, bubbleWindow.until / Math.max(1, duration))
                : undefined,
          }}
        />
      ) : hasInteraction ? (
        <ActionStage scene={scene} duration={duration} />
      ) : hasGraph ? (
        <SceneGraphStage scene={scene} duration={duration} />
      ) : (
        <>
          {/* 巨图特写幕也要站在同一处场地里：不然"森林里的小松鼠"这一屏是旧屏保，
              下一屏（全身木偶）才是森林，孩子看到的是两个地方。 */}
          <SceneBackdrop scene={scene} frame={frame} />
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              // 景别：徽章是"特写"这一档，位置与缩放都由取景定律给出。
              // 原来写死 top: 330 / scale 1.4，与标题带没有任何关系，
              // 换字号或换容器尺寸就会压到标题上去。
              // transform-origin 在底边中点：放大只往上长，下沿永远贴地。
              top: portrait.top,
              transformOrigin: "50% 100%",
              display: "flex",
              justifyContent: "center",
              transform:
                "translateY(" + stageY + "px) scale(" + stageScale * breath * portrait.scale + ") rotate(" + sway + "deg)",
            }}
          >
            <div style={{ position: "relative", width: 760, height: 470 }}>
              <div style={{ position: "absolute", left: 0, right: 0, top: 0, display: "flex", justifyContent: "center" }}>
                <TopicVisual scene={scene} />
              </div>
              {(scene.props || []).map((prop, i) => {
                const side = i % 2 === 0 ? -1 : 1;
                const slot = Math.floor(i / 2);
                return (
                  <div key={prop.id + i} style={{ position: "absolute", left: side < 0 ? 8 + slot * 116 : 596 - slot * 116, top: 168 + slot * 34 }}>
                    <svg width="150" height="150" viewBox="-80 -80 160 160" style={{ overflow: "visible", filter: "drop-shadow(0 12px 14px rgba(0,0,0,0.18))" }}>
                      {propNode(prop.id, prop.label)}
                    </svg>
                    <div style={{ marginTop: -4, textAlign: "center", fontSize: 28, fontWeight: 900, color: scene.accentColor }}>
                      {PROP_LABELS[prop.id] || prop.label}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
      {/* 舞台主体：命名主体以主体尺寸与表演者并列，带原名名牌 */}
      {stageSubjects.map((subject) => (
        <div
          key={(subject.id || "") + subject.label}
          style={{
            position: "absolute",
            left: subject.x - 160,
            top: subject.top,
            width: 320,
            height: 404,
            zIndex: 3,
          }}
        >
          <ActorFigure
            actor={{
              id: subject.id || "",
              label: subject.label,
              role: "subject",
              assetSrc:
                subject.assetSrc ||
                (subject.id ? scene.characterAssets?.[subject.id] : undefined) ||
                scene.characterAssets?.[subject.label],
            }}
            frame={stageFrame}
            facing={subject.position === "right" ? -1 : 1}
            gesture="idle"
            accent={accent}
            sizeScale={subject.scale}
          />
        </div>
      ))}
      {/* 旁观者：画不出来的人名才保留右下角名条，不参与动作 */}
      {bystanders.length > 0 ? (
        <div
          style={{
            position: "absolute",
            right: 24,
            bottom: 190,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 10,
          }}
        >
          {bystanders.map((member) => {
            const face =
              ANIMAL_EMOJI_MAP[member.id || ""] ||
              lookupEmoji(member.label) ||
              member.label.slice(0, 1);
            return (
              <div
                key={(member.id || "") + member.label}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  borderRadius: 999,
                  background: "rgba(255, 255, 255, 0.9)",
                  padding: "6px 14px 6px 8px",
                  boxShadow: "0 4px 12px rgba(0, 0, 0, 0.12)",
                }}
              >
                <span style={{ fontSize: 30, lineHeight: 1 }}>{face}</span>
                <span style={{ fontSize: 16, fontWeight: 800, color: "#12303a" }}>
                  {member.label}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
      {/* 标题胶囊必须画在舞台链之后：道具舞台的世界层是不透明整屏，
          画在前面会被它整块盖住，孩子就看不到这一屏该看什么。 */}
      <SceneOverlays scene={scene} />
      {!hasNativeTemplateStage ? (
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 42,
          display: "flex",
          justifyContent: "center",
          transform: "translateY(" + titleY + "px)",
        }}
      >
        <div
          style={{
            borderRadius: 999,
            background: "rgba(255, 255, 255, 0.88)",
            padding: "12px 36px",
            fontSize: 42,
            fontWeight: 900,
            color: "#12303a",
          }}
        >
          {sceneTitle}
        </div>
      </div>
      ) : null}
      <SubtitleTrack scene={scene} duration={duration} />
    </AbsoluteFill>
    </FrameOverride.Provider>
  );
};

export const GeneratedLesson: React.FC<GeneratedLessonProps> = ({ scenes }) => {
  const starts = sceneStarts(scenes);
  return (
    <AbsoluteFill style={{ backgroundColor: "#ecfff8" }}>
      {scenes.map((scene, index) => {
        const sceneDur = Math.max(90, scene.durationFrames || 180);
        const isLast = index === scenes.length - 1;
        return (
          <Sequence
            key={scene.id || index}
            from={starts[index]}
            // 除最后一场外都多留一个转场窗口：自己放完后"站"12 帧，让下一场
            // 有东西可以顶走，而不是顶在空底色上
            durationInFrames={sceneDur + (isLast ? 0 : SCENE_SLIDE_FRAMES)}
            premountFor={30}
          >
            <SceneLayer scene={scene} index={index} isLast={isLast} />
            {scene.audioSrc ? <Audio src={staticFile(scene.audioSrc)} volume={0.94} /> : null}
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};
`;
  }

  private validateGeneratedManifest(
    manifest: DynamicRemotionManifest,
    storyboard: VideoStoryboard,
  ): void {
    if (!/^[A-Za-z][A-Za-z0-9-]{0,80}$/.test(manifest.compositionId)) {
      throw new Error('DYNAMIC_REMOTION_INVALID_COMPOSITION_ID');
    }
    if (!Array.isArray(manifest.files) || manifest.files.length < 3) {
      throw new Error('DYNAMIC_REMOTION_MISSING_FILES');
    }

    const joined = manifest.files.map((file) => file.content).join('\n');
    const scannable = joined.replace(/https?:\/\/www\.w3\.org\/2000\/svg/g, '');
    const forbidden =
      /\bfrom\s+["'](?:fs|child_process|http|https|net|tls)["']|require\s*\(|fetch\s*\(|XMLHttpRequest|eval\s*\(|new\s+Function|https?:\/\//;
    if (forbidden.test(scannable)) {
      throw new Error('DYNAMIC_REMOTION_FORBIDDEN_CODE');
    }

    const source = `${storyboard.topic || ''} ${storyboard.title || ''} ${JSON.stringify(
      storyboard.scenes || [],
    )}`;
    // 按「实际选中的角色」校验，而不是文本里随便出现过的动物：
    // 台词同时提到兔兔和小熊时主角是视觉描述里的小熊，不该反过来要求画面出现兔子特征。
    const expected = this.expectedVisualTerms(
      source,
      ((manifest.props as any)?.scenes || []) as Array<Record<string, any>>,
    );
    const searchable = `${joined} ${JSON.stringify(manifest.props)} ${JSON.stringify(
      manifest.sceneAssetSummary,
    )}`.toLowerCase();
    const missing = expected.filter((term) => !searchable.includes(term));
    if (missing.length > 0) {
      throw new Error(`DYNAMIC_REMOTION_MISSING_VISUAL_TERMS:${missing.join(',')}`);
    }

    const inlineSvgKeys = getInlineSvgAssetKeys();
    const animalScenes = ((manifest.props as any)?.scenes || []).filter(
      (scene: any) => String(scene?.assetKey || '') !== 'topic',
    );
    const missingCharacters = animalScenes.filter((scene: any) => {
      if (scene?.visualAssets?.characterAssetSrc) return false;
      if (inlineSvgKeys.has(String(scene?.assetKey || ''))) return false;
      // 程序化舞台自带角色几何：ThreeActionStage / Puppet2D / 矢量演员按
      // action3d、puppet、vectorPerformance 驱动，不读取静态角色图。
      const interaction = scene?.interaction || {};
      return !(
        interaction.action3d ||
        interaction.puppet ||
        interaction.vectorPerformance
      );
    });
    if (missingCharacters.length > 0) {
      throw new Error(
        `DYNAMIC_REMOTION_MISSING_CHARACTER_ASSET:${missingCharacters
          .map((scene: any) => scene.title || scene.id || 'scene')
          .join(',')}`,
      );
    }
  }

  private expectedVisualTerms(source: string, scenes: Array<Record<string, any>> = []): string[] {
    // 这里只放"必须真的出现在产物里的视觉词"，不要放 dynamic 这种拼 assetKey 用的前缀：
    // 它以前能命中，纯粹是因为模板里有个叫 dynamicSky 的渐变 id，属于指标造假。
    const terms = new Set<string>(['visual']);
    for (const scene of scenes) {
      const assetKey = String(scene?.assetKey || '');
      if (!assetKey || assetKey === 'topic') continue;
      const config = ANIMAL_SUBJECTS.find((subject) => subject.id === assetKey);
      if (config) {
        config.visualTerms.forEach((term) => terms.add(term));
      } else {
        terms.add(assetKey);
      }
    }
    if (/森林|forest/i.test(source)) terms.add('forest');
    if (/河|溪|游泳|river|swim/i.test(source)) {
      terms.add('river');
    }
    return Array.from(terms);
  }

  /** 从视觉描述/旁白里识别点名的实物，交给模板画在角色身边 */
  /**
   * 从这一幕的文本推出道具（**老分镜兜底**，见 video/prop-lexicon.ts）。
   *
   * 新分镜直接声明 props[]，走的是另一条路：不猜、按名字现画。这里保留词表
   * 只是为了历史任务不出空画面，所以「三个名额」的取舍也不变——旧实现按表顺序
   * 取前 3 个，换顺序会让老课画面换道具。
   */
  private inferSceneProps(source: string): Array<{ id: string; label: string }> {
    return matchLegacyProps(source).slice(0, 3);
  }

  private inferDynamicAssetTags(source: string): string[] {
    const tags = new Set<string>();

    const animalResult = inferAnimalFromText(source);
    if (animalResult) {
      tags.add(animalResult.id);
      if (animalResult.config) {
        animalResult.config.visualTerms.forEach((term) => tags.add(term));
      } else {
        tags.add(animalResult.id);
        tags.add('animal');
      }
    }

    for (const mapping of ENVIRONMENT_TAG_KEYWORDS) {
      if (mapping.keywords.some((kw) => source.toLowerCase().includes(kw.toLowerCase()))) {
        tags.add(mapping.value);
      }
    }

    const chineseTerms = source.match(/[一-鿿]{2,5}/g) || [];
    chineseTerms.slice(0, 4).forEach((term) => tags.add(term));
    if (tags.size === 0) tags.add('topic');
    return Array.from(tags).slice(0, 12);
  }

  private inferDynamicAction(source: string): string {
    return matchKeyword(source, ACTION_KEYWORDS) || 'explore';
  }

  private inferDynamicHabitat(source: string): string {
    return matchKeyword(source, HABITAT_KEYWORDS) || 'forest';
  }

  /**
   * 整节课的场地（见 buildDynamicSceneProps 的说明）。
   *
   * 两个判断，顺序不能换：
   *  1. 只要这节课出现过滑梯（滑 / 爬 / 提到滑梯），就是游乐园。不能只按
   *     habitat 关键词判——"小熊先爬楼梯再滑滑梯"这句里没有"公园"二字，
   *     但它显然发生在公园里。有滑梯却没有公园，正是"梯子孤零零"的来源。
   *  2. 否则按 habitat 关键词推（草地 / 河边 / 森林 / 夜里）。
   *
   * venue 与 slide 一起下发：滑梯的位置来自 MOTION_DEFAULTS（三维舞台建 mesh
   * 用的同一组数字），所以二维场地画出来的滑梯就是三维里那座。
   */
  private resolveLessonWorld(
    sourceScenes: any[],
    topic: string,
  ): { venue: string; slide?: SlideGeometry } {
    const text = [
      topic,
      ...sourceScenes.map(
        (scene: any) =>
          `${scene?.title ?? ''} ${scene?.visualDescription ?? scene?.imagePrompt ?? scene?.visualPrompt ?? ''} ${scene?.narration ?? ''}`,
      ),
    ].join(' ');
    const deck = sourceScenes.some((scene: any) => this.sceneUsesSlide(scene));
    const hasSlide = deck || hasThreeMotionCue(text) === 'slide';
    if (!hasSlide) return { venue: this.inferDynamicHabitat(text) };
    return {
      venue: 'playground',
      slide: {
        start: [...MOTION_DEFAULTS.slide.start] as [number, number, number],
        end: [...MOTION_DEFAULTS.slide.end] as [number, number, number],
      },
    };
  }

  /**
   * 这一幕自己的文本，用于判定场地。
   *
   * **刻意不含 topic**：主题词会把每一幕都染成同一个场地。主题叫《小马过河》
   * 时，每一幕的文本里都带"河"，于是"他回到家"那一幕也会被判成河边，幕级就白做了。
   * topic 只参与全篇兜底（`resolveLessonWorld`）。
   */
  private sceneVenueText(scene: any): string {
    return [
      scene?.title ?? '',
      scene?.visualDescription ?? scene?.imagePrompt ?? scene?.visualPrompt ?? '',
      scene?.narration ?? '',
      scene?.onScreenText ?? '',
    ].join(' ');
  }

  /** 这一幕是否用到了滑梯（滑下去 / 爬上去 / 指着滑梯） */
  private sceneUsesSlide(scene: any): boolean {
    const performance = normalizeScenePerformance(scene?.performance);
    const actions = performance
      ? performance.actions
      : scene?.interaction
        ? [scene.interaction]
        : [];
    return actions.some(
      (action: any) =>
        action?.verb === 'slide' ||
        action?.propId === 'slide' ||
        action?.action3d?.motion === 'slide' ||
        action?.puppet?.motion === 'climb',
    );
  }

  /**
   * 背景分档。
   *
   * 以前所有场景都长着同一片草地、一排树、一个太阳，是因为背景只按 habitat 选，
   * 而 habitat 又默认 'forest'——讲数数、讲时间、讲情绪也配一片森林。树成了片头水印。
   *
   * 正确的分界不是学科，而是"这个画面发生在真实世界里吗"：
   * - 有具体动物/人物，或文本点名了森林/河边/夜晚 → 环境背景，背景参与叙事（老虎待在林子里）
   * - 关系图（循环/链式/对比/分类/拆解）、抽象概念 → 中性背景，什么环境元素都不放，
   *   把注意力整块让给节点本身
   */
  /**
   * 删除与旁白语境无关的问候气泡。
   *
   * LLM 有时会在动作序列里固定加一句“大家好，我是小蜗牛”，即使这一幕讲的是
   * 缩壳休息或壳的生长。气泡属于画面教学内容，不能引入旁白从未说过的问候。
   * 只拦明确的问候/自我介绍，不按模糊词相似度删正常对话，避免误伤“谢谢你”
   * 这类动作本身需要、但旁白不必逐字复述的台词。
   */
  private stripUnalignedGreeting<T extends { speech?: string }>(value: T, context: string): T {
    const speech = String(value.speech || '').trim();
    if (!speech) return value;
    const greeting = /^(?:你好|大家好|你们好|嗨|hello\b|hi\b|我是|我叫|欢迎)/i.test(speech);
    const contextHasGreeting = /你好|大家好|你们好|打招呼|问好|欢迎|hello\b|hi\b/i.test(context);
    if (!greeting || contextHasGreeting) return value;
    const next = { ...value };
    delete next.speech;
    return next;
  }

  /**
   * Course-pack fast paths carry prose but no storyboard agent. Translate only
   * explicit study semantics into a dedicated teaching stage; generic subject
   * scenes keep their existing graph/vector renderer. 路由规则在
   * `video/study-mode-routes.ts` 的数据表里，这里只负责采集结构化主体。
   *
   * 结构性画面优先于关键词：练习/总结幕，或并列牵牛花、羊角等外部对象的幕，
   * 即使旁白含“螺旋”“壳口长大”也不能覆盖原 sceneGraph。round-6 的真实 QA
   * 就是因为只扫文本，把“找螺旋”画成棒棒糖、把总结画成只有壳的生长图。
   */
  private inferStudyMode(assetKey: string, source: string, scene: any): StudyMode | undefined {
    return resolveStudyMode({
      subjectId: assetKey,
      source,
      emphasis: this.toText(scene?.emphasis, ''),
      structuredSubjects: [
        ...((scene?.sceneGraph?.nodes || []) as any[]).flatMap((node) => [
          this.toText(node?.subject, ''),
          this.toText(node?.label, ''),
        ]),
        ...((scene?.figure?.shapes || []) as any[])
          .filter((shape) => shape?.kind === 'subjectIcon')
          .map((shape) => this.toText(shape?.subject, '')),
        ...((scene?.props || []) as any[]).flatMap((prop) => [
          this.toText(prop?.name, ''),
          this.toText(prop?.label, ''),
        ]),
      ].filter(Boolean),
    });
  }

  private resolveBackgroundStyle(input: {
    source: string;
    hasGraph: boolean;
    hasAnimal: boolean;
  }): 'environment' | 'neutral' | 'plain' {
    if (input.hasGraph) return 'neutral';
    if (input.hasAnimal) return 'environment';
    if (matchKeyword(input.source, HABITAT_KEYWORDS)) return 'environment';
    return 'neutral';
  }

  private resolveSceneAccent(tags: string[], index: number): string {
    const animalConfig = ANIMAL_SUBJECTS.find((s) => tags.includes(s.id));
    if (animalConfig) return animalConfig.accentColor;
    if (tags.includes('water') || tags.includes('river')) return '#00a6c8';
    // Generate a stable color from animal id if present
    const animalId = tags.find((t) => t !== 'animal' && t !== 'topic' && /^[a-z]/.test(t));
    if (animalId) {
      let hash = 0;
      for (const ch of animalId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
      const hue = hash % 360;
      return `hsl(${hue}, 65%, 45%)`;
    }
    const colors = ['#2f9e44', '#4d96ff', '#ff6b6b', '#845ef7'];
    return colors[index % colors.length];
  }

  private slugForComposition(value: string): string {
    const ascii = value
      .normalize('NFKD')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36);
    if (ascii) return ascii;
    let hash = 0;
    for (const char of value) {
      hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    }
    return `topic-${hash.toString(16)}`;
  }

  private toInt(value: unknown, fallback: number, min: number, max: number) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.trunc(parsed)));
  }

  private toText(value: unknown, fallback = ''): string {
    if (value == null) return fallback;
    return String(value).trim() || fallback;
  }

  /**
   * 归一化混色对：把 course-pack / storyboard 的多种 params 形态统一成
   * [{ a, b, result }]，颜色名换成渲染层可直接用的十六进制色值。
   * 认不出来的颜色名保留原文，交给渲染层的兜底色板。
   */
  private normalizeMixPairs(params: any): Array<{
    a: string;
    b: string;
    result: string;
    aName: string;
    bName: string;
    resultName: string;
  }> {
    if (!params || typeof params !== 'object') return [];
    const colorHex: Record<string, string> = {
      红: '#ef4444',
      红色: '#ef4444',
      red: '#ef4444',
      黄: '#facc15',
      黄色: '#facc15',
      yellow: '#facc15',
      蓝: '#3b82f6',
      蓝色: '#3b82f6',
      blue: '#3b82f6',
      橙: '#fb923c',
      橙色: '#fb923c',
      orange: '#fb923c',
      绿: '#22c55e',
      绿色: '#22c55e',
      green: '#22c55e',
      紫: '#a855f7',
      紫色: '#a855f7',
      purple: '#a855f7',
      靛: '#6366f1',
      靛色: '#6366f1',
      indigo: '#6366f1',
    };
    const toHex = (v: any): string => {
      const s = this.toText(v);
      if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
      return colorHex[s.toLowerCase()] || colorHex[s] || '';
    };
    const toName = (v: any): string => this.toText(v).slice(0, 6);

    // 形态一：pairs: [[色A, 色B, 结果], ...]
    const pairs = Array.isArray(params.pairs) ? params.pairs : null;
    if (pairs) {
      return pairs
        .filter((p: any) => Array.isArray(p) && p.length >= 3)
        .slice(0, 4)
        .map((p: any) => ({
          a: toHex(p[0]) || '#ef4444',
          b: toHex(p[1]) || '#3b82f6',
          result: toHex(p[2]) || '#a855f7',
          aName: toName(p[0]),
          bName: toName(p[1]),
          resultName: toName(p[2]),
        }));
    }

    // 形态二：color1 / color2 / resultLabel（单对）
    if (params.color1 || params.color2 || params.resultLabel) {
      return [
        {
          a: toHex(params.color1) || '#ef4444',
          b: toHex(params.color2) || '#facc15',
          result: toHex(params.resultLabel) || '#fb923c',
          aName: toName(params.color1) || '红',
          bName: toName(params.color2) || '黄',
          resultName: toName(params.resultLabel) || '橙',
        },
      ];
    }
    return [];
  }

  private extractStoryboard(toolCalls: AgentVideoResult['toolCalls']): VideoStoryboard | null {
    for (let i = toolCalls.length - 1; i >= 0; i -= 1) {
      const call = toolCalls[i];
      if (call.tool !== 'generateVideoContent') continue;
      try {
        const parsed = this.parseToolResult(call.result);
        const storyboard = this.unwrapToolData(parsed);
        if (this.isVideoStoryboard(storyboard)) {
          return storyboard;
        }
      } catch {
        // continue
      }
    }
    return null;
  }

  private extractQuality(toolCalls: AgentVideoResult['toolCalls']): {
    passed: boolean;
    score: number;
    issues: string[];
  } {
    for (let i = toolCalls.length - 1; i >= 0; i--) {
      const call = toolCalls[i];
      if (call.tool !== 'reviewVideoQuality') continue;
      try {
        const parsed = this.parseToolResult(call.result);
        const data = this.unwrapToolData(parsed);
        if (data && typeof data === 'object') {
          return {
            passed: Boolean((data as any).passed),
            score: Number((data as any).score) || 0,
            issues: Array.isArray((data as any).issues) ? (data as any).issues : [],
          };
        }
      } catch {
        // continue
      }
    }
    return { passed: false, score: 0, issues: ['no quality review performed'] };
  }

  private parseToolResult(result: string): unknown {
    return JSON.parse(result);
  }

  /**
   * AgentExecutorService stores tool callback results as JSON.stringify(result.data).
   * Older bridge code expected the full ToolResult wrapper ({ success, data }), so
   * keep both shapes here for tests and any direct callers that still use wrappers.
   */
  private unwrapToolData(parsed: unknown): unknown {
    if (parsed && typeof parsed === 'object' && 'success' in parsed && 'data' in parsed) {
      return (parsed as any).success ? (parsed as any).data : null;
    }
    return parsed;
  }

  private isVideoStoryboard(value: unknown): value is VideoStoryboard {
    return (
      !!value &&
      typeof value === 'object' &&
      typeof (value as any).topic === 'string' &&
      Array.isArray((value as any).scenes) &&
      (value as any).scenes.length > 0
    );
  }

  /**
   * Extract files written by the agent via writeFile tool calls.
   * Returns a Map from filename (basename) to file content.
   */
  private extractAgentFiles(toolCalls: AgentVideoResult['toolCalls']): Map<string, string> {
    const files = new Map<string, string>();
    for (const call of toolCalls) {
      if (call.tool !== 'writeFile') continue;
      try {
        const filePath = call.args?.path || call.args?.filePath || '';
        const content = call.args?.content || '';
        if (!filePath || !content) continue;
        const basename = filePath.split('/').pop() || filePath;
        files.set(basename, content);
        this.logger.log(
          `[extractAgentFiles] captured agent file: ${basename} (${content.length} chars)`,
        );
      } catch {
        // continue
      }
    }
    return files;
  }
}
