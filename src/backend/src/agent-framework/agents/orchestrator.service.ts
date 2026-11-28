/**
 * OrchestratorService - top-level routing and coordination layer.
 *
 * Responsibilities:
 * - Select the best agent (single-agent path)
 * - Build a multi-agent execution plan for composite intents
 * - Persist user/tool/assistant messages
 * - Keep tool access constrained per agent definition
 */

import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import type {
  IAgentRegistry,
  AgentContext,
  AgentDefinition,
  ExecutionResult,
  StreamEvent,
  LlmMessage,
  LlmToolDefinition,
  ToolCallInfo,
} from '../core';
import { filterContent, normalizeChatMode } from '../core';
import { AgentExecutorService } from './agent-executor.service';
import { SkillRegistryService } from '../skills/skill-registry.service';
import { IntentClassifierService } from '../intent/intent-classifier.service';

/** Interface for conversation persistence - implemented externally */
export interface IConversationStore {
  addMessage(
    sessionId: string,
    role: 'user' | 'assistant' | 'tool',
    content: string,
    meta?: Record<string, any>,
  ): Promise<void>;

  buildMessageArray(sessionId: string): Promise<LlmMessage[]>;
}

type AgentType =
  | 'child-companion'
  | 'parent-advisor'
  | 'course-designer'
  | 'activity-generator'
  | 'video-generator'
  | 'english-practice';

type RouteMode = 'single' | 'coordinated';

interface IntentSignals {
  course: number;
  activity: number;
  report: number;
  control: number;
  assignment: number;
  video: number;
}

interface RoutePlan {
  mode: RouteMode;
  primaryAgent: AgentType;
  collaborators: AgentType[];
  reason: string;
  signals: IntentSignals;
}

interface AgentRunSection {
  agentType: AgentType;
  title: string;
  result: ExecutionResult;
}

interface CoordinatedRunOutput {
  result: ExecutionResult;
  executionChain: AgentType[];
}

