/**
 * GenerateVideoContentTool — generates structured video storyboard data via LLM.
 *
 * Takes a topic, domain, and age group, and produces a complete video storyboard
 * with scenes, narrations, visual descriptions, and rendering hints.
 * Includes 16 animation template definitions in the LLM prompt for intelligent
 * template selection instead of regex-based matching.
 */

import { Injectable, Logger } from '@nestjs/common';
import { LlmClientService } from '../../llm/llm-client.service';
import {
  buildTemplatePromptContext,
  KNOWN_TEMPLATE_IDS,
} from '../../../animations/animation-templates';
import { checkActionTemplate } from '../../../modules/learning/video/action-scene-dsl';
import {
  normalizeVoiceRole,
  type VoiceRole,
} from '../../../modules/learning/video/voice-roles';
import { checkTemplateFit } from '../../../modules/learning/video/native-template-fit';
import type { DeclaredSemantics } from '../../../modules/learning/video/stage-pure/contract-capabilities';
import {
  auditSceneContract,
  declaredSemanticsOf,
  normalizeSceneContract,
} from '../../../modules/learning/video/scene-contract';
import { sceneContractMode } from '../../../modules/learning/video/scene-contract-mode';
import { auditNarrationStaging } from '../../../modules/learning/video/narration-staging';
import { closeSubjectGaps } from '../../../modules/learning/video/subject-gap-repair';
import {
  ACTION3D_MOTIONS,
  ACTION3D_ONLY_VERBS,
  action3dPropsOf,
  action3dPropViolations,
  droppedPerformanceVerbs,
  ENSEMBLE_VERBS,
  INTERACTION_VERBS,
  SOLO_VERBS,
  STAGE_3D_MOTIONS,
  TERMINAL_VERBS,
} from '../../../modules/learning/video/scene-interaction';

/** 三维动作 → 布景 mesh：提示词与回喂都从这里取，不各抄一份 */
const ACTION3D_MESH_HINT = ACTION3D_MOTIONS.map(
  (motion) => `${motion}->"${action3dPropsOf(motion).join(' / ')}"`,
).join(', ');
import { dropInvalidEnsembles, ensembleViolations } from '../../../modules/learning/video/ensemble-contract';
import {
  SCENE_CONTRACT_PROMPT,
} from '../../../modules/learning/video/scene-contract-prompt';
import { VENUE_IDS } from '../../../modules/learning/video/stage-pure/venue-ids';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import type { ToolMetadata, ToolResult, ToolExecutionContext } from '../../core';
import { LEARNING_DOMAINS } from '../../../common/domain/learning-domains';
import {
  describeGraphGrammar,
  normalizeSceneGraph,
  auditGraphNarration,
  auditGraphDensity,
  formatCoverageFeedback,
  formatDensityFeedback,
} from '../../../modules/learning/video/scene-graph';
import {
  describeFigureGrammar,
  normalizeFigureSpec,
} from '../../../modules/learning/video/figure-spec';
import { repairFigures, type FigureReject } from '../../../modules/learning/video/figure-repair';
import { dropUnrenderableFigures } from '../../../modules/learning/video/figure-gate';
import { assertTopicSpecificScienceFacts } from '../../../modules/learning/science-fact-guards';
import {
  describeChoreographyGrammar,
  sanitizeBeats,
  type Beat,
} from '../../../modules/learning/video/choreography';

type AgeGroup = '3-4' | '5-6';

type GenerateVideoContentArgs = {
  topic: string;
  domain?: string;
  ageGroup?: AgeGroup;
  sceneCount?: number;
  style?: string;
  narration?: string;
};

export type StoryboardScene = {
  id: string;
  sequence: number;
  title: string;
  concept: string;
  narration: string;
  /** 本幕旁白的音色角色；缺省即 narrator。只影响后端 TTS，渲染层不感知。 */
  voiceRole?: VoiceRole;
  onScreenText: string;
  visualDescription: string;
  durationSec: number;
  transitionToNext: 'fade' | 'slide' | 'wipe' | 'zoom';
  emphasis: 'intro' | 'core-concept' | 'example' | 'practice' | 'summary';
  animationTemplate?: {
    id: string;
    params: Record<string, any>;
    /** 从本幕旁白摘出的原文片段，模板内容核对用 */
    templateReason?: string;
  };
  /** 本幕时段；v2 分镜必填，旧分镜缺省由 venue 逻辑兜底 */
  setting?: { timeOfDay: string };
  /** 本幕视觉风格；缺省 = 默认风格。归一化在 learning 层（scene-contract） */
  styleId?: string;
  /** 编号轨道（action.track）的原始声明；归一化与核对在 learning 层 */
  track?: Record<string, unknown>;
  /** 未校验的视觉关系图，由 learning 层的 normalizeSceneGraph 收敛后使用 */
  sceneGraph?: Record<string, unknown>;
  figure?: Record<string, unknown>;
  /** 句级编排：讲到哪句、强调谁、揭示什么、用什么动效。缺失时渲染层自行推导 */
  beats?: Beat[];
  /**
   * 这一幕声明的实物（自由名字 + place + heightRatio）。
   *
   * 不能只让提示词写"先声明再引用"而在这里漏掉字段：sanitizeScene 是白名单，
   * LLM 输出的 props 走到这里会被整段抹掉，后面 normalizeDeclaredProps 和
   * prop-resolver 再正确也拿不到输入。表现是成片角色空着手、日志毫无报错。
   */
  props?: Record<string, unknown>[];
  /**
   * 演出：一幕里的动作序列（`{ actors, actions: [...] }`）。
   * 缺失时渲染层从 interaction 或 visualDescription 确定性提取，但 LLM 直接写最准。
   */
  performance?: Record<string, unknown>;
  /**
   * 旧契约（单个动作）。仅为兼容旧分镜保留——渲染层读 performance 优先，
   * 这里只负责不把老数据丢掉。
   */
  interaction?: Record<string, unknown>;
  /**
   * 生成期诊断（不参与渲染）：分镜定稿时仍未解决的问题。
   * 装配层把它带进 qaEvidence，QA 低分时能分清"分镜没声明"与"渲染没画出来"。
   */
  generationNotes?: {
    /** 旁白点名、回修后仍未声明的主体 */
    subjectGaps?: string[];
    /** sanitize 丢掉的模板及原因 */
    templateDropped?: string[];
    /** 修图轮后仍不合格、被摘掉的画板及原因 */
    figureDropped?: string[];
  };
};

export type VideoStoryboard = {
  title: string;
  topic: string;
  domain: string;
  totalDurationSec: number;
  sceneCount: number;
  scenes: StoryboardScene[];
  visualTheme: {
    primaryPalette: string;
    accentColor: string;
    mood: 'playful' | 'calm' | 'exciting' | 'mysterious' | 'warm';
  };
  narrativeArc: string;
};

const MAX_ATTEMPTS = 3;

