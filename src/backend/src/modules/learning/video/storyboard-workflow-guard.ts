/**
 * 分镜代理的流程关卡：把"审查通过就不再重做"从提示词约束变成代码约束。
 *
 * 为什么不能只靠提示词：代理定义写着"质量分低于 70 时才重做"，但实测（任务 912）
 * 审查 83 分、passed=true，模型照着审查器的 suggestions 又把整份分镜重做了一遍，
 * 分镜阶段从 14 分钟变成 28 分钟，30 分钟的任务预算只剩 115 秒，渲染直接被拒。
 *
 * 规则：
 *  1. 第一次生成总是放行；
 *  2. 已生成过、但还没审查：拒绝，先审查；
 *  3. 最近一次审查通过：拒绝；
 *  4. 已用完重做次数：拒绝；
 *  5. 剩余时间不够再生成一次（按上一次生成的实际耗时估）：拒绝。
 * 被拒的调用不执行工具，代理收到一条说明，最终分镜取最后一次成功生成的那份。
 */

export const STORYBOARD_TOOL = 'generateVideoContent';
export const REVIEW_TOOL = 'reviewVideoQuality';
/** 首次生成 + 审查不通过时的一次重做 */
export const MAX_STORYBOARD_GENERATIONS = 2;

export type StoryboardWorkflowGuard = {
  /** 传给 runLoop 的 toolGuard：返回字符串 = 拒绝原因 */
  guard: (toolName: string) => string | null;
  /** 在 runLoop 的 onToolCall 里调用，记录生成与审查结果 */
  record: (toolName: string, result: string) => void;
};

export function createStoryboardWorkflowGuard(
  options: { deadlineAt?: number; now?: () => number } = {},
): StoryboardWorkflowGuard {
  const now = options.now ?? (() => Date.now());
  let generations = 0;
  let pendingStartedAt: number | null = null;
  let lastGenerationMs = 0;
  let lastReview: { passed: boolean; score: number } | null = null;
  let reviewedSinceLastGeneration = false;

  return {
    guard(toolName) {
      if (toolName !== STORYBOARD_TOOL) return null;
      if (generations > 0) {
        if (!reviewedSinceLastGeneration) {
          return `分镜已经生成，请先调用 ${REVIEW_TOOL} 审查，不要直接重新生成。`;
        }
        if (lastReview?.passed) {
          return `分镜已通过质量审查（${lastReview.score} 分），不需要重新生成，请直接结束。`;
        }
        if (generations >= MAX_STORYBOARD_GENERATIONS) {
          return `分镜已重新生成过 ${generations - 1} 次，不再重新生成，请直接结束。`;
        }
        if (options.deadlineAt && lastGenerationMs > 0 && now() + lastGenerationMs > options.deadlineAt) {
          return '剩余时间不够再生成一次分镜（渲染需要预留时间），请直接结束，使用已有分镜。';
        }
      }
      generations += 1;
      pendingStartedAt = now();
      return null;
    },
    record(toolName, result) {
      if (toolName === STORYBOARD_TOOL && pendingStartedAt !== null) {
        lastGenerationMs = now() - pendingStartedAt;
        pendingStartedAt = null;
        reviewedSinceLastGeneration = false;
        return;
      }
      if (toolName !== REVIEW_TOOL) return;
      try {
        const parsed = JSON.parse(result);
        if (parsed && typeof parsed === 'object' && typeof parsed.score === 'number') {
          lastReview = { passed: Boolean(parsed.passed), score: parsed.score };
          reviewedSinceLastGeneration = true;
        }
      } catch {
        // 审查结果不可解析：视为没审查过，下一次生成仍会被要求先审查
      }
    },
  };
}
