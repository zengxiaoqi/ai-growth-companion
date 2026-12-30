/**
 * AgentExecutorService — the core agent execution loop.
 *
 * Extracted from modules/ai/agent/agent-executor.ts, but made fully generic:
 * - No dependency on ConversationService (caller handles persistence)
 * - No dependency on ContentSafetyService (caller handles safety filtering)
 * - Works with any IAgent definition, ILlmClient, and IToolRegistry
 * - Accepts a plain messages array and returns ExecutionResult / yields StreamEvents
 */

import { Injectable, Logger } from '@nestjs/common';
import type {
  IToolRegistry,
  ILlmClient,
  LlmMessage,
  LlmToolDefinition,
  LlmResponse,
  AgentContext,
  ExecutionResult,
  StreamEvent,
  ToolCallInfo,
} from '../core';
import { stripThinking, extractThinking, filterContent } from '../core';
import { isActivityType, normalizeChatMode, type ActivityType } from '../core';
import { extractJsonObject, contentAgeGroup } from '../core';
import { INTENT_SLOT_BINDINGS } from '../intent/intent-registry';

/** Fallback reply when max iterations are reached */
const MAX_ITERATIONS_FALLBACK = '我思考了很久，暂时想不出好的回答。换个问题试试吧~ 🌟';

/**
 * Matches a user turn that asks for an activity/quiz/exercise. Used to gate the
 * iteration-0 generateActivity nudge so it only fires on real activity requests,
 * never on casual chat (a child sharing their day must not be forced into a quiz).
 */
const ACTIVITY_INTENT_PATTERN =
  /做题|出题|题目|练习|测验|测试|活动|游戏|作业|加减法|口算|算术|数学题|练一练|做一做|考考|闯关|\bactivity\b|\bquiz\b|\bexercise\b|\bgame\b|\bworksheet\b|\bpractice\b|\btest\b/i;

@Injectable()
export class AgentExecutorService {
  private readonly logger = new Logger(AgentExecutorService.name);

  constructor(
    protected readonly toolRegistry: IToolRegistry,
    protected readonly llmClient: ILlmClient,
  ) {}

  /**
   * Run the agent tool-calling loop (non-streaming).
   *
   * @param systemPrompt - The system prompt for this agent
   * @param messages - Existing conversation messages (will be mutated in place)
   * @param toolDefinitions - Filtered tool definitions for this agent
   * @param maxIterations - Maximum tool-call rounds
   * @param context - Agent execution context for tool arg normalization
   * @param onToolCall - Optional callback invoked after each tool call (for persistence)
   * @returns ExecutionResult with final response and tool call log
   */
  /** Model override for casual (碎碎念) / english-practice chats and video authoring, if configured */
  private chatModelOverride(context: AgentContext): string | undefined {
    const metadata = context.metadata as Record<string, any> | undefined;
    if (metadata?.authoring) return this.llmClient.authorModel;
    // A parent-configured override carries its own model; env-level model
    // aliases (casual/english) belong to the system default provider only.
    if (context.llmOverride) return undefined;
    const chatMode = normalizeChatMode(metadata?.chatMode);
    if (chatMode === 'casual') return this.llmClient.casualModel;
    if (chatMode === 'english') return this.llmClient.englishModel;
    return undefined;
  }

  /**
   * Hard tool gate. When the orchestrator marks this turn intent-gated, only the
   * tools actually offered (toolDefinitions) may execute; an out-of-intent or
   * hallucinated call is rejected with an error result so the model can correct
   * itself rather than silently running. Returns null for ungated turns
   * (coordinated / casual / english / fallback), preserving legacy behaviour.
   */
  private offeredToolSet(
    toolDefinitions: LlmToolDefinition[] | undefined,
    context: AgentContext,
  ): Set<string> | null {
    if (!(context.metadata as Record<string, any> | undefined)?.intentGated) return null;
    return new Set((toolDefinitions ?? []).map((t) => t.function.name));
  }