/** 旁白主体回修预留的时间：两票抽取并行 + 一次补全，实测 10~60 秒 */
const SUBJECT_GAP_REPAIR_RESERVE_MS = 90 * 1000;

/**
 * 分镜 prompt 的输出上限。
 *
 * 为什么需要单独给预算：思考型模型（MiniMax-M3 这类）会在 <think> 里写一两万字，
 * 实测同一句「介绍彩虹」要 17k~28k completion tokens 才吐出正文，
 * 而 LLM 客户端默认的升级上限是 16384 —— 于是 finish_reason=length、正文为空、
 * generate() 返回空串，三个 attempt 全部失败后工具走 buildFallbackStoryboard，
 * 整节课退回"通用卡片"，figure / sceneGraph 一个都到不了渲染层。
 *
 * 所以这里显式给足预算，并且允许用环境变量调（换模型时不必改代码）。
 */
function storyboardMaxTokens(): number {
  const raw = Number(process.env.LLM_STORYBOARD_MAX_TOKENS);
  return Number.isFinite(raw) && raw >= 4096 ? raw : 32768;
}

const VALID_EMPHASIS = new Set(['intro', 'core-concept', 'example', 'practice', 'summary']);

const VALID_TRANSITIONS = new Set(['fade', 'slide', 'wipe', 'zoom']);

const VALID_MOODS = new Set(['playful', 'calm', 'exciting', 'mysterious', 'warm']);

@Injectable()
@RegisterTool()
export class GenerateVideoContentTool extends BaseTool<GenerateVideoContentArgs, VideoStoryboard> {
  private readonly logger = new Logger(GenerateVideoContentTool.name);