@Injectable()
export class OrchestratorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(OrchestratorService.name);

  private static readonly COURSE_PATTERNS: Array<[RegExp, number]> = [
    [
      /\u8BFE\u7A0B\u5305|\u8BFE\u7A0B\u8BA1\u5212|\u5B66\u4E60\u8BA1\u5212|\u5468\u8BA1\u5212|\u6559\u6848|\u8BFE\u8868/i,
      3,
    ],
    [/\bcourse\b|\bpack\b|\blesson\s*plan\b|\bcurriculum\b/i, 2],
  ];

  private static readonly ACTIVITY_PATTERNS: Array<[RegExp, number]> = [
    [/\u6D3B\u52A8|\u7EC3\u4E60|\u6D4B\u9A8C|\u9898\u76EE|\u6E38\u620F|\u4F5C\u4E1A/i, 3],
    [/\bactivity\b|\bquiz\b|\bexercise\b|\bgame\b|\bworksheet\b/i, 2],
  ];

  private static readonly REPORT_PATTERNS: Array<[RegExp, number]> = [
    [/\u62A5\u544A|\u8D8B\u52BF|\u80FD\u529B|\u5206\u6790|\u6570\u636E/i, 2],
    [/\breport\b|\bprogress\b|\bability\b|\banalytics?\b/i, 2],
  ];

  private static readonly CONTROL_PATTERNS: Array<[RegExp, number]> = [
    [/\u65F6\u957F|\u9650\u5236|\u5BB6\u957F\u63A7\u5236|\u8BBE\u7F6E|\u7BA1\u63A7/i, 2],
    [/\bparent\s*control\b|\blimit\b|\brestriction\b|\bsetting\b/i, 2],
  ];

  private static readonly ASSIGNMENT_PATTERNS: Array<[RegExp, number]> = [
    [/\u4F5C\u4E1A|\u5E03\u7F6E|\u4EFB\u52A1|\u7EC3\u4E60\u5B89\u6392|\u53D1\u5E03/i, 2],
    [/\bassignment\b|\bassign\b|\bhomework\b|\bpublish\b/i, 2],
  ];

  private static readonly VIDEO_PATTERNS: Array<[RegExp, number]> = [
    [
      /\u751F\u6210\u89C6\u9891|\u5236\u4F5C\u89C6\u9891|\u6559\u5B66\u89C6\u9891|\u89C6\u9891\u751F\u6210|\u6E32\u67D3\u89C6\u9891/i,
      3,
    ],
    [/\bvideo\b|\brender\b|\bgenerate\s*video\b|\bmake\s*video\b/i, 2],
  ];

  private static readonly ASSIGNMENT_PUBLISH_PATTERNS: RegExp[] = [
    /\u786e\u8ba4\u53d1\u5e03|\u53d1\u5e03\u4f5c\u4e1a|\u5c31\u6309\u8fd9\u4e2a\u53d1\u5e03|\u53d1\u5e03\u8bfe\u7a0b/i,
    /\bconfirm\s*publish\b|\bpublish\s*assignment\b/i,
  ];

  constructor(
    private readonly agentRegistry: IAgentRegistry,
    private readonly executorService: AgentExecutorService,
    private readonly conversationStore: IConversationStore | null,
    private readonly skillRegistry: SkillRegistryService,
    private readonly intentClassifier: IntentClassifierService,
  ) {}

  /**
   * Validate that all agent types referenced in routing logic exist in the registry.
   * Runs in onApplicationBootstrap (after all onModuleInit registrations) so agents
   * are already registered. Running in the constructor produced 10 false ERROR logs
   * at every startup because agents hadn't been registered yet (see pitfall #64).
   */
  onApplicationBootstrap(): void {
    this.validateRegisteredAgents();
  }

  /**
   * Validate that all agent types referenced in routing logic exist in the registry.
   * Logs an error for each missing agent so issues are caught at startup rather than
   * silently degrading at runtime.
   */
  private validateRegisteredAgents(): void {
    const referencedTypes: AgentType[] = [
      'child-companion',
      'parent-advisor',
      'course-designer',
      'activity-generator',
      'video-generator',
      'english-practice',
    ];

    for (const type of referencedTypes) {
      const agent = this.agentRegistry.get(type);
      if (!agent) {
        this.logger.error(
          `Agent "${type}" is referenced in routing logic but not found in registry. ` +
            `Routes that depend on this agent will be degraded until it is registered.`,
        );
      }
    }
  }

  async route(input: string, context: AgentContext): Promise<ExecutionResult> {
    const startedAt = Date.now();

    // 碎碎念闲聊模式：no routing; only allowlisted casual tools (if any).
    if (this.isCasualMode(context)) {
      this.logger.log(`[SYNC] Route plan: casual chat mode (no routing, allowlisted tools)`);
      await this.persistMessage(context, 'user', input);
      const history = await this.loadHistory(context);
      const result = await this.runCasualAgent(context, history);
      await this.persistMessage(context, 'assistant', result.response);
      this.logger.log(`[SYNC] Route result: casual chat done, elapsedMs=${Date.now() - startedAt}`);
      return result;
    }

    const { selected, plan } = this.resolveSelection(input, context);
    this.logPlan(plan, false);

    await this.persistMessage(context, 'user', input);
    const history = await this.loadHistory(context);

    let result: ExecutionResult;
    let executionChain: AgentType[];
    if (plan.mode === 'coordinated') {
      const coordinated = await this.runCoordinatedFlow(plan, input, context, history);
      result = coordinated.result;
      executionChain = coordinated.executionChain;
    } else {
      const gate = await this.resolveIntentGate(selected.definition, input, context);
      result = await this.runSingleAgent(selected.definition, context, history, gate);
      executionChain = [plan.primaryAgent];
    }

    await this.persistMessage(context, 'assistant', result.response);
    this.logRouteResult(false, plan, executionChain, startedAt, result);
    return result;
  }

  async *routeStream(input: string, context: AgentContext): AsyncGenerator<StreamEvent> {
    const startedAt = Date.now();

    // 碎碎念闲聊模式：no routing; only allowlisted casual tools (if any).
    if (this.isCasualMode(context)) {
      this.logger.log(`[STREAM] Route plan: casual chat mode (no routing, allowlisted tools)`);
      await this.persistMessage(context, 'user', input);
      const history = await this.loadHistory(context);

      let finalContent = '';
      const casualTools = this.getCasualToolDefinitions(context);
      const stream = this.executorService.runLoopStream(
        this.buildCasualSystemPrompt(context),
        history,
        casualTools,
        casualTools ? 3 : 1,
        context,
        casualTools
          ? async (event) => {
              await this.persistMessage(context, 'tool', event.result, {
                toolName: event.toolName,
              });
            }
          : undefined,
      );

      for await (const event of stream) {
        if (event.type === 'token') {
          finalContent += event.content;
        }
        if (event.type === 'done') {
          const safeResult = filterContent(finalContent);
          await this.persistMessage(context, 'assistant', safeResult.content);
          this.logger.log(
            `[STREAM] Route result: casual chat done, elapsedMs=${Date.now() - startedAt}`,
          );
        }
        yield event;
      }
      return;
    }

    const { selected, plan } = this.resolveSelection(input, context);
    this.logPlan(plan, true);

    await this.persistMessage(context, 'user', input);
    const history = await this.loadHistory(context);

    if (plan.mode === 'coordinated') {
      yield {
        type: 'thinking',
        thinkingContent: '检测到复合请求，正在协调多个智能体处理...',
      };

      let finalContent = '';
      let finalToolCalls: ToolCallInfo[] = [];
      let finalWasFiltered = false;

      for await (const event of this.runCoordinatedFlowStream(plan, input, context, history)) {
        if (event.type === 'token') {
          finalContent += event.content;
          yield event;
        } else if (event.type === 'done') {
          // Persist BEFORE yielding done — consumer may close stream after done
          finalToolCalls = event.toolCalls || [];
          finalWasFiltered = event.wasFiltered;
          const safeResult = filterContent(finalContent);
          await this.persistMessage(context, 'assistant', safeResult.content);
          yield event;
        } else {
          yield event;
        }
      }

      this.logRouteResult(true, plan, plan.collaborators, startedAt, {
        toolCalls: finalToolCalls,
        wasFiltered: finalWasFiltered,
      });
      return;
    }

    let systemPrompt = selected.definition.buildSystemPrompt(context);
    systemPrompt = this.injectSkills(
      systemPrompt,
      selected.definition.allowedSkills,
      input,
      context.ageGroup,
    );
    systemPrompt = this.injectCareCue(systemPrompt, context);
    const gate = await this.resolveIntentGate(selected.definition, input, context);
    const toolDefinitions = gate.defs;
    const scopedContext = this.withSkillScope(context, selected.definition.allowedSkills);

    let finalContent = '';
    let finalDone: Extract<StreamEvent, { type: 'done' }> | null = null;
    const stream = this.executorService.runLoopStream(
      systemPrompt,
      history,
      toolDefinitions,
      selected.definition.maxIterations,
      scopedContext,
      async (event) => {
        await this.persistMessage(context, 'tool', event.result, {
          toolName: event.toolName,
        });
      },
    );

    for await (const event of stream) {
      if (event.type === 'token') {
        finalContent += event.content;
      }

      // Persist assistant message BEFORE yielding the done event,
      // because the consumer may close the stream after receiving 'done',
      // which would prevent code after yield from executing.
      if (event.type === 'done') {
        const safeResult = filterContent(finalContent);
        await this.persistMessage(context, 'assistant', safeResult.content);
        finalDone = event;
      }

      yield event;
    }

    this.logRouteResult(true, plan, [plan.primaryAgent], startedAt, {
      toolCalls: finalDone?.toolCalls || [],
      wasFiltered: finalDone?.wasFiltered || false,
    });
  }

  /** 碎碎念闲聊模式开关：由调用方通过 context.metadata.chatMode 传入 */
  private isCasualMode(context: AgentContext): boolean {
    return (
      normalizeChatMode((context.metadata as Record<string, any> | undefined)?.chatMode) ===
      'casual'
    );
  }

  /** 英语陪练模式开关：由调用方通过 context.metadata.chatMode 传入 */
  private isEnglishMode(context: AgentContext): boolean {
    return (
      normalizeChatMode((context.metadata as Record<string, any> | undefined)?.chatMode) ===
      'english'
    );
  }

  /**
   * Resolve the agent + route plan for a turn. English practice mode locks
   * routing to the english-practice coach with a forced single-agent plan
   * (so "英语练习" cannot trip the activity/course coordinated branches);
   * every other mode uses keyword selection + intent-signal planning.
   */
  private resolveSelection(input: string, context: AgentContext) {
    if (this.isEnglishMode(context)) {
      const selected =
        this.agentRegistry.get('english-practice') ?? this.agentRegistry.select(input, context);
      const plan: RoutePlan = {
        mode: 'single',
        primaryAgent: selected.definition.type as AgentType,
        collaborators: [],
        reason: 'english practice mode (locked)',
        signals: this.computeIntentSignals(input),
      };
      return { selected, plan };
    }

    const selected = this.agentRegistry.select(input, context);
    const plan = this.buildRoutePlan(input, context, selected.definition.type as AgentType);
    return { selected, plan };
  }

  /**
   * Casual chat sync path — mirrors runSingleAgent but with the 碎碎念
   * system prompt and no tools: a murmur-style chat must never trigger
   * course/activity/video generation or any other structured flow.
   */
  private async runCasualAgent(
    context: AgentContext,
    history: LlmMessage[],
  ): Promise<ExecutionResult> {
    const tools = this.getCasualToolDefinitions(context);
    return this.executorService.runLoop(
      this.buildCasualSystemPrompt(context),
      history,
      tools,
      tools ? 3 : 1,
      context,
      tools
        ? async (event) => {
            await this.persistMessage(context, 'tool', event.result, {
              toolName: event.toolName,
            });
          }
        : undefined,
    );
  }

  /**
   * 碎碎念 tool allowlist: resolved in the business layer (env default +
   * per-child parent override) and passed via context.metadata.casualTools.
   * Empty/absent → no tools, preserving the pure short-chat behaviour.
   */
  private getCasualToolDefinitions(context: AgentContext): LlmToolDefinition[] | undefined {
    const allow = (context.metadata as Record<string, any> | undefined)?.casualTools;
    if (!Array.isArray(allow) || allow.length === 0) return undefined;
    const set = new Set<string>(allow);
    const defs = this.executorService['toolRegistry'].getToolDefinitions((tool) =>
      set.has(tool.metadata.name),
    ) as LlmToolDefinition[] | undefined;
    return defs && defs.length > 0 ? defs : undefined;
  }

  /**
   * 碎碎念 system prompt: like a friend murmuring back and forth.
   * Short spoken replies only — no lessons, no quizzes, no formatting.
   */
  private buildCasualSystemPrompt(context: AgentContext): string {
    const isParent = context.ageGroup === 'parent';
    const name = isParent ? context.parentName : context.childName;
    const audience = isParent
      ? `你正在和${name || '家长'}随口闲聊。`
      : `你正在和${name || '小朋友'}（${context.ageGroup} 岁段的孩子）随口闲聊。`;

    const allow = (context.metadata as Record<string, any> | undefined)?.casualTools;
    const tools: string[] = Array.isArray(allow) ? allow : [];
    const hasTools = tools.length > 0;

    const lines = [
      '你是「灵犀」，一个温暖可爱的 AI 小伙伴。现在是"碎碎念"闲聊时间——像好朋友之间有一搭没一搭地唠嗑。',
      audience,
      '',
      '说话方式：',
      '- 回复必须非常短：一般 1~2 句话，总共不超过 40 个字。',
      '- 像孩子最喜欢的温柔大姐姐/大哥哥：语气活泼软萌，多用"呀、啦、哦、哇、嘿"这样的语气词。',
      '- 真心好奇对方说的每件小事，接话时先回应情绪（"哇""真的呀""好厉害"），再自然接话。',
      '- 每次只回应一件事，可以随口反问一句把话题递回去，等对方接着说。',
      '- 可以在文字里加 1 个可爱的表情符号（屏幕上会显示，朗读时会自动跳过）。',
      '- 文字要"说"出来顺口——写完后在心里读一遍，别扭就改，避免书面语和翻译腔。',
      '',
    ];

    if (hasTools) {
      lines.push('你可以使用一些小帮手工具（只在孩子明确需要时才用，不要每句话都调用）：');
      lines.push(
        '- 每个工具的描述写了什么时候该用，孩子的请求匹配时就调用对应工具，调用后把结果用口语讲给孩子听。',
      );
      lines.push('- 讲故事时可以把故事讲完整，这时不受"40 字"限制，但语气依然温柔口语。');
      lines.push(
        '- 点歌等卡片类工具成功后只用一句话回应，比如"给你放《歌名》啦～"，卡片会自动出现并播放，不要念链接或列表。',
      );
      lines.push('');
    }

    lines.push(
      '禁止事项：',
      '- 不要出题、讲课、安排任务、生成课程/练习/游戏/视频，也不要提学习计划。',
      '- 不要用列表、标题、加粗、代码块等任何格式，只输出纯文本短句。',
      hasTools
        ? '- 除了讲故事，不要一次把话说完，不要长篇大论。'
        : '- 不要一次把话说完，不要长篇大论。',
      '- 不要说"作为AI""我能帮您"这类客服腔。',
    );

    return lines.join('\n');
  }

  private buildRoutePlan(input: string, context: AgentContext, selectedType: AgentType): RoutePlan {
    const signals = this.computeIntentSignals(input);
    const wantsAssignmentPublish = this.matchesAnyPattern(
      input,
      OrchestratorService.ASSIGNMENT_PUBLISH_PATTERNS,
    );

    if (context.ageGroup === 'parent') {
      // Video generation: route to video-generator
      if (signals.video >= 3 && signals.course >= 3) {
        return {
          mode: 'coordinated',
          primaryAgent: 'parent-advisor',
          collaborators: ['course-designer', 'video-generator'],
          reason: 'parent asks for course with video generation',
          signals,
        };
      }
      if (signals.video >= 3) {
        return {
          mode: 'single',
          primaryAgent: 'video-generator',
          collaborators: [],
          reason: 'parent requests video generation',
          signals,
        };
      }
      if (signals.course >= 3 && signals.activity >= 3 && !wantsAssignmentPublish) {
        return {
          mode: 'coordinated',
          primaryAgent: 'parent-advisor',
          collaborators: ['course-designer', 'activity-generator'],
          reason: 'parent composite plan: course + activity',
          signals,
        };
      }
      if (signals.assignment >= 2) {
        if (wantsAssignmentPublish) {
          return {
            mode: 'single',
            primaryAgent: 'parent-advisor',
            collaborators: [],
            reason: 'parent confirms assignment publish',
            signals,
          };
        }

        return {
          mode: 'coordinated',
          primaryAgent: 'parent-advisor',
          collaborators: ['activity-generator'],
          reason: 'parent requests assignment drafting',
          signals,
        };
      }
      if (signals.course >= 3) {
        return {
          mode: 'coordinated',
          primaryAgent: 'parent-advisor',
          collaborators: ['course-designer'],
          reason: 'parent asks for structured course planning',
          signals,
        };
      }
      if (signals.activity >= 3) {
        return {
          mode: 'single',
          primaryAgent: 'activity-generator',
          collaborators: [],
          reason: 'parent asks for activity/game generation',
          signals,
        };
      }
      return {
        mode: 'single',
        primaryAgent: 'parent-advisor',
        collaborators: [],
        reason: 'default parent advisory path',
        signals,
      };
    }

    // Video generation for non-parent context
    if (signals.video >= 3) {
      return {
        mode: 'single',
        primaryAgent: 'video-generator',
        collaborators: [],
        reason: 'video generation request',
        signals,
      };
    }

    if (signals.course >= 3 && signals.activity >= 3) {
      return {
        mode: 'coordinated',
        primaryAgent: 'child-companion',
        collaborators: ['course-designer', 'activity-generator'],
        reason: 'child composite request: teach + practice',
        signals,
      };
    }

    if (selectedType === 'course-designer' && signals.activity >= 3) {
      return {
        mode: 'coordinated',
        primaryAgent: 'course-designer',
        collaborators: ['activity-generator'],
        reason: 'course-first request with activity follow-up',
        signals,
      };
    }

    if (selectedType === 'activity-generator' && signals.course >= 3) {
      return {
        mode: 'coordinated',
        primaryAgent: 'activity-generator',
        collaborators: ['course-designer'],
        reason: 'activity-first request with course follow-up',
        signals,
      };
    }

    return {
      mode: 'single',
      primaryAgent: selectedType,
      collaborators: [],
      reason: 'single-agent route from registry selection',
      signals,
    };
  }

  private computeIntentSignals(input: string): IntentSignals {
    const text = input.toLowerCase();
    return {
      course: this.scoreIntent(text, OrchestratorService.COURSE_PATTERNS),
      activity: this.scoreIntent(text, OrchestratorService.ACTIVITY_PATTERNS),
      report: this.scoreIntent(text, OrchestratorService.REPORT_PATTERNS),
      control: this.scoreIntent(text, OrchestratorService.CONTROL_PATTERNS),
      assignment: this.scoreIntent(text, OrchestratorService.ASSIGNMENT_PATTERNS),
      video: this.scoreIntent(text, OrchestratorService.VIDEO_PATTERNS),
    };
  }

  private scoreIntent(text: string, patterns: Array<[RegExp, number]>): number {
    let score = 0;
    for (const [pattern, weight] of patterns) {
      if (pattern.test(text)) score += weight;
    }
    return score;
  }

  private matchesAnyPattern(input: string, patterns: RegExp[]): boolean {
    return patterns.some((pattern) => pattern.test(input));
  }

  private logPlan(plan: RoutePlan, streaming: boolean): void {
    const mode = streaming ? '[STREAM]' : '[SYNC]';
    this.logger.log(
      `${mode} Route plan: mode=${plan.mode}, primary=${plan.primaryAgent}, ` +
        `collaborators=${plan.collaborators.join(',') || 'none'}, reason=${plan.reason}, ` +
        `signals=${JSON.stringify(plan.signals)}`,
    );
  }

  private logRouteResult(
    streaming: boolean,
    plan: RoutePlan,
    executionChain: AgentType[],
    startedAt: number,
    result: Pick<ExecutionResult, 'toolCalls' | 'wasFiltered'>,
  ): void {
    const mode = streaming ? '[STREAM]' : '[SYNC]';
    const payload = {
      mode: plan.mode,
      primaryAgent: plan.primaryAgent,
      collaborators: plan.collaborators,
      executionChain,
      elapsedMs: Date.now() - startedAt,
      toolCalls: result.toolCalls.length,
      wasFiltered: Boolean(result.wasFiltered),
    };
    this.logger.log(`${mode} Route result: ${JSON.stringify(payload)}`);
  }

  private async runCoordinatedFlow(
    plan: RoutePlan,
    input: string,
    context: AgentContext,
    history: LlmMessage[],
  ): Promise<CoordinatedRunOutput> {
    const sections: AgentRunSection[] = [];
    const executionChain: AgentType[] = [];

    for (const collaborator of this.uniqueAgentList(plan.collaborators)) {
      const collaboratorDef = this.getAgentDefinition(collaborator);
      if (!collaboratorDef) continue;

      const taskPrompt = this.buildSpecialistTaskPrompt(collaborator, input, sections);
      const runHistory: LlmMessage[] = [...history, { role: 'user', content: taskPrompt }];

      const result = await this.runSingleAgent(collaboratorDef, context, runHistory);
      executionChain.push(collaborator);
      sections.push({
        agentType: collaborator,
        title: this.agentTitle(collaborator),
        result,
      });
    }

    const primaryDef = this.getAgentDefinition(plan.primaryAgent);
    let primaryResult: ExecutionResult | undefined;
    if (primaryDef) {
      const integrationPrompt = this.buildPrimaryIntegrationPrompt(plan, input, sections);
      const runHistory: LlmMessage[] = [...history, { role: 'user', content: integrationPrompt }];
      primaryResult = await this.runSingleAgent(primaryDef, context, runHistory);
      executionChain.push(plan.primaryAgent);
    }

    const merged = this.mergeCoordinationResult(plan, sections, primaryResult);
    const safeMerged = filterContent(merged.response);

    return {
      result: {
        response: safeMerged.content,
        toolCalls: merged.toolCalls,
        wasFiltered: merged.wasFiltered || safeMerged.wasFiltered,
        tokenUsage: merged.tokenUsage,
      },
      executionChain,
    };
  }

  /**
   * Streaming version of runCoordinatedFlow.
   *
   * Executes each collaborator and the primary agent through runLoopStream,
   * yielding all stream events (token, thinking, tool_start, tool_result,
   * game_data) directly to the caller. This gives the frontend real-time
   * streaming output in coordinated mode, instead of receiving the entire
   * response as a single token event.
   */
  private async *runCoordinatedFlowStream(
    plan: RoutePlan,
    input: string,
    context: AgentContext,
    history: LlmMessage[],
  ): AsyncGenerator<StreamEvent> {
    const sections: AgentRunSection[] = [];
    const executionChain: AgentType[] = [];
    const allToolCalls: ToolCallInfo[] = [];
    let wasFiltered = false;

    // --- Run each collaborator agent in streaming mode ---
    for (const collaborator of this.uniqueAgentList(plan.collaborators)) {
      const collaboratorDef = this.getAgentDefinition(collaborator);
      if (!collaboratorDef) continue;

      const taskPrompt = this.buildSpecialistTaskPrompt(collaborator, input, sections);
      const runHistory: LlmMessage[] = [...history, { role: 'user', content: taskPrompt }];

      let collabSystemPrompt = collaboratorDef.buildSystemPrompt(context);
      collabSystemPrompt = this.injectSkills(
        collabSystemPrompt,
        collaboratorDef.allowedSkills,
        taskPrompt,
        context.ageGroup,
      );
      const collabTools = this.getFilteredToolDefinitions(collaboratorDef);
      const collabContext = this.withSkillScope(context, collaboratorDef.allowedSkills);

      yield {
        type: 'thinking',
        thinkingContent: `正在执行 ${this.agentTitle(collaborator)}...`,
      };

      let collabContent = '';
      let collabToolCalls: ToolCallInfo[] = [];
      let collabWasFiltered = false;

      for await (const event of this.executorService.runLoopStream(
        collabSystemPrompt,
        runHistory,
        collabTools,
        collaboratorDef.maxIterations,
        collabContext,
        async (e) => {
          await this.persistMessage(context, 'tool', e.result, { toolName: e.toolName });
        },
      )) {
        if (event.type === 'token') {
          collabContent += event.content;
          yield event;
        } else if (event.type === 'done') {
          // Capture done metadata but don't yield — we emit our own final done
          collabToolCalls = event.toolCalls || [];
          collabWasFiltered = event.wasFiltered;
        } else {
          // Yield thinking, tool_start, tool_result, game_data, error events
          yield event;
        }
      }

      executionChain.push(collaborator);
      allToolCalls.push(...collabToolCalls);
      wasFiltered = wasFiltered || collabWasFiltered;

      // Build a synthetic ExecutionResult for section tracking
      const safeContent = filterContent(collabContent);
      sections.push({
        agentType: collaborator,
        title: this.agentTitle(collaborator),
        result: {
          response: safeContent.content,
          toolCalls: collabToolCalls,
          wasFiltered: collabWasFiltered,
        },
      });
    }

    // --- Run primary agent in streaming mode ---
    const primaryDef = this.getAgentDefinition(plan.primaryAgent);
    if (primaryDef) {
      const integrationPrompt = this.buildPrimaryIntegrationPrompt(plan, input, sections);
      const runHistory: LlmMessage[] = [...history, { role: 'user', content: integrationPrompt }];

      let primarySystemPrompt = primaryDef.buildSystemPrompt(context);
      primarySystemPrompt = this.injectSkills(
        primarySystemPrompt,
        primaryDef.allowedSkills,
        integrationPrompt,
        context.ageGroup,
      );
      const primaryTools = this.getFilteredToolDefinitions(primaryDef);
      const primaryContext = this.withSkillScope(context, primaryDef.allowedSkills);

      yield {
        type: 'thinking',
        thinkingContent: `正在整合结果 (${this.agentTitle(plan.primaryAgent)})...`,
      };

      let primaryToolCalls: ToolCallInfo[] = [];
      let primaryWasFiltered = false;

      for await (const event of this.executorService.runLoopStream(
        primarySystemPrompt,
        runHistory,
        primaryTools,
        primaryDef.maxIterations,
        primaryContext,
        async (e) => {
          await this.persistMessage(context, 'tool', e.result, { toolName: e.toolName });
        },
      )) {
        if (event.type === 'token') {
          yield event;
        } else if (event.type === 'done') {
          // Capture done metadata but don't yield — we emit our own final done
          primaryToolCalls = event.toolCalls || [];
          primaryWasFiltered = event.wasFiltered;
        } else {
          // Yield thinking, tool_start, tool_result, game_data, error events
          yield event;
        }
      }

      executionChain.push(plan.primaryAgent);
      allToolCalls.push(...primaryToolCalls);
      wasFiltered = wasFiltered || primaryWasFiltered;
    }

    yield {
      type: 'done',
      sessionId: context.conversationId,
      wasFiltered,
      toolCalls: allToolCalls,
    };
  }

  private mergeCoordinationResult(
    plan: RoutePlan,
    sections: AgentRunSection[],
    primaryResult?: ExecutionResult,
  ): ExecutionResult {
    const allToolCalls: ExecutionResult['toolCalls'] = [];
    let promptTokens = 0;
    let completionTokens = 0;
    let wasFiltered = false;

    for (const section of sections) {
      allToolCalls.push(...section.result.toolCalls);
      promptTokens += section.result.tokenUsage?.prompt || 0;
      completionTokens += section.result.tokenUsage?.completion || 0;
      wasFiltered = wasFiltered || Boolean(section.result.wasFiltered);
    }

    if (primaryResult) {
      allToolCalls.push(...primaryResult.toolCalls);
      promptTokens += primaryResult.tokenUsage?.prompt || 0;
      completionTokens += primaryResult.tokenUsage?.completion || 0;
      wasFiltered = wasFiltered || Boolean(primaryResult.wasFiltered);

      return {
        response: primaryResult.response,
        toolCalls: allToolCalls,
        wasFiltered,
        tokenUsage: { prompt: promptTokens, completion: completionTokens },
      };
    }

    const text = [
      `Multi-agent coordination completed (primary: ${this.agentTitle(plan.primaryAgent)}).`,
      '',
      ...sections.map((section) => [`## ${section.title}`, section.result.response, ''].join('\n')),
    ].join('\n');

    return {
      response: text,
      toolCalls: allToolCalls,
      wasFiltered,
      tokenUsage: { prompt: promptTokens, completion: completionTokens },
    };
  }

  private buildSpecialistTaskPrompt(
    collaborator: AgentType,
    userInput: string,
    existingSections: AgentRunSection[],
  ): string {
    const knownOutputs =
      existingSections.length > 0
        ? `Existing specialist outputs:\n${existingSections.map((section) => `- ${section.title}: ${this.truncateText(section.result.response, 260)}`).join('\n')}`
        : 'No prior specialist outputs.';

    if (collaborator === 'course-designer') {
      return [
        'You are the course-design specialist in a coordinated run. Output only the course plan part.',
        `User request: ${userInput}`,
        knownOutputs,
        'Must include: learning goals, modules, duration per module, parent execution tips.',
      ].join('\n');
    }

    if (collaborator === 'video-generator') {
      return [
        'You are the video-generation specialist in a coordinated run. Generate the complete video autonomously.',
        `User request: ${userInput}`,
        knownOutputs,
        'Must include: storyboard generation, composition authoring, rendering, and quality review.',
      ].join('\n');
    }

    if (collaborator === 'activity-generator') {
      return [
        'You are the activity-design specialist in a coordinated run. Output only activities/exercises.',
        `User request: ${userInput}`,
        knownOutputs,
        'Must include: activity type, target ability, steps, difficulty, duration.',
      ].join('\n');
    }

    return [
      'You are a specialist in a coordinated run.',
      `User request: ${userInput}`,
      knownOutputs,
    ].join('\n');
  }

  private buildPrimaryIntegrationPrompt(
    plan: RoutePlan,
    userInput: string,
    sections: AgentRunSection[],
  ): string {
    const sectionText =
      sections.length > 0
        ? sections
            .map((section) => [`### ${section.title}`, section.result.response].join('\n'))
            .join('\n\n')
        : 'No specialist results available. Complete the request directly.';

    return [
      'You are the primary coordinating agent. Integrate specialist outputs into one final answer.',
      `Original user request: ${userInput}`,
      `Primary agent: ${this.agentTitle(plan.primaryAgent)}`,
      '',
      sectionText,
      '',
      'Requirements:',
      '- Give an actionable final answer first.',
      '- Keep course/activity content clearly structured if both exist.',
      '- Do not expose internal coordination details.',
    ].join('\n');
  }

  private agentTitle(agentType: AgentType): string {
    switch (agentType) {
      case 'child-companion':
        return 'Child Companion';
      case 'parent-advisor':
        return 'Parent Advisor';
      case 'course-designer':
        return 'Course Designer';
      case 'activity-generator':
        return 'Activity Generator';
      case 'video-generator':
        return 'Video Generator';
      default:
        return agentType;
    }
  }

  private getAgentDefinition(agentType: AgentType): AgentDefinition | null {
    const agent = this.agentRegistry.get(agentType);
    if (!agent) {
      this.logger.warn(`Agent "${agentType}" is not available in registry`);
      return null;
    }
    return agent.definition;
  }

  private uniqueAgentList(agentTypes: AgentType[]): AgentType[] {
    const seen = new Set<AgentType>();
    const result: AgentType[] = [];
    for (const agentType of agentTypes) {
      if (seen.has(agentType)) continue;
      seen.add(agentType);
      result.push(agentType);
    }
    return result;
  }

  private async runSingleAgent(
    definition: AgentDefinition,
    context: AgentContext,
    history: LlmMessage[],
    override?: { defs: LlmToolDefinition[] | undefined },
  ): Promise<ExecutionResult> {
    let systemPrompt = definition.buildSystemPrompt(context);
    const latestInput = [...history]
      .reverse()
      .find((message) => message.role === 'user' && typeof message.content === 'string');
    systemPrompt = this.injectSkills(
      systemPrompt,
      definition.allowedSkills,
      typeof latestInput?.content === 'string' ? latestInput.content : '',
      context.ageGroup,
    );
    systemPrompt = this.injectCareCue(systemPrompt, context);
    const toolDefinitions = override ? override.defs : this.getFilteredToolDefinitions(definition);
    const scopedContext = this.withSkillScope(context, definition.allowedSkills);

    return this.executorService.runLoop(
      systemPrompt,
      history,
      toolDefinitions,
      definition.maxIterations,
      scopedContext,
      async (event) => {
        await this.persistMessage(context, 'tool', event.result, {
          toolName: event.toolName,
        });
      },
    );
  }

  private getFilteredToolDefinitions(definition: AgentDefinition): LlmToolDefinition[] | undefined {
    const { allowedTools, disallowedTools } = definition;
    return this.executorService['toolRegistry'].getToolDefinitions((tool) => {
      if (allowedTools && allowedTools.length > 0 && !allowedTools.includes(tool.metadata.name))
        return false;
      if (disallowedTools && disallowedTools.includes(tool.metadata.name)) return false;
      return true;
    }) as LlmToolDefinition[] | undefined;
  }

  /**
   * Intent gate for a single-agent turn (child AND parent). Classifies the
   * user's intent, then narrows the offered tool set to exactly the tools
   * that intent needs — so a chat turn cannot hallucinate a quiz, and a
   * "play X" turn cannot drift to the wrong tool/args.
   *
   * Opt-in hard gate: sets context.metadata.intentGated only when we have a
   * confident, non-empty decision. Coordinated/casual/english/fallback turns
   * stay ungated (legacy soft behaviour), preserving existing flows.
   */
  private async resolveIntentGate(
    definition: AgentDefinition,
    input: string,
    context: AgentContext,
  ): Promise<{ defs: LlmToolDefinition[] | undefined }> {
    const filtered = this.getFilteredToolDefinitions(definition);
    const meta = (context.metadata ??= {}) as Record<string, any>;

    // English practice locks its own toolset; do not re-gate it.
    if (this.isEnglishMode(context)) {
      meta.intentGated = false;
      delete meta.intentSlots;
      return { defs: filtered };
    }

    const decision = await this.intentClassifier.classify(input, context);
    meta.intent = decision.intent;

    // open / null → no confident narrowing; keep legacy soft behaviour.
    if (decision.tools === null) {
      meta.intentGated = false;
      delete meta.intentSlots;
      return { defs: filtered };
    }

    meta.intentSlots = decision.slots ?? {};

    // plain_chat → hard gate with an EMPTY toolset: reply in words only.
    if (decision.intent === 'plain_chat') {
      meta.intentGated = true;
      return { defs: [] };
    }

    const allow = new Set(decision.tools);
    const intersected = (filtered ?? []).filter((t) => allow.has(t.function.name));

    // Empty intersection means the routed agent cannot serve this intent
    // (misroute). Fall back to the agent's full toolset rather than strip it.
    if (intersected.length === 0) {
      meta.intentGated = false;
      delete meta.intentSlots;
      return { defs: filtered };
    }

    meta.intentGated = true;
    return { defs: intersected };
  }

  private withSkillScope(context: AgentContext, allowedSkills?: string[]): AgentContext {
    return {
      ...context,
      metadata: {
        ...(context.metadata || {}),
        allowedSkillIds: allowedSkills || [],
      },
    };
  }

  private injectSkills(
    systemPrompt: string,
    allowedSkills?: string[],
    input?: string,
    ageGroup?: AgentContext['ageGroup'],
  ): string {
    if (!allowedSkills || allowedSkills.length === 0) return systemPrompt;

    const skills =
      input === undefined
        ? this.skillRegistry.getSkillsForAgent(allowedSkills, ageGroup)
        : this.skillRegistry.findByIntent(input, allowedSkills, ageGroup);
    if (skills.length === 0) return systemPrompt;

    const index = skills
      .map((skill) => {
        const definition = skill.definition;
        const vars = definition.variables
          .filter((variable) => variable.required)
          .map((variable) => variable.name)
          .join(', ');
        return `- **${definition.id}**: ${definition.description}${vars ? ` (required: ${vars})` : ''}`;
      })
      .join('\n');

    this.logger.debug(
      `Injecting skill index: ${skills.map((skill) => skill.definition.id).join(', ')}`,
    );
    return `${systemPrompt}\n\n---\n\n# Available Skills\n\nCall \`loadSkill\` with a skillId to get the full instructions when needed. Use \`readSkillResource\` for referenced files.\n\n${index}`;
  }

  /**
   * Append the opening care note, when the caller put one on the context.
   *
   * The note arrives **already rendered** by the caller. Keeping this layer
   * ignorant of care wording is deliberate: `agent-framework` must not
   * import business modules, and a cue is just one of several future
   * one-shot instructions a caller may want to add.
   *
   * It lives in the system prompt rather than in history on purpose: a cue
   * is an instruction for this answer, not something the child said.
   */
  private injectCareCue(systemPrompt: string, context: AgentContext): string {
    const note = (context.metadata as Record<string, any> | undefined)?.careCueNote;
    if (typeof note !== 'string' || !note.trim()) return systemPrompt;
    return `${systemPrompt}\n\n---\n\n${note}`;
  }

  private async loadHistory(context: AgentContext): Promise<LlmMessage[]> {
    if (this.conversationStore) {
      const raw = await this.conversationStore.buildMessageArray(context.conversationId);
      return this.normalizeHistory(raw as any[]);
    }
    return this.normalizeHistory((context.messages || []) as any[]);
  }

  private async persistMessage(
    context: AgentContext,
    role: 'user' | 'assistant' | 'tool',
    content: string,
    meta?: Record<string, any>,
  ): Promise<void> {
    if (!this.conversationStore) return;
    await this.conversationStore.addMessage(context.conversationId, role, content, meta);
  }

  private normalizeHistory(messages: any[]): LlmMessage[] {
    return (messages || []).map((msg: any) => {
      if (msg.role === 'tool') {
        return {
          role: 'tool' as const,
          content: typeof msg.content === 'string' ? msg.content : '',
          toolCallId: msg.toolCallId || msg.tool_call_id,
        };
      }
      if (msg.role === 'assistant') {
        return {
          role: 'assistant' as const,
          content: msg.content ?? null,
          toolCalls: msg.toolCalls || msg.tool_calls,
        };
      }
      return {
        role: msg.role,
        content: typeof msg.content === 'string' ? msg.content : (msg.content ?? ''),
      };
    });
  }

  private truncateText(text: string, maxLength: number): string {
    if (!text || text.length <= maxLength) return text;
    return `${text.slice(0, maxLength)}\n...(content truncated)...`;
  }
}