  /**
   * Whether the latest user turn asks for an activity/quiz. The generateActivity
   * nudge is a safety net for activity requests only — gating it on intent keeps
   * casual chat from being hijacked into a forced tool call.
   */
  private latestUserRequestsActivity(messages: LlmMessage[]): boolean {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'user' && typeof m.content === 'string') {
        return ACTIVITY_INTENT_PATTERN.test(m.content);
      }
    }
    return false;
  }

  async runLoop(
    systemPrompt: string,
    messages: LlmMessage[],
    toolDefinitions: LlmToolDefinition[] | undefined,
    maxIterations: number,
    context: AgentContext,
    onToolCall?: (event: {
      toolName: string;
      args: Record<string, any>;
      result: string;
    }) => Promise<void> | void,
    maxTokensOverride?: number,
    beforeModelCall?: (messages: LlmMessage[]) => LlmMessage[] | Promise<LlmMessage[]>,
    toolGuard?: (toolName: string, args: Record<string, any>) => string | null | Promise<string | null>,
  ): Promise<ExecutionResult> {
    const fullMessages: LlmMessage[] = [{ role: 'system', content: systemPrompt }, ...messages];
    const modelOverride = this.chatModelOverride(context);
    const offered = this.offeredToolSet(toolDefinitions, context);

    const toolCallLog: ToolCallInfo[] = [];
    let gameData: unknown = undefined;
    let musicData: unknown = undefined;
    let lastIterationHadToolCall = false;
    let emptyToolTurnRetries = 0;
    let promptTokens = 0;
    let completionTokens = 0;

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      this.logger.log(`Agent iteration ${iteration + 1}/${maxIterations}`);

      // Check for cancellation
      if (context.abortSignal?.aborted) {
        this.logger.warn('Agent execution aborted');
        break;
      }

      const forceToolChoice =
        iteration === 0
          ? false
          : !lastIterationHadToolCall && !!toolDefinitions && toolDefinitions.length > 0;
      // 历史变换钩子：调用方可在每次请求前压缩/注入消息（如创作引擎把磁盘上的
      // 完整文件经 user 消息注入——网关会截断 assistant tool_calls 大参数）。
      const modelMessages = beforeModelCall ? await beforeModelCall(fullMessages) : fullMessages;
      context.abortSignal?.throwIfAborted();
      const modelCallStartedAt = Date.now();
      const response = await this.llmClient.chatCompletion(
        modelMessages,
        toolDefinitions,
        maxTokensOverride,
        forceToolChoice,
        modelOverride,
        {
          signal: context.abortSignal,
          ...(context.llmOverride ? { providerOverride: context.llmOverride } : {}),
        },
      );
      context.abortSignal?.throwIfAborted();
      if (response.usage) {
        promptTokens += response.usage.promptTokens;
        completionTokens += response.usage.completionTokens;
      }
      if ((context.metadata as Record<string, any> | undefined)?.authoring) {
        this.logger.log(JSON.stringify({
          event: 'video_author_model_call',
          conversationId: context.conversationId,
          iteration: iteration + 1,
          model: modelOverride ?? 'provider_default',
          mode: 'non_streaming',
          latencyMs: Date.now() - modelCallStartedAt,
          firstTokenMs: null,
          promptTokens: response.usage?.promptTokens ?? null,
          completionTokens: response.usage?.completionTokens ?? null,
          toolCalls: response.toolCalls?.length ?? 0,
          finishReason: response.finishReason ?? null,
        }));
      }

      // Check for tool calls from LlmResponse
      if (response.toolCalls && response.toolCalls.length > 0) {
        lastIterationHadToolCall = true;
        fullMessages.push({
          role: 'assistant',
          content: response.content || null,
          toolCalls: response.toolCalls,
        });

        for (const toolCall of response.toolCalls) {
          context.abortSignal?.throwIfAborted();
          const toolName = toolCall.function.name;
          let toolArgs: Record<string, any>;
          try {
            toolArgs = JSON.parse(toolCall.function.arguments);
          } catch {
            // LLM returned malformed/truncated function arguments.
            // Try to salvage partial JSON before falling back to empty.
            const rawArgs = toolCall.function.arguments;
            const salvaged = this.trySalvageToolArgs(rawArgs);
            if (salvaged) {
              this.logger.warn(
                `Tool "${toolName}" had malformed JSON arguments (${rawArgs?.length || 0} chars), salvaged partial: ${Object.keys(salvaged).join(',')}`,
              );
              toolArgs = salvaged;
            } else {
              this.logger.warn(
                `Tool "${toolName}" JSON.parse failed (${rawArgs?.length || 0} chars), raw: ${(rawArgs || '').slice(0, 200)}`,
              );
              toolArgs = {};
            }
          }

          // Hard gate: reject any tool not offered this turn (intent gating).
          if (offered && !offered.has(toolName)) {
            this.logger.warn(`Tool "${toolName}" rejected by intent gate (not offered this turn)`);
            const rejection = JSON.stringify({
              error: `工具 ${toolName} 本轮不可用，请只使用本轮提供的工具，或直接用文字回复。`,
            });
            fullMessages.push({ role: 'tool', content: rejection, toolCallId: toolCall.id });
            toolCallLog.push({
              tool: toolName,
              args: toolArgs,
              resultSummary: rejection.slice(0, 100),
            });
            if (onToolCall) {
              await onToolCall({ toolName, args: toolArgs, result: rejection });
            }
            continue;
          }

          // Execute tool
          const toolExecContext = {
            childId: context.childId,
            parentId: context.parentId,
            ageGroup: context.ageGroup,
            conversationId: context.conversationId,
            extra: context.metadata,
            abortSignal: context.abortSignal,
          };
          // Caller-supplied guard: reject a call without executing it (workflow gates).
          if (toolGuard) {
            const guardMessage = await toolGuard(toolName, toolArgs);
            if (guardMessage) {
              this.logger.warn(`Tool "${toolName}" rejected by toolGuard: ${guardMessage.slice(0, 120)}`);
              const rejection = JSON.stringify({ error: guardMessage });
              fullMessages.push({ role: 'tool', content: rejection, toolCallId: toolCall.id });
              toolCallLog.push({
                tool: toolName,
                args: toolArgs,
                resultSummary: rejection.slice(0, 100),
              });
              if (onToolCall) {
                await onToolCall({ toolName, args: toolArgs, result: rejection });
              }
              continue;
            }
          }

          context.abortSignal?.throwIfAborted();
          const normalizedToolArgs = this.normalizeToolArgs(toolName, toolArgs, context);
          const result = await this.toolRegistry.execute(
            toolName,
            normalizedToolArgs,
            toolExecContext,
          );
          const resultString = JSON.stringify(result.data ?? { error: result.error });

          // Add tool result to messages
          fullMessages.push({
            role: 'tool',
            content: resultString,
            toolCallId: toolCall.id,
          });

          toolCallLog.push({
            tool: toolName,
            args: normalizedToolArgs,
            resultSummary: resultString.slice(0, 100),
          });

          // Extract game data from generateActivity / generateQuiz / assignActivity tool calls
          if (
            toolName === 'generateActivity' ||
            toolName === 'generateQuiz' ||
            toolName === 'assignActivity'
          ) {
            const resultPayload = extractJsonObject(resultString);
            const activityType = this.resolveGenerateActivityType(
              normalizedToolArgs,
              resultPayload,
            );
            if (activityType && !this.isToolErrorPayload(resultPayload)) {
              const gameDataPayload = this.extractGameDataPayload(resultPayload, toolName);
              gameData = {
                activityType,
                gameData: JSON.stringify(gameDataPayload),
                domain: normalizedToolArgs.domain || 'language',
              };
            }
          }

          // playMusic keeps capability URLs in the musicData side channel so
          // they never reach the model-facing resultString or history.
          if (toolName === 'playMusic' && result.success && result.musicData) {
            musicData = result.musicData;
          }

          // Notify caller (for conversation persistence, etc.)
          if (onToolCall) {
            await onToolCall({
              toolName,
              args: normalizedToolArgs,
              result: resultString,
            });
          }
        }

        continue; // next iteration
      }

      // No tool calls this iteration

      // If tools are available and this is the first iteration, the LLM may have
      // skipped tool usage. Retry with a stronger prompt nudge — but only for
      // agents that can call generateActivity AND only when the user actually
      // asked for an activity, so casual replies (e.g. parent-advisor small talk
      // or a child chatting) are not hijacked into a tool call.
      if (
        toolDefinitions &&
        toolDefinitions.length > 0 &&
        iteration === 0 &&
        response.content &&
        toolDefinitions.some((t) => t.function.name === 'generateActivity') &&
        this.latestUserRequestsActivity(messages)
      ) {
        this.logger.log('No tool calls on iteration 1, retrying with stronger prompt');
        fullMessages.push({ role: 'assistant', content: response.content });
        fullMessages.push({
          role: 'user',
          content:
            '⚠️ 你刚才的回复没有调用任何工具！请立即调用 generateActivity 工具来生成活动。' +
            '不要只用文字描述，必须调用工具！',
        });
        continue;
      }

      // --- Final answer (no tool calls) ---
      if (!response.content) {
        if (toolDefinitions?.length && lastIterationHadToolCall && emptyToolTurnRetries < 1) {
          emptyToolTurnRetries += 1;
          fullMessages.push({
            role: 'user',
            content: '上一轮没有返回内容或工具调用。请根据已有工具结果继续：需要修正时调用相应工具，已完成时直接给出最终文字。',
          });
          lastIterationHadToolCall = false;
          continue;
        }
        break;
      }
      lastIterationHadToolCall = false;
      let finalReply = stripThinking(response.content);

      // Safety filter
      const safeResult = filterContent(finalReply);
      finalReply = safeResult.content;

      return {
        response: finalReply,
        toolCalls: toolCallLog,
        wasFiltered: safeResult.wasFiltered,
        gameData,
        musicData,
        tokenUsage: promptTokens + completionTokens > 0
          ? { prompt: promptTokens, completion: completionTokens }
          : undefined,
      };
    }

    // Max iterations reached
    return {
      response: MAX_ITERATIONS_FALLBACK,
      toolCalls: toolCallLog,
      tokenUsage: promptTokens + completionTokens > 0
        ? { prompt: promptTokens, completion: completionTokens }
        : undefined,
    };
  }

  /**
   * Run the agent tool-calling loop with streaming.
   *
   * Tool-call rounds use non-streaming calls; the final text response is emitted
   * as a single token event (the LLM returns the full text in the non-streaming call).
   *
   * @param systemPrompt - The system prompt for this agent
   * @param messages - Existing conversation messages (will be mutated in place)
   * @param toolDefinitions - Filtered tool definitions for this agent
   * @param maxIterations - Maximum tool-call rounds
   * @param context - Agent execution context
   * @param onToolCall - Optional callback for persistence
   * @yields StreamEvent
   */
  async *runLoopStream(
    systemPrompt: string,
    messages: LlmMessage[],
    toolDefinitions: LlmToolDefinition[] | undefined,
    maxIterations: number,
    context: AgentContext,
    onToolCall?: (event: {
      toolName: string;
      args: Record<string, any>;
      result: string;
    }) => Promise<void> | void,
  ): AsyncGenerator<StreamEvent> {
    const fullMessages: LlmMessage[] = [{ role: 'system', content: systemPrompt }, ...messages];
    const modelOverride = this.chatModelOverride(context);
    const offered = this.offeredToolSet(toolDefinitions, context);

    const toolCallLog: ToolCallInfo[] = [];
    let lastIterationHadToolCall = false;

    for (let iteration = 0; iteration < maxIterations; iteration++) {
      this.logger.log(`[STREAM] Agent iteration ${iteration + 1}/${maxIterations}`);

      if (context.abortSignal?.aborted) {
        yield { type: 'error', message: 'Agent execution aborted' };
        return;
      }

      // On the first iteration, if tools are available, try with tool_choice='auto'.
      // If the LLM returns no tool calls but tools are available, retry with
      // tool_choice='required' to force a tool call on the next iteration.
      //
      // When NO tools exist (e.g. casual chat), skip the non-streaming probe
      // entirely: it generates a full reply that is then thrown away,
      // doubling the latency of every turn. Fall straight through to the
      // streaming final response.
      const hasTools = !!toolDefinitions && toolDefinitions.length > 0;
      let assistantContent: string | null | undefined = undefined;
      let assistantToolCalls: LlmResponse['toolCalls'] | undefined = undefined;
      if (hasTools) {
        const forceToolChoice = iteration === 0 ? false : !lastIterationHadToolCall;
        const response = await this.llmClient.chatCompletion(
          fullMessages,
          toolDefinitions,
          undefined,
          forceToolChoice,
          modelOverride,
          {
            signal: context.abortSignal,
            ...(context.llmOverride ? { providerOverride: context.llmOverride } : {}),
          },
        );
        context.abortSignal?.throwIfAborted();
        assistantContent = response.content;
        assistantToolCalls = response.toolCalls;
        if (!assistantContent && (!assistantToolCalls || assistantToolCalls.length === 0)) break;

        // Casual / english fast path: when the probe comes back WITHOUT tool
        // calls, its content IS the reply. These turns are short and the voice
        // call only speaks the complete text, so emitting the probe result
        // directly skips a second full request (was doubling every turn's latency).
        const chatMode = normalizeChatMode((context.metadata as Record<string, any> | undefined)?.chatMode);
        const isFastTurn = chatMode === 'casual' || chatMode === 'english';
        if (isFastTurn && (!assistantToolCalls || assistantToolCalls.length === 0)) {
          const probeThinking = extractThinking(assistantContent || '');
          const bodyText = stripThinking(assistantContent || '');
          if (probeThinking) {
            yield { type: 'thinking', thinkingContent: probeThinking };
          }
          const safeResult = filterContent(bodyText);
          if (safeResult.content) {
            yield { type: 'token', content: safeResult.content };
          }
          yield {
            type: 'done',
            sessionId: context.conversationId,
            wasFiltered: safeResult.wasFiltered,
            toolCalls: toolCallLog,
          };
          return;
        }
      }

      lastIterationHadToolCall = false;

      // --- Tool calls ---
      if (assistantToolCalls && assistantToolCalls.length > 0) {
        lastIterationHadToolCall = true;
        // Emit thinking content if present (before tool calls)
        const thinkingContent = extractThinking(assistantContent || '');
        if (thinkingContent) {
          yield { type: 'thinking', thinkingContent };
        }

        fullMessages.push({
          role: 'assistant',
          content: assistantContent || null,
          toolCalls: assistantToolCalls,
        });

        for (const toolCall of assistantToolCalls) {
          context.abortSignal?.throwIfAborted();
          const toolName = toolCall.function.name;
          let toolArgs: Record<string, any>;
          try {
            toolArgs = JSON.parse(toolCall.function.arguments);
          } catch {
            const rawArgs = toolCall.function.arguments;
            const salvaged = this.trySalvageToolArgs(rawArgs);
            if (salvaged) {
              this.logger.warn(
                `Tool "${toolName}" had malformed JSON arguments (${rawArgs?.length || 0} chars), salvaged partial: ${Object.keys(salvaged).join(',')}`,
              );
              toolArgs = salvaged;
            } else {
              this.logger.warn(
                `Tool "${toolName}" JSON.parse failed (${rawArgs?.length || 0} chars), raw: ${(rawArgs || '').slice(0, 200)}`,
              );
              toolArgs = {};
            }
          }

          // Hard gate: reject any tool not offered this turn (intent gating).
          if (offered && !offered.has(toolName)) {
            this.logger.warn(
              `[STREAM] Tool "${toolName}" rejected by intent gate (not offered this turn)`,
            );
            const rejection = JSON.stringify({
              error: `工具 ${toolName} 本轮不可用，请只使用本轮提供的工具，或直接用文字回复。`,
            });
            yield { type: 'tool_result', toolName, toolArgs, toolResult: rejection };
            fullMessages.push({ role: 'tool', content: rejection, toolCallId: toolCall.id });
            toolCallLog.push({
              tool: toolName,
              args: toolArgs,
              resultSummary: rejection.slice(0, 100),
            });
            if (onToolCall) {
              await onToolCall({ toolName, args: toolArgs, result: rejection });
            }
            continue;
          }

          // Execute tool
          const toolExecContext = {
            childId: context.childId,
            parentId: context.parentId,
            ageGroup: context.ageGroup,
            conversationId: context.conversationId,
            extra: context.metadata,
            abortSignal: context.abortSignal,
          };

          context.abortSignal?.throwIfAborted();
          const normalizedToolArgs = this.normalizeToolArgs(toolName, toolArgs, context);
          yield { type: 'tool_start', toolName, toolArgs: normalizedToolArgs };
          const result = await this.toolRegistry.execute(
            toolName,
            normalizedToolArgs,
            toolExecContext,
          );
          const resultString = JSON.stringify(result.data ?? { error: result.error });
          yield {
            type: 'tool_result',
            toolName,
            toolArgs: normalizedToolArgs,
            toolResult: resultString,
          };

          // Emit game_data for generateActivity / generateQuiz / assignActivity tool
          if (
            toolName === 'generateActivity' ||
            toolName === 'generateQuiz' ||
            toolName === 'assignActivity'
          ) {
            const resultPayload = extractJsonObject(resultString);
            const activityType = this.resolveGenerateActivityType(
              normalizedToolArgs,
              resultPayload,
            );
            if (activityType && !this.isToolErrorPayload(resultPayload)) {
              // For assignActivity, the actual game data is nested in draft.activityData
              const gameDataPayload = this.extractGameDataPayload(resultPayload, toolName);
              yield {
                type: 'game_data',
                activityType,
                gameData: JSON.stringify(gameDataPayload),
                domain: normalizedToolArgs.domain || 'language',
              };
            } else {
              this.logger.warn(`[STREAM] Skip invalid game_data payload for ${toolName}`);
            }
          }

          // Emit music_data for playMusic — the player card payload (with
          // capability URLs) bypasses the model-facing resultString.
          if (toolName === 'playMusic' && result.success && result.musicData) {
            yield { type: 'music_data', musicData: JSON.stringify(result.musicData) };
          }

          fullMessages.push({
            role: 'tool',
            content: resultString,
            toolCallId: toolCall.id,
          });

          toolCallLog.push({
            tool: toolName,
            args: normalizedToolArgs,
            resultSummary: resultString.slice(0, 100),
          });

          if (onToolCall) {
            await onToolCall({
              toolName,
              args: normalizedToolArgs,
              result: resultString,
            });
          }
        }

        continue; // next iteration
      }

      // --- No tool calls this iteration ---
      // The activity-generation nudge only applies to agents that can actually
      // call generateActivity AND only when the user asked for an activity.
      // Forcing it on every agent / every turn hijacks casual replies into a
      // tool call (parent-advisor small talk, a child sharing their day), so
      // gate it on tool availability + intent. Otherwise fall through to a
      // normal no-tool final response.
      if (
        toolDefinitions &&
        toolDefinitions.length > 0 &&
        iteration === 0 &&
        assistantContent &&
        toolDefinitions.some((t) => t.function.name === 'generateActivity') &&
        this.latestUserRequestsActivity(messages)
      ) {
        this.logger.log('[STREAM] No tool calls on iteration 1, retrying with stronger prompt');
        fullMessages.push({
          role: 'assistant',
          content: assistantContent,
        });
        fullMessages.push({
          role: 'user',
          content:
            '⚠️ 你刚才的回复没有调用任何工具！请立即调用 generateActivity 工具来生成活动。' +
            '例如，对于"出3道数学小游戏"，你需要调用3次 generateActivity，分别使用不同的type（quiz、true_false、matching）。' +
            '不要只用文字描述，必须调用工具！',
        });
        continue;
      }

      // --- Final response (streaming with thinking-block-aware state machine) ---
      this.logger.log('[STREAM] Starting streaming final response');

      // Accumulate streamed text so we can detect <think> boundaries across chunks.
      // Buffer tracks the portion of the stream not yet classified into events.
      // inThinkBlock: true means the buffer holds content between <think...> and </think>.
      let streamedText = '';
      let buffer = '';
      let inThinkBlock = false;

      for await (const chunk of this.llmClient.chatCompletionStream(
        fullMessages,
        undefined,
        modelOverride,
        undefined,
        undefined,
        {
          signal: context.abortSignal,
          ...(context.llmOverride ? { providerOverride: context.llmOverride } : {}),
        },
      )) {
        context.abortSignal?.throwIfAborted();
        if (!chunk) continue;
        streamedText += chunk;
        buffer += chunk;

        if (!inThinkBlock) {
          // Not in a thinking block — look for <think... opening tag
          if (/<think\b/.test(buffer)) {
            // Emit any preceding text as a token event
            const splitIdx = buffer.indexOf('<think');
            if (splitIdx > 0) {
              yield { type: 'token', content: buffer.slice(0, splitIdx) };
            }
            // Everything from '<think' onward is thinking content
            inThinkBlock = true;
            // Do NOT clear buffer — extractThinking below will grab it
          } else if (this.hasPartialThinkPrefix(buffer)) {
            // Buffer might end with a partial '<think' prefix — hold it back
            const safeEnd = buffer.length - this.partialThinkPrefixLength(buffer);
            if (safeEnd > 0) {
              yield { type: 'token', content: buffer.slice(0, safeEnd) };
              buffer = buffer.slice(safeEnd);
            }
          } else {
            // No thinking tag detected — emit buffer as token and clear
            yield { type: 'token', content: buffer };
            buffer = '';
          }
        } else {
          // Inside a thinking block — look for </think... closing tag
          if (/<\/think/i.test(buffer)) {
            // Flush thinking content as a thinking event
            const thinkingContent = extractThinking(buffer);
            if (thinkingContent) {
              yield { type: 'thinking', thinkingContent };
            }
            // Exit thinking mode; remaining text after closing tag becomes new token
            const closeMatch = buffer.match(/<\/think[^>]*>/i);
            if (closeMatch) {
              const closeEnd = buffer.indexOf(closeMatch[0]) + closeMatch[0].length;
              buffer = buffer.slice(closeEnd);
            } else {
              buffer = '';
            }
            inThinkBlock = false;
            // Emit any text that came after the closing tag
            if (buffer) {
              // Check if buffer starts a new think block
              if (/<think\b/.test(buffer)) {
                // leave inThinkBlock = false, let next iteration handle it
              } else {
                yield { type: 'token', content: buffer };
                buffer = '';
              }
            }
          }
          // else: no closing tag yet — continue accumulating
        }
      }

      // Flush any remaining buffered content after stream ends
      if (buffer) {
        if (inThinkBlock) {
          // Unclosed think block — treat remaining buffer as regular text
          const residual = stripThinking(buffer);
          if (residual) {
            yield { type: 'token', content: residual };
          }
        } else {
          yield { type: 'token', content: buffer };
        }
      }

      // Safety filter
      this.logger.log(`[STREAM] Streaming complete, streamedText length=${streamedText.length}`);
      const safeResult = filterContent(streamedText);

      yield {
        type: 'done',
        sessionId: context.conversationId,
        wasFiltered: safeResult.wasFiltered,
        toolCalls: toolCallLog,
      };
      return;
    }

    // Max iterations reached — fallback
    yield { type: 'token', content: MAX_ITERATIONS_FALLBACK };
    yield {
      type: 'done',
      sessionId: context.conversationId,
      wasFiltered: false,
      toolCalls: toolCallLog,
    };
  }

  // --- Private helpers ---

  /** Check if buffer ends with a partial `<think` prefix (e.g. `<`, `<t`, `<thi`) */
  private hasPartialThinkPrefix(buffer: string): boolean {
    return this.partialThinkPrefixLength(buffer) > 0;
  }

  /** Returns the length of a partial `<think` prefix at the end of buffer, or 0 */
  private partialThinkPrefixLength(buffer: string): number {
    const tag = '<think';
    for (let i = Math.min(buffer.length, tag.length); i >= 1; i--) {
      if (buffer.endsWith(tag.slice(0, i))) {
        return i;
      }
    }
    return 0;
  }

  private resolveGenerateActivityType(
    toolArgs: Record<string, any>,
    resultPayload: Record<string, any> | null,
  ): ActivityType | undefined {
    if (this.isToolErrorPayload(resultPayload)) return undefined;

    // For assignActivity, the activity type comes from toolArgs.activityType
    const fromArgs = this.inferActivityType({ type: toolArgs.activityType || toolArgs.type });
    if (fromArgs) return fromArgs;

    const fromResult = this.inferActivityType(resultPayload);
    if (fromResult) return fromResult;

    const fromArgsInferred = this.inferActivityType(toolArgs);
    if (fromArgsInferred) return fromArgsInferred;

    return undefined;
  }

  /**
   * Extract the actual game data payload from a tool result.
   * For generateActivity/generateQuiz, the result itself is the game data.
   * For assignActivity, the game data is nested in draft.activityData.
   */
  private extractGameDataPayload(
    resultPayload: Record<string, any> | null,
    toolName: string,
  ): Record<string, any> | null {
    if (!resultPayload) return null;

    if (toolName === 'assignActivity') {
      // assignActivity returns { status: 'draft_ready', draft: { activityData: {...} } }
      const draft = resultPayload.draft;
      if (draft && draft.activityData) {
        return draft.activityData as Record<string, any>;
      }
      // Fallback: check if activityData is at top level
      if (resultPayload.activityData) {
        return resultPayload.activityData as Record<string, any>;
      }
    }

    // For generateActivity/generateQuiz, the result payload IS the game data
    return resultPayload;
  }

  private isToolErrorPayload(payload: Record<string, any> | null): boolean {
    return Boolean(payload && typeof payload.error === 'string' && payload.error.trim());
  }

  private inferActivityType(payload: unknown): ActivityType | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    const value = payload as Record<string, any>;

    if (isActivityType(value.type)) return value.type;
    if (isActivityType(value.activityType)) return value.activityType;

    // drag_sort also carries `items`; check it before the generic
    // items -> sequencing fallback or the payload is silently mis-typed.
    if (Array.isArray(value.buckets) && Array.isArray(value.items)) {
      return 'drag_sort';
    }

    // memory_flip also carries `pairs`; check it before the generic
    // pairs -> matching fallback or the payload is silently mis-typed.
    if (Array.isArray(value.pairs) && value.gridSize) {
      return 'memory_flip';
    }

    // pattern_next uses `sequence` + `options`; no legacy type uses
    // `sequence`, but check it before the generic fallbacks for safety.
    if (Array.isArray(value.sequence) && Array.isArray(value.options)) {
      return 'pattern_next';
    }

    // trace_path uses `targets`; verified that no legacy activity type or
    // structural key map uses a bare `targets` array (Appendix H.4).
    if (Array.isArray(value.targets)) {
      return 'trace_path';
    }

    // color_fill uses `regions`; grep-verified unique across the repo.
    if (Array.isArray(value.regions)) {
      return 'color_fill';
    }

    // tap_target uses `rounds`; grep-verified unique across the repo.
    if (Array.isArray(value.rounds)) {
      return 'tap_target';
    }

    // Infer from known structural keys
    const ACTIVITY_STRUCTURAL_KEYS: Record<string, string[]> = {
      quiz: ['questions'],
      true_false: ['statements'],
      fill_blank: ['sentences'],
      matching: ['pairs'],
      connection: ['connections', 'leftItems'],
      sequencing: ['items'],
      puzzle: ['pieces'],
    };

    for (const [type, keys] of Object.entries(ACTIVITY_STRUCTURAL_KEYS)) {
      if (keys.some((key) => Array.isArray(value[key]))) {
        if (isActivityType(type)) return type;
      }
    }

    return undefined;
  }

  private normalizeToolArgs(
    toolName: string,
    args: Record<string, any>,
    context: AgentContext,
  ): Record<string, any> {
    const tool = this.toolRegistry.get(toolName);
    if (!tool) return { ...args };

    const normalized = { ...args };
    const meta = tool.metadata;

    // Enforce runtime identity context to reduce wrong-id tool calls from model output.
    if (meta.requiresChildId && context.childId != null) {
      normalized.childId = context.childId;
    }
    if (meta.requiresParentId && context.parentId != null) {
      normalized.parentId = context.parentId;
    }
    if (meta.requiresAgeGroup && context.ageGroup !== 'parent') {
      // Tools key their content on the two legacy buckets. The prompt can
      // use a school-age style, but the tool argument must not carry a
      // bucket name the content library has never heard of.
      normalized.ageGroup = contentAgeGroup(context.ageGroup);
    }

    // Verbatim slot binding: fill a card tool's text argument from the user's
    // own words (captured by the intent classifier) so the generation model
    // cannot substitute an example song/topic. Only overrides when present.
    const slots = (context.metadata as Record<string, any> | undefined)?.intentSlots as
      | Record<string, string>
      | undefined;
    const binding = INTENT_SLOT_BINDINGS[toolName];
    if (slots && binding) {
      const value = slots[binding.slot];
      if (typeof value === 'string' && value.trim()) {
        normalized[binding.arg] = value.trim();
      }
    }

    return normalized;
  }

  /**
   * Attempt to salvage a partial JSON object from truncated/malformed LLM
   * function-call arguments. DeepSeek and similar models sometimes truncate
   * large arguments (e.g. writeFile with a full TSX component) at max_tokens,
   * producing invalid JSON like {"path":"GeneratedLesson.tsx","content":"import R
   *
   * Strategy: find the first '{', then try progressive brace-matching to
   * recover whatever key-value pairs are complete.
   */
  private trySalvageToolArgs(raw: unknown): Record<string, any> | null {
    if (!raw || typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text) return null;

    // Try parsing as-is first (maybe just had whitespace issues)
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* continue */
    }

    const firstBrace = text.indexOf('{');
    if (firstBrace === -1) return null;
    const sliced = text.slice(firstBrace);

    // Progressive salvage attempts — close open structures and try parsing
    const attempts = [
      () => sliced + '}',
      () => sliced.replace(/,\s*$/, '') + '}',
      () => sliced.replace(/"[^"]*$/, '"') + '}',
      () => sliced.replace(/,\s*"[^"]*$/, '') + '}',
      () => sliced.replace(/,\s*"[^"]*":\s*"[^"]*$/, '') + '}',
      () => sliced.replace(/,\s*\{[^}]*$/, '') + '}',
      () => sliced.replace(/,\s*\[[^\]]*$/, '') + '}',
    ];

    for (const attempt of attempts) {
      try {
        const candidate = attempt();
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          return parsed;
        }
      } catch {
        /* continue */
      }
    }

    return null;
  }
}