  readonly metadata: ToolMetadata = {
    name: 'generateVideoContent',
    description:
      '根据主题和年龄要求，调用LLM生成教学视频的分镜脚本，包含场景、旁白、视觉描述和动画模板',
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: "视频主题（如'认识动物兔子'、'水循环'）",
        },
        domain: {
          type: 'string',
          enum: [...LEARNING_DOMAINS],
          description: '学科领域',
        },
        ageGroup: {
          type: 'string',
          enum: ['3-4', '5-6'],
          description: '目标年龄段，默认 5-6',
        },
        sceneCount: {
          type: 'number',
          description: '场景数量（4-8），默认 5',
        },
        style: {
          type: 'string',
          description: '视觉风格提示（可选）',
        },
        narration: {
          type: 'string',
          description: '额外旁白要求或背景信息（可选）',
        },
      },
      required: ['topic'],
    },
    concurrencySafe: false,
    readOnly: true,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  constructor(private readonly llmClient: LlmClientService) {
    super();
  }

  async execute(
    args: GenerateVideoContentArgs,
    context: ToolExecutionContext,
  ): Promise<ToolResult<VideoStoryboard>> {
    const topic = this.toText(args?.topic);
    if (!topic) return this.fail('topic is required');

    const ageGroup: AgeGroup = args?.ageGroup === '3-4' ? '3-4' : '5-6';
    const sceneCount = Math.max(4, Math.min(8, this.toSafeInt(args?.sceneCount, 5)));
    const domain = this.toText(args?.domain) || this.inferDomain(topic);

    const failures: string[] = [];
    // 重试带话术重掷整份分镜，不是定点修补：实测有样本被掷得更差（缺 2 个节点 → 缺 6 个）。
    // 所以每轮留最好的一份，别让更差的覆盖更好的。
    let best: {
      storyboard: VideoStoryboard;
      mismatches: string[];
      missing: number;
      score: number;
    } | null = null;

    const deadlineAt = Number((context?.extra as Record<string, any> | undefined)?.storyboardDeadlineAt) || 0;
    let lastAttemptMs = 0;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      /**
       * 截止时间：再开一轮（按上一轮的实际耗时估）会越过分镜截止点、且手上已有可用分镜时，
       * 不再重试，交出最好的一份。宁可带着几条契约问题出片，也不要把渲染预算耗光——
       * 预算耗光的结果是整片失败（任务 912）。没有可用分镜时仍继续：兜底卡片更糟。
       */
      // 用 attempt > 1 判断"已有上一轮耗时"，别用 lastAttemptMs > 0：
      // 极快的一轮会被量化成 0ms，那会把截止时间保护整个关掉
      if (attempt > 1 && deadlineAt && best && Date.now() + lastAttemptMs > deadlineAt) {
        this.logger.warn(
          `storyboard retry stopped before attempt ${attempt} for "${topic}": ` +
            `next attempt (~${Math.round(lastAttemptMs / 1000)}s) would pass the storyboard deadline`,
        );
        break;
      }
      const attemptStartedAt = Date.now();
      try {
        const prompt = this.buildPrompt(
          topic,
          domain,
          ageGroup,
          sceneCount,
          args?.style,
          args?.narration,
          attempt,
          failures,
        );
        /**
         * 必须走流式：这一份分镜的完整输出（六幕 × figure/sceneGraph/beats/
         * performance）在思考型模型上是 1.5~2 万 token，按 65 tok/s 要 4~5 分钟。
         * 非流式调用把"生成完"和"超时"混在一个计时器里，300s 一到就整份丢弃，
         * 于是每次都稳定失败、三层重试叠成 45 分钟。流式的超时按"两次增量之间的
         * 静默"计，只要还在吐字就能完成，真正卡住时才按 LLM_TIMEOUT_MS 失败。
         */
        const llmResponse = await this.llmClient.generateStreaming(prompt, undefined, {
          maxTokens: storyboardMaxTokens(),
          temperature: 0.7,
          model: this.llmClient.authorModel,
        });
        const parsed = this.extractJsonObject(llmResponse);
        if (!parsed) {
          failures.push(`attempt ${attempt}: invalid JSON`);
          continue;
        }

        const templateDrops: string[] = [];
        const storyboard = this.sanitizeStoryboard(
          parsed,
          topic,
          domain,
          sceneCount,
          ageGroup,
          templateDrops,
        );
        assertTopicSpecificScienceFacts({ scenes: storyboard.scenes }, topic);
        await this.repairRejectedFigures(storyboard);
        // 修图轮仍不合格就摘掉：让关系图/演出/道具继续承载这一幕，
        // 而不是留一张脏画板给预检把整片判死。
        this.dropUnrenderableFigures(storyboard);
        const audit = this.auditNarrationCoverage(storyboard);
        const coverage = this.auditContractCoverage(storyboard);
        const staging = this.auditStageProps(storyboard);
        const ensemble = this.auditEnsembles(storyboard, ageGroup);
        if (
          audit.missingCount === 0 &&
          audit.crowdedCount === 0 &&
          coverage.problems === 0 &&
          staging.length === 0 &&
          ensemble.length === 0
        ) {
          this.logger.log(
            `Generated storyboard for "${topic}": ${storyboard.scenes.length} scenes`,
          );
          await this.closeSubjectGapsOnce(storyboard, ageGroup, deadlineAt);
          dropInvalidEnsembles(storyboard.scenes, ageGroup);
          return this.ok(storyboard);
        }
        // 画面节点没被旁白念到 = 孩子看见一个没讲过的概念；一屏塞太多概念 = 旁白只能连报；
        // 契约声明和旁白对不上（数字没绑定、quote 不在旁白里、锚点不存在）= 渲染一定画错。
        // 三类都带具体话术重试；用尽重试仍不达标就交出问题最少的那份并告警——宁可少讲一个
        // 概念，也不要因为校验把整节课退化成通用卡片（buildFallbackStoryboard 更糟）。
        // 留优按"缺几个节点 + 几个屏过密 + 几条契约问题"合计比，不按"几个场景有问题"：两份都是
        // 2 个场景有问题时，一份缺 2 个节点、一份缺 6 个，按场景数比不出来，会把更差的留下来。
        const score =
          audit.missingCount + audit.crowdedCount + coverage.problems + staging.length + ensemble.length;
        // 模板被丢只回喂、不计分：丢弃后落在推导舞台上，它兑现全部契约语义，
        // 不一定是缺陷；计分会让几乎每份分镜都多掷一轮（实测每轮 3-4 次丢弃）。
        // 主要手段是提示词里的能力标注（buildTemplatePromptContext），这里只让模型知道丢了什么。
        const issues = [
          ...audit.issues,
          ...coverage.issues,
          ...staging.slice(0, 2),
          ...ensemble.slice(0, 2),
          ...templateDrops.slice(0, 2),
        ];
        if (!best || score < best.score) {
          best = { storyboard, mismatches: issues, missing: audit.missingCount, score };
        }
        failures.push(`attempt ${attempt}: ${issues.join(' | ')}`);
      } catch (error: unknown) {
        failures.push(`attempt ${attempt}: ${error instanceof Error ? error.message : 'unknown'}`);
      } finally {
        lastAttemptMs = Date.now() - attemptStartedAt;
      }
    }

    if (best) {
      this.logger.warn(
        `narration/graph/contract mismatch accepted after ${failures.length} attempt(s) for "${topic}" ` +
          `(best of ${failures.length}, ${best.missing} node(s) unspoken, score ${best.score}): ${best.mismatches.join(' | ')}`,
      );
      await this.closeSubjectGapsOnce(best.storyboard, ageGroup, deadlineAt);
      dropInvalidEnsembles(best.storyboard.scenes, ageGroup);
      return this.ok(best.storyboard);
    }

    this.logger.warn(
      `LLM storyboard generation failed for "${topic}", using fallback. ${failures.join(' | ')}`,
    );
    return this.ok(this.buildFallbackStoryboard(topic, domain, ageGroup, sceneCount));
  }

  private buildPrompt(
    topic: string,
    domain: string,
    ageGroup: AgeGroup,
    sceneCount: number,
    style?: string,
    narration?: string,
    attempt?: number,
    failures?: string[],
  ): string {
    const retryNote = failures?.length
      ? `Previous issues:\n${failures
          .slice(-2)
          .map((f) => `- ${f}`)
          .join('\n')}`
      : '';

    const schema = `{
  "title": "string (视频标题，中文，2-10字)",
  "visualTheme": {
    "primaryPalette": "string (hex颜色，浅色背景，如 '#E8F8FF')",
    "accentColor": "string (hex颜色，鲜艳强调色，如 '#00B4D8')",
    "mood": "playful | calm | exciting | mysterious | warm"
  },
  "scenes": [
    {
      "id": "string (如 'scene-1')",
      "sequence": 1,
      "title": "string (场景标题，2-8个中文字符)",
      "concept": "string (该场景教授的具体知识点)",
      "narration": "string (TTS旁白，40-80个中文字符，2-3个完整句子，温暖师生对话风格)",
      "voiceRole": "narrator | child | teacher | friend (可选，默认 narrator；仅当本幕旁白由某个角色说出时标注)",
      "onScreenText": "string (屏幕显示文字，4-12个中文字符)",
      "visualDescription": "string (30-60字的视觉构图描述：角色动作、物品位置、背景风格)",
      "setting": { "timeOfDay": "day | dusk | night", "venue": "string (可选: ${VENUE_IDS.filter((id) => id !== 'night').join(' | ')}；旁白描写的场地，渲染层照用不猜。室内用 classroom；夜晚只写 timeOfDay，不要写 venue=night)" },
      "props": "array of 0-3 (先声明、再引用：这里写过的名字，performance.actions[].propId 才能引用。例：[{"name":"洒水壶","place":"hand","heightRatio":0.22}]。name 用孩子听得懂的具体名词，≤12字；heightRatio 占角色身高的比例（不写按 0.35）；place: hand=拿在手里 / floor=放在地上 / worn=穿在身上 / on=放在某物上 / in=在某物里；place=on/in 时必须写 anchor（承载道具名）；affords: surface/container/canopy/page/@sky；state: split(pieces 2-8) / open(shows) / empty(contents) / full(contents)；count 1-10；parts 1-10；只要写了 count/pieces/parts 就必须写 quote——本幕旁白里的原文片段，且恰好含这个数。组合：split 不与 count 同用；anchor 优先于 holder；worn 不与 anchor/state 同用；anchor 只允许一层；shows/contents 各占一个道具名额)",
      "track": "object|null (仅编号轨道用：{ cells: [1-12个字符串], runner?: 主体名, path?: 索引数组, highlight?: 索引数组, quote: 旁白原文片段 }；cells.length 不是数量声明)",
      "performance": "object|null (这一幕角色真的在动时才填，否则省略。让画面演出动作，不是只把角色摆着)",
      "performance.actors": "array of 1-3 { id, label, role, count?, quote? }。只写这一幕的演员表，后续 action 继承它只是为了让动作有角色名——不表示每个演员都演：渲染器只让一个有骨架的演员执行整条动作序列，其余演员站在旁边（最多拍手）。id 用具体名词的英文小写(bear/rabbit/tiger); label 用旁白里的中文叫法(小熊/小兔); role 按动词: handover→giver+receiver, lift-together→helper+helper, speak→speaker+target, 其余→helper。count/quote 只用于群像：同一形象画多个（如三只小兔），见下方 Ensemble 规则",
      "performance.actions": "array of 1-3 动作, 按时间先后排列（最多 3 个），必须都是同一个角色的连续动作。'走过去→指着滑梯→说一句话' 写在同一幕的 3 个 action 里, 不要拆成三幕；两个角色同时做不同的事则拆成两幕",
      "performance.actions[].verb": "${INTERACTION_VERBS.join(' | ')}（${SOLO_VERBS.join('/')} 必须是这一幕唯一的动作，同幕其它动作不会播放；${TERMINAL_VERBS.join('/')} 只能放在最后一个: 结束时角色已在高处；${ACTION3D_ONLY_VERBS.join('/')} 是三维独占动词，只能与 action3d 一起写）",
      "performance.actions[].propId": "string (可选, 指向本幕 props[].name 里的一个名字, 或内置道具英文 id; 三维舞台的模型名只有这几个: ${ACTION3D_MESH_HINT}，写三维动作时 propId 可省略，由动作取 mesh)",
      "performance.actions[].action3d": "object (可选: { motion: '${ACTION3D_MOTIONS.join("'|'")}', actorId: 主角 id, propId? }。只描述意图，不要填坐标/高度/帧数: 几何与时长由渲染层的资产注册表决定，填了也会被忽略)",
      "performance.actions[].speech": "string (可选, verb=speak 时角色说的话, 或递东西时说的'谢谢你'; 不要填提问式教学提示语)",
      "performance.actions[].caption": "string (可选, ≤10字, 画面下方的关系说明, 如'一起抬，更省力')",
      "durationSec": 6,
      "transitionToNext": "fade | slide | wipe | zoom",
      "emphasis": "intro | core-concept | example | practice | summary",
      "animationTemplate": {
        "id": "string (模板ID，从下方列表选择)",
        "params": { "key": "value" },
        "templateReason": "string (选知识模板时必填：本幕旁白的原文片段，≥4字，且提到模板画的内容)"
      },
      "visualMode": "figure | graph（先把概念画成图形，图形本身能说明知识就填 figure）",
      "figure": {
        "shapes": [
          { "kind": "arc | line | curve | circle | rect | polygon", "id": "optional stable id such as arc1", "reveal": "0~1，只表达先后", "...": "其余为该图元的坐标字段，见下方 figure 说明" }
        ],
        "labels": [{ "text": "≤6字", "x": 0, "y": 0 }]
      },
      "sceneGraph": {
        "relation": "cycle | chain | growth | compare | group | split",
        "caption": "string (可选，一句关系说明，≤10字)",
        "nodes": [
          {
            "id": "n1",
            "label": "string (画面标签，≤6字；必须逐字出现在本场景 narration 里)",
            "subject": "string (可检索到图标的具体名词；取旁白里的说法，如旁白说 '小水珠' 就写 '小水珠' 而不是 '雨')",
            "role": "subject | object | place | abstract",
            "sign": "count | rise | level | flow | time | orb（仅 role=abstract 必填）",
            "swell": "grow | shrink（可选，仅当这个概念的体量随讲解变化时）"
          }
        ]
      },
      "beats": [
        {
          "sentenceIndex": 0,
          "span": 1,
          "focus": "string (本句讲到的主体：graph 节点 id/label/subject 或 figure 标签文字)",
          "reveal": ["string (本拍首次揭示的元素 id/标签)"],
          "motion": "focus-ring | spring-pop | trace-on | stagger | swell | orbit | camera-push | fade-rise"
        }
      ]
    }
  ]
}`;

    const topicFactRules = /蜗牛/.test(topic)
      ? [
          '## Topic-Specific Fact Constraints (MANDATORY):',
          '- 蜗牛壳不是年轮；禁止根据圈数、花纹数量推断年龄或大小，禁止“长一岁多一圈”或“每长大一点多一圈”。',
          '- 蜗牛壳在壳口边缘逐渐形成；禁止说从里向外长大。',
          '- 有壳只表示有一定保护作用；禁止“绝对安全”“不怕被啄咬”等保证。',
          '- 图形示例必须是蜗牛或旁白明确说明的螺旋形物体，不能把牵牛花、羊角当作蜗牛花纹本身。',
          '',
        ].join('\n')
      : '';

    return [
      "You are a senior children's educational video storyboard designer.",
      `Design a structured storyboard for an animated teaching video about: ${topic}`,
      `Domain: ${domain} | Target age: ${ageGroup} years old`,
      `Generate exactly ${sceneCount} scenes with a clear narrative arc.`,
      '',
      topicFactRules,
      '## CRITICAL Content Requirements:',
      '- ALL text must be in Chinese (Simplified).',
      '- Every scene narration MUST be 40-80 Chinese characters with SPECIFIC knowledge about the topic.',
      "- FORBIDDEN generic narrations: '请和老师一起学习', '我们来看看', '请跟着老师'.",
      "- GOOD narration example: '小朋友，这是小兔子！兔子有长长的耳朵，短短的尾巴，最喜欢吃胡萝卜和青草。它跳起来蹦蹦跳跳的，好可爱呀！'",
      "- Each scene's concept must be a distinct knowledge point related to the topic.",
      '- visualDescription must describe specific characters, actions, items, and background.',
      '- Set voiceRole only when this scene is spoken in a distinct voice (child role-play, teacher aside, friend dialogue); ordinary narration leaves it out.',
      '',
      '## Performance (MANDATORY when the scene shows someone DOING something):',
      '- When a character actually moves or acts, fill "performance". It is an ORDERED list of',
      '  actions: the renderer plays them in array order, one camera, no cuts.',
      '- Two or three consecutive actions belong in ONE scene ("walks over -> points at the slide',
      '  -> says a line" = 3 actions), not three scenes. Splitting them turns a gesture into three',
      '  shot changes and the child loses the action. Max 3 actions per scene.',
      '- Every beat the narration describes must be playable by the declared actions (or by a',
      '  declared prop state change with "from"). Do NOT narrate a second event that no action can',
      '  perform — building the castle after handing over blocks, switching players, a crowd',
      '  arriving. Put that beat in the next scene with its own action, or omit it from the',
      '  narration. Text the picture cannot show is a failure, not decoration.',
      '- Write "performance.actors" once; each action inherits it. Inheritance only names the',
      '  cast — it does NOT make every actor perform. The renderer plays the whole action list',
      '  on ONE character (the first declared actor with a body); the other actors stand beside',
      '  it and only idle or clap. Handover / lift-together are the only two-actor actions.',
      '  If two characters act differently, that is two scenes, not two actions.',
      '- Only ONE hand-held prop is drawn per scene. Declare at most one prop with',
      '  place:"hand"; put other carried things on the ground or in another scene.',
      '- The narration may only name actors and props this scene declares: never mention an',
      '  animal that is not in performance.actors, and never say 拿着/抱着 about a prop this',
      '  scene does not carry. "一个人/独自" goes with a one-actor cast; "朋友们/大家一起玩"',
      '  goes with a cast of two or more.',
      '- handover: one character gives a prop to another (giver + receiver, set propId).',
      '- lift-together: two characters lift/carry one prop together (two helpers, set propId).',
      '- speak: a character speaks a line (speaker + optional target, set speech to the exact words).',
      '- point / hold: one character points at or holds a prop (helper, set propId).',
      '- slide: a character slides DOWN a slide (one helper, propId must be "slide"). narration must say',
      '  the character actually goes down ("从滑梯上滑下来"), not just climbs up.',
      '- dribble: a character bounces a ball (one helper, propId must be "ball").',
      '- climb: one character goes UP a ladder/steps (one helper, set propId to "slide" when the',
      '  thing being climbed belongs to a slide). narration must say the character goes up',
      '  ("一步一步爬上去"), not merely stands next to it. Do NOT use climb for "climbed up and',
      '  then slid down" — that is a slide scene, pick slide.',
      '- walk: one character moves across the frame — walking in from off-screen, or walking to a',
      '  place ("走过来""跑过去""走进森林"). Use it as the FIRST action of an intro scene, then',
      '  follow with point/speak, instead of leaving the character standing still.',
      `- ${SOLO_VERBS.join(' / ')} must be the ONLY action of its scene: the renderer plays just that`,
      '  action and drops every other action in the same scene. If the narration also walks over',
      '  or speaks first, put that in the previous scene.',
      `- ${TERMINAL_VERBS.join(' / ')} must be the LAST action: it ends with the character up high,`,
      '  and any action after it would teleport.',
      '- climb / walk need no extra field: the verb IS the action. Do not invent a "puppet" or',
      '  "motion" sub-object.',
      `- You may also fill performance.actions[].action3d = { motion, actorId } (motion: ${ACTION3D_MOTIONS.join(' / ')};`,
      `  the stage mesh comes from the motion: ${ACTION3D_MESH_HINT}).`,
      '  Do NOT invent coordinates, heights, durations or model file names — geometry and timing come',
      '  from the renderer asset registry, and anything you write there is ignored.',
      `- ${ACTION3D_ONLY_VERBS.join(' / ')} are 3D-only verbs: such an action must carry action3d, and only the`,
      `  blender-3d engine can draw it (the default renderer plays ${STAGE_3D_MOTIONS.join(' / ')} in 3D and falls`,
      '  back to a 2D picture for the rest, logging the reason). Declare them only when this lesson is',
      '  rendered by blender-3d; otherwise describe the beat with a 2D verb or leave it to narration.',
      '- Crucially: role "giver"/"speaker" must be the character the narration says is ACTING,',
      '  not merely the first one mentioned. Set speech only to words a character actually says—',
      '  never put teaching prompts like "小熊手里有什么？" into speech.',
      '- Do not also fill the legacy "interaction" field: it is only read when "performance" is absent.',
      '',
      '## Ensemble (same character, several instances):',
      `- When the narration counts copies of ONE character ("三只小兔""两只小熊"), set count on that`,
      `  actor only: 2-4. All verbs of the scene must be one of ${ENSEMBLE_VERBS.join(' / ')} — do NOT`,
      '  use ensemble for handover / lift-together / point / climb / slide / dribble.',
      '- count MUST be bound by a "quote": the exact narration fragment that contains that number',
      '  (e.g. narration "森林里来了三只小兔" -> count 3, quote "三只小兔"). A number elsewhere in',
      '  the narration does not count.',
      '- At most one actor per scene may carry count; other actors stay single.',
      '- Never invent extra actors to express a quantity — one actor with count is the contract.',
      '- If the scene cannot bind the number, leave count out; the renderer draws one actor.',
      '',
      '## Narrative Arc:',
      `- Scene 1: intro (引入主题，激发兴趣)`,
      `- Scenes 2-${sceneCount - 1}: core-concept/example/practice (展开知识点，举例说明)`,
      `- Scene ${sceneCount}: summary (总结回顾，巩固记忆)`,
      '',
      '## Visual Structure (exactly ONE owner per scene):',
      '- Choose ONE primary way to draw the scene: animationTemplate / figure / sceneGraph(+performance) / props+performance.',
      '- Use animationTemplate ONLY when a listed template can draw every subject, action and on-screen text this scene declares.',
      '- If no template can draw them, omit animationTemplate and let figure / sceneGraph / performance carry the scene.',
      '- Do NOT combine a template with figure / sceneGraph / performance: the template wins and the other structures are discarded.',
      '',
      '## Picture grammar (applies when the scene uses figure or sceneGraph):',
      '- Ask this question for every scene: "if I draw this knowledge as a shape, does the shape itself',
      '  explain it?"  Yes -> use figure.  No -> use sceneGraph.',
      '- USE figure when the knowledge IS a picture: rainbow (an arc of seven colours), solar system',
      '  (concentric orbits), magnifier (two rays meeting at the image point), earth layers, a lever.',
      '  These can never be expressed as "concept cards with labels plus arrows".',
      '- USE sceneGraph when the knowledge is a RELATIONSHIP between concepts: water cycle, food chain,',
      '  classification, comparison, part-whole. Nodes are concepts, relation is how they connect.',
      '- Exactly one of the two. If both are present the figure wins and sceneGraph is dropped.',
      '- A scene with neither falls back to a single generic card and looks like a slide, which is the',
      '  failure mode we are removing.',
      '',
      describeFigureGrammar(),
      '',
      'Reference sceneGraph grammar (only when visualMode is graph):',
      describeGraphGrammar(),
      '',
      describeChoreographyGrammar(ageGroup),
      '',
      style ? `## Visual Style: ${style}` : '',
      narration ? `## Additional Context: ${narration}` : '',
      '',
      SCENE_CONTRACT_PROMPT,
      '',
      buildTemplatePromptContext(),
      '',
      attempt && attempt > 1 ? retryNote : '',
      'Return strict JSON only, no markdown, no explanation.',
      'JSON schema:',
      schema,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private sanitizeStoryboard(
    raw: Record<string, any>,
    topic: string,
    domain: string,
    expectedSceneCount: number,
    ageGroup: AgeGroup,
    templateDrops?: string[],
  ): VideoStoryboard {
    const rawScenes = Array.isArray(raw?.scenes) ? raw.scenes : [];

    const scenes = rawScenes
      .slice(0, expectedSceneCount)
      .map((s: any, i: number) => this.sanitizeScene(s, i, ageGroup, templateDrops));

    if (scenes.length < 3) {
      throw new Error('Too few valid scenes');
    }

    const visualTheme = raw?.visualTheme || {};
    const mood = this.toText(visualTheme.mood);

    return {
      title: this.toText(raw?.title, `认识${topic}`).slice(0, 24),
      topic,
      domain,
      totalDurationSec: scenes.reduce((sum, s) => sum + s.durationSec, 0),
      sceneCount: scenes.length,
      scenes,
      visualTheme: {
        primaryPalette: this.toHexColor(visualTheme.primaryPalette, '#E8F8FF'),
        accentColor: this.toHexColor(visualTheme.accentColor, '#00B4D8'),
        mood: VALID_MOODS.has(mood) ? (mood as VideoStoryboard['visualTheme']['mood']) : 'playful',
      },
      narrativeArc: 'introduction → exploration → practice → summary',
    };
  }

  /**
   * ≤1 轮 figure 修复：校验拒掉的 figure 把原因喂回创作模型重画一次。
   * 只跑一次（不随 attempt 循环重试），修不好保留原拒绝结果，日志记因。
   */
  private async repairRejectedFigures(storyboard: VideoStoryboard): Promise<void> {
    const accent = storyboard.visualTheme.accentColor;
    const rejects: FigureReject[] = [];
    storyboard.scenes.forEach((scene, i) => {
      if (!scene.figure) return;
      const r = normalizeFigureSpec(scene.figure, accent);
      if (r.ok) return;
      rejects.push({
        sceneIndex: i,
        title: scene.title,
        narration: scene.narration,
        accent,
        // strictNullChecks=false 下判别联合不收窄，显式断言拒绝分支
        reason: (r as { ok: false; reason: string }).reason,
        figure: scene.figure,
      });
    });
    if (!rejects.length) return;

    const fixed = await repairFigures(this.llmClient, rejects, this.llmClient.authorModel);
    if (!fixed) {
      this.logger.warn(
        `Figure repair round produced no fixes for ${rejects.length} rejected figure(s): ` +
          rejects.map((r) => `scene${r.sceneIndex + 1}(${r.reason})`).join(', '),
      );
      return;
    }
    for (const [index, spec] of fixed) {
      storyboard.scenes[index].figure = spec;
    }
    this.logger.log(`Figure repair round fixed ${fixed.size}/${rejects.length} rejected figure(s)`);
  }

  /**
   * 画板闸门：修图轮之后仍不合格的 figure 在生成期摘掉。
   *
   * 预检只该拦"整幕没有任何可画结构"；一张修不好的画板不该连累同幕的
   * sceneGraph / 演出 / 道具。摘掉的幕写进 generationNotes，QA 低分时能归因。
   */
  private dropUnrenderableFigures(storyboard: VideoStoryboard): void {
    const dropped = dropUnrenderableFigures(
      storyboard.scenes,
      storyboard.visualTheme?.accentColor,
    );
    for (const item of dropped) {
      this.logger.warn(
        `[dropUnrenderableFigures] scene-${item.sceneIndex + 1}` +
          `${item.title ? `「${item.title}」` : ''}: figure dropped (${item.reason})`,
      );
    }
  }

  /**
   * 旁白主体缺口回修（≤1 轮抽取 + ≤1 轮补全），在分镜定稿后只跑一次。
   *
   * 不放进 attempt 循环：补主体是定点修补，整份重掷反而会让别处变差；
   * 也不放装配期：那里没有分镜回炉的预算，且 QA 之后会再次装配。
   * 只在道具契约开启时跑（关闭时下游不读 props，补了也是白补）；
   * 任何失败都保留原分镜。就地改写 storyboard.scenes。
   */
  private async closeSubjectGapsOnce(
    storyboard: VideoStoryboard,
    ageGroup: AgeGroup,
    deadlineAt = 0,
  ): Promise<void> {
    if (sceneContractMode() === 'off' || process.env.SUBJECT_GAP_REPAIR === 'off') return;
    // 回修是锦上添花：实测 10~60 秒。离分镜截止不到这么久就不做，别为补一个道具丢掉整片
    if (deadlineAt && Date.now() + SUBJECT_GAP_REPAIR_RESERVE_MS > deadlineAt) {
      this.logger.warn('Subject gap repair skipped: too close to the storyboard deadline');
      return;
    }
    try {
      const { scenes, reports } = await closeSubjectGaps(
        this.llmClient,
        storyboard.scenes,
        (index, patch) => {
          const scene = storyboard.scenes[index] as StoryboardScene & Record<string, any>;
          try {
            return this.sanitizeScene(
              {
                ...scene,
                ...(patch.props ? { props: patch.props } : {}),
                ...(patch.performance ? { performance: patch.performance } : {}),
              },
              index,
              ageGroup,
            );
          } catch {
            return null;
          }
        },
        this.llmClient.authorModel,
      );
      storyboard.scenes = scenes;
      for (const report of reports) {
        const label = `scene-${report.sceneIndex + 1}`;
        if (report.after.length) {
          const scene = storyboard.scenes[report.sceneIndex];
          scene.generationNotes = { ...(scene.generationNotes ?? {}), subjectGaps: report.after };
        }
        if (report.repaired) {
          this.logger.log(
            `Subject gap repaired ${label}: [${report.before.join(',')}] -> still missing [${report.after.join(',')}]`,
          );
        } else {
          this.logger.warn(`Subject gap unresolved ${label}: [${report.before.join(',')}]`);
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `Subject gap repair skipped: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /**
   * 三维动作的道具引用契约：propId 要么指向本幕 props[] 声明的道具，要么是
   * 动词自己的布景 mesh（slide / ball）。引用写错不再作废动作（那会连演员
   * 一起丢掉），但要在生成期回喂：注册表按动词取 mesh，画面是否对得上由
   * QA 判断，模型这里还有机会改正引用或换个动词。
   *
   * 同一类问题还有"会被丢弃的动作"：独占动词与别的动作同幕、终态动作后还有动作。
   * 渲染装配用 composePerformance 丢掉它们只记一条 warn，成片里就只演了一部分
   * （实测任务 85 第 3 幕"多动作幕只演了主动作"）。这里用同一个函数在生成期判定。
   */
  private auditStageProps(storyboard: VideoStoryboard): string[] {
    const issues: string[] = [];
    for (const scene of storyboard.scenes) {
      for (const violation of action3dPropViolations(scene)) {
        issues.push(
          `scene「${scene.title}」 stage-prop-mismatch: action ${violation} has an unresolved prop reference — ` +
            `propId must name a prop declared in this scene's props[] or the motion's own stage mesh ` +
            `(${ACTION3D_MESH_HINT}); declare the prop or pick an action that fits the narration`,
        );
      }
      const dropped = droppedPerformanceVerbs(scene.performance);
      if (dropped.length) {
        issues.push(
          `scene「${scene.title}」 performance-dropped: actions [${dropped.join(', ')}] will not play — ` +
            `${SOLO_VERBS.join('/')} must be the only action of a scene and ${TERMINAL_VERBS.join('/')} must be last; ` +
            `move the other actions to an adjacent scene or remove them`,
        );
      }
    }
    return issues;
  }

  /**
   * 逐场景检查两件事：画面节点是否都被旁白念到、一屏是否塞了太多概念。
   *
   * 旁白和 sceneGraph 是同一次调用产出的，但两边互不校验，于是会出现画面上挂着
   * 「白云」卡、旁白却只说"水汽飞到天上，遇冷变回小水珠"——云这个节点从头到尾没被念到。
   * 这类缺口在实测里占 22%，且集中在最需要画面解释的抽象概念上，靠渲染侧补不回来。
   *
   * 密度那一项是后加的：group 一屏塞 9 个节点（三组颜色 × 三个水果）时，覆盖率可能
   * 100%（每个名字都念到了），但旁白只能连报，孩子抓不住任何一个。覆盖率审计看不见
   * 这一档，所以单列一个计数。
   *
   * 三个返回值口径不同，别混用：
   * - `issues` 是回喂 LLM 的话术，密度最多 1 条 + 覆盖最多 2 条（再多会把 prompt 预算吃光）；
   * - `missingCount` / `crowdedCount` 是**计数**，用于重试留优。
   */
  private auditNarrationCoverage(storyboard: { scenes: StoryboardScene[] }): {
    issues: string[];
    missingCount: number;
    crowdedCount: number;
  } {
    const issues: string[] = [];
    const densityIssues: string[] = [];
    let missingCount = 0;
    let crowdedCount = 0;
    for (const scene of storyboard.scenes) {
      const graph = normalizeSceneGraph(scene.sceneGraph);
      if (!graph) continue;
      const density = auditGraphDensity(graph);
      if (density.crowded) {
        crowdedCount += 1;
        if (densityIssues.length < 1) {
          densityIssues.push(formatDensityFeedback(scene.title, graph.relation, density.nodes));
        }
      }
      const coverage = auditGraphNarration(graph, scene.narration);
      if (coverage.missing.length === 0) continue;
      missingCount += coverage.missing.length;
      if (issues.length < 2) {
        issues.push(formatCoverageFeedback(scene.title, scene.narration, coverage));
      }
    }
    // 密度问题排在前面：它是结构性的（要拆屏），覆盖缺失往往删个节点就能补
    return { issues: [...densityIssues, ...issues], missingCount, crowdedCount };
  }

  /**
   * 契约覆盖（方案 §5、§9）：逐幕核对声明与旁白。
   *
   * 两段判定：
   *  1) 旁白–演出闭合（所有模式）：旁白点名但声明里没有的角色/动作/承载，
   *     以及一幕只能演一个人、手里只能拿一个道具这些渲染器能力边界。
   *     这些不是"参数不合法"，是画面永远兑现不了的句子，必须回喂重写。
   *  2) v2 声明自洽：时段、数量/状态的 `quote` 绑定、编号轨道、锚点。
   *     `props` 模式下游不读这些字段，提前要求只会让模型写一批会被静默
   *     丢掉的声明，所以这一段只开 v2。
   *
   * `quote` 里是否包含道具名只作提示（§5.3）：做成硬校验就要做同义词匹配，
   * 又回到词表了。
   */
  private auditContractCoverage(storyboard: VideoStoryboard): {
    issues: string[];
    problems: number;
  } {
    const issues: string[] = [];
    let problems = 0;
    for (const scene of storyboard.scenes) {
      const label = `scene「${scene.title}」`;
      for (const staging of auditNarrationStaging(scene, scene.narration)) {
        problems += 1;
        if (issues.length < 4) {
          issues.push(`${label} ${staging.code}: ${staging.detail}`);
        }
      }
      if (sceneContractMode() !== 'v2') continue;
      const audit = auditSceneContract(
        scene,
        scene.narration,
        scene.animationTemplate?.id,
        scene.animationTemplate?.params,
      );
      problems += audit.problems.length;
      for (const problem of audit.problems) {
        if (issues.length >= 4) break;
        issues.push(`${label} ${problem.code}: ${problem.detail}`);
      }
      for (const hint of audit.hints) {
        if (issues.length >= 4) break;
        issues.push(`${label} 建议: ${hint}`);
      }
    }
    return { issues, problems };
  }

  /**
   * 群像声明（actors[].count/quote）的问题码，回喂给分镜模型。
   * 与道具数量一样属于"声明必须被旁白数字绑定"，但不致命：
   * 重试用尽后由 dropInvalidEnsembles 摘掉 count，画面退回单演员。
   */
  private auditEnsembles(storyboard: VideoStoryboard, ageGroup: AgeGroup): string[] {
    const issues: string[] = [];
    for (const scene of storyboard.scenes) {
      const violations = ensembleViolations(
        scene as unknown as Record<string, any>,
        scene.narration,
        ageGroup,
      );
      for (const violation of violations) {
        if (issues.length >= 2) break;
        issues.push(`scene「${scene.title}」 ${violation}`);
      }
    }
    return issues;
  }

  private sanitizeScene(
    raw: Record<string, any>,
    index: number,
    ageGroup: AgeGroup,
    templateDrops?: string[],
  ): StoryboardScene {
    const emphasis = this.toText(raw?.emphasis);
    const transition = this.toText(raw?.transitionToNext);

    // beats 的推导/校验需要知道画面里有哪些可聚焦的主体：
    // graph 用生产同一个 normalize（非法图=null，退回无节点推导），figure 只取标签文字
    const graph = normalizeSceneGraph(raw?.sceneGraph);
    const narration = this.toText(raw?.narration, `我们一起来学习吧。`).slice(0, 200);
    const contract = normalizeSceneContract(raw);
    const sceneDrops: string[] = [];
    // action.* 模板缺主体时，用分镜里已声明的 sceneGraph 节点兜底（实测 recap 因此只剩文字清单）
    const animationTemplate = this.sanitizeAnimationTemplate(
      raw?.animationTemplate,
      this.toText(raw?.title ?? raw?.scene),
      graph ? graph.nodes.map((node) => node.label) : undefined,
      { narration, declaredSemantics: declaredSemanticsOf(contract) },
      sceneDrops,
    );
    const sceneTitle = this.toText(raw?.title, `场景${index + 1}`).slice(0, 24);
    for (const drop of sceneDrops) templateDrops?.push(`scene「${sceneTitle}」 template-dropped: ${drop}`);
    const figureLabels = Array.isArray(raw?.figure?.labels)
      ? raw.figure.labels
          .map((l: any) => this.toText(l?.text))
          .filter((t: string) => !!t)
          .slice(0, 12)
      : [];
    const beats = sanitizeBeats(raw?.beats, { narration, graph, figureLabels }, ageGroup);

    return {
      id: this.toText(raw?.id, `scene-${index + 1}`).slice(0, 20),
      sequence: index + 1,
      title: this.toText(raw?.title, `场景${index + 1}`).slice(0, 24),
      concept: this.toText(raw?.concept).slice(0, 60) || `知识点${index + 1}`,
      narration,
      voiceRole: normalizeVoiceRole(raw?.voiceRole),
      onScreenText: this.toText(raw?.onScreenText).slice(0, 30) || undefined,
      visualDescription: this.toText(raw?.visualDescription).slice(0, 120) || undefined,
      durationSec: Math.max(3, Math.min(30, this.toSafeInt(raw?.durationSec, 6))),
      transitionToNext: VALID_TRANSITIONS.has(transition)
        ? (transition as StoryboardScene['transitionToNext'])
        : 'fade',
      emphasis: VALID_EMPHASIS.has(emphasis)
        ? (emphasis as StoryboardScene['emphasis'])
        : index === 0
          ? 'intro'
          : 'core-concept',
      ...(animationTemplate ? { animationTemplate } : {}),
      ...(contract.setting ? { setting: contract.setting } : {}),
      ...(contract.styleId ? { styleId: contract.styleId } : {}),
      // 编号轨道可以写在根字段；下游装配要能读到原始声明（归一化在 learning 层）
      ...(raw?.track && typeof raw.track === 'object' && !Array.isArray(raw.track)
        ? { track: raw.track as Record<string, unknown> }
        : {}),
      ...(raw?.figure && typeof raw.figure === 'object'
        ? { figure: raw.figure as Record<string, unknown> }
        : {}),
      ...(raw?.sceneGraph && typeof raw.sceneGraph === 'object'
        ? { sceneGraph: raw.sceneGraph as Record<string, unknown> }
        : {}),
      // 道具声明必须跟着 sanitize 走：这里是分镜从 LLM 进入下游的唯一入口，
      // 白名单漏一个字段，整条"声明→现画→挂到手上"的链路就会静默失效。
      // 只做形状过滤，具体校验由 learning 层的 normalizeDeclaredProps 负责。
      ...(Array.isArray(raw?.props)
        ? {
            props: raw.props
              .filter((p: unknown) => p && typeof p === 'object' && !Array.isArray(p))
              .slice(0, 3) as Record<string, unknown>[],
          }
        : {}),
      ...(raw?.performance && typeof raw.performance === 'object'
        ? { performance: raw.performance as Record<string, unknown> }
        : {}),
      ...(raw?.interaction && typeof raw.interaction === 'object'
        ? { interaction: raw.interaction as Record<string, unknown> }
        : {}),
      beats,
      ...(sceneDrops.length ? { generationNotes: { templateDropped: sceneDrops } } : {}),
    };
  }

  private sanitizeAnimationTemplate(
    raw: any,
    title?: string,
    subjectHints?: string[],
    fitInput?: { narration: string; declaredSemantics: DeclaredSemantics },
    drops?: string[],
  ): { id: string; params: Record<string, any>; templateReason?: string } | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const id = this.toText(raw?.id);
    if (!id || !KNOWN_TEMPLATE_IDS.has(id)) return undefined;
    const params =
      raw.params && typeof raw.params === 'object' ? (raw.params as Record<string, any>) : {};
    // action.* 模板：参数补不齐就丢弃（回退到无模板的旧路径），不渲染空画面
    const check = checkActionTemplate(id, params, { title, subjectHints });
    if (check.kind === 'rejected') return undefined;
    const normalizedParams =
      check.kind === 'ok' ? (check.params as unknown as Record<string, any>) : params;
    const templateReason = this.toText(raw?.templateReason).slice(0, 120) || undefined;
    // 引用 + 能力核对：没有 templateReason 时按开关走灰度（off=保留并记 unverified）
    if (fitInput) {
      const fit = checkTemplateFit(id, {
        templateReason,
        narration: fitInput.narration,
        params: normalizedParams,
        declaredSemantics: fitInput.declaredSemantics,
      });
      if (!fit.fit) {
        this.logger.warn(
          `[sanitizeAnimationTemplate] drop ${id} (${fit.reason}): ${fit.detail}`,
        );
        drops?.push(`${id} (${fit.reason}): ${fit.detail}`);
        return undefined;
      }
    }
    return {
      id,
      params: normalizedParams,
      ...(templateReason ? { templateReason } : {}),
    };
  }

  private buildFallbackStoryboard(
    topic: string,
    domain: string,
    ageGroup: AgeGroup,
    sceneCount: number,
  ): VideoStoryboard {
    const scenes: StoryboardScene[] = [];

    for (let i = 0; i < sceneCount; i += 1) {
      const emphasis =
        i === 0
          ? 'intro'
          : i === sceneCount - 1
            ? 'summary'
            : i % 2 === 0
              ? 'core-concept'
              : 'example';

      scenes.push({
        id: `scene-${i + 1}`,
        sequence: i + 1,
        title: `${topic} ${i + 1}`,
        concept: `${topic}的知识点${i + 1}`,
        narration: `我们来学习${topic}的第${i + 1}个知识点。`,
        onScreenText: `${topic} ${i + 1}`,
        visualDescription: `${topic}相关的场景${i + 1}`,
        durationSec: 6,
        transitionToNext: i < sceneCount - 1 ? 'fade' : 'fade',
        emphasis,
        beats: sanitizeBeats(
          undefined,
          { narration: `我们来学习${topic}的第${i + 1}个知识点。` },
          ageGroup,
        ),
      });
    }

    return {
      title: `认识${topic}`,
      topic,
      domain,
      totalDurationSec: sceneCount * 6,
      sceneCount,
      scenes,
      visualTheme: {
        primaryPalette: '#E8F8FF',
        accentColor: '#00B4D8',
        mood: 'playful',
      },
      narrativeArc: 'introduction → exploration → practice → summary',
    };
  }

  private inferDomain(topic: string): string {
    if (/(字|词|故事|阅读|拼音|说话|儿歌|古诗|汉字|朗读|绘本)/.test(topic)) return 'language';
    if (/(数|加|减|形状|算|计数|数学|图形|规律)/.test(topic)) return 'math';
    if (
      /(动物|植物|水|四季|天气|身体|声音|光|地球|月亮|太阳|星星|种子|花|树|鱼|鸟|昆虫|恐龙)/.test(
        topic,
      )
    )
      return 'science';
    if (/(画|颜色|音乐|唱歌|手工|折纸|涂色|艺术)/.test(topic)) return 'art';
    if (/(情绪|朋友|家庭|习惯|安全|礼貌|分享|作息|节日)/.test(topic)) return 'social';
    return 'science';
  }

  private extractJsonObject(text: string): Record<string, any> | null {
    const source = this.toText(text);
    if (!source) return null;

    try {
      const parsed = JSON.parse(source);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      // continue to fallbacks
    }

    const codeBlock =
      source.match(/```json\s*([\s\S]*?)```/i) || source.match(/```\s*([\s\S]*?)```/i);
    if (codeBlock?.[1]) {
      try {
        const parsed = JSON.parse(codeBlock[1].trim());
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        // continue
      }
    }

    const firstBrace = source.indexOf('{');
    const lastBrace = source.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(source.slice(firstBrace, lastBrace + 1));
        return parsed && typeof parsed === 'object' ? parsed : null;
      } catch {
        // continue
      }
    }

    return null;
  }

  private toText(value: unknown, fallback = ''): string {
    if (value == null) return fallback;
    const text = String(value).replace(/\s+/g, ' ').trim();
    return text || fallback;
  }

  private toSafeInt(value: unknown, fallback: number): number {
    const n = Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : fallback;
  }

  private toHexColor(value: unknown, fallback: string): string {
    const text = this.toText(value);
    if (/^#[0-9A-Fa-f]{6}$/.test(text)) return text;
    return fallback;
  }
}
