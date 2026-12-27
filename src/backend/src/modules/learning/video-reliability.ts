export type VideoFailureCode =
  | 'deadline_exceeded'
  | 'authoring_no_valid_candidate'
  | 'authoring_timeout_with_candidate'
  | 'authoring_failed'
  | 'preflight_failed'
  | 'qa_failed'
  | 'render_failed'
  | 'budget_exhausted'
  | 'blender_unavailable'
  | 'blender_render_failed'
  | 'blender_budget_exhausted';

export class VideoStageError extends Error {
  constructor(
    readonly code: Exclude<VideoFailureCode, 'deadline_exceeded'>,
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'VideoStageError';
  }
}

export class VideoDeadlineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VideoTaskDeadlineError';
  }
}

export const FINAL_OUTPUT_RESERVE_MS = 9 * 60 * 1000;
export const AGENT_MIN_BUDGET_MS = 3 * 60 * 1000;

export class VideoBudget {
  readonly startedAt: number;
  readonly deadlineAt: number;

  constructor(
    readonly totalMs: number,
    startedAt = Date.now(),
  ) {
    this.startedAt = startedAt;
    this.deadlineAt = startedAt + totalMs;
  }

  static fromTask(
    task: { startedAt?: Date | string | null },
    totalMs: number,
    now = Date.now(),
  ): VideoBudget {
    const parsed = task.startedAt ? new Date(task.startedAt).getTime() : now;
    return new VideoBudget(totalMs, Number.isFinite(parsed) ? parsed : now);
  }

  remainingMs(now = Date.now()): number {
    return Math.max(0, this.deadlineAt - now);
  }

  elapsedMs(now = Date.now()): number {
    return Math.max(0, now - this.startedAt);
  }

  authorBudgetMs(configuredMs: number, now = Date.now()): number {
    return Math.max(0, Math.min(configuredMs, this.remainingMs(now) - FINAL_OUTPUT_RESERVE_MS));
  }

  assertRemaining(requiredMs: number, label: string, now = Date.now()): void {
    if (this.remainingMs(now) < requiredMs) {
      throw new VideoStageError(
        'budget_exhausted',
        `${label} requires ${Math.ceil(requiredMs / 1000)}s, only ${Math.ceil(this.remainingMs(now) / 1000)}s remains`,
      );
    }
  }

  assertActive(now = Date.now()): void {
    if (this.remainingMs(now) <= 0) {
      throw new VideoDeadlineError(`video task exceeded ${Math.round(this.totalMs / 60000)}min deadline`);
    }
  }
}

export function throwIfVideoAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof VideoStageError || (reason instanceof Error && reason.name === 'VideoTaskDeadlineError')) throw reason;
    throw new VideoDeadlineError('video task cancelled after deadline');
  }
}

export function isDeadlineError(error: unknown): boolean {
  return error instanceof VideoDeadlineError || (error as any)?.name === 'VideoTaskDeadlineError';
}

export function engineBudgetEstimate(engine: string): number {
  const estimates: Record<string, number> = {
    'agent-remotion': 15 * 60 * 1000,
    'dynamic-remotion': 8 * 60 * 1000,
    remotion: 7 * 60 * 1000,
    hyperframes: 8 * 60 * 1000,
    dsh: 12 * 60 * 1000,
    'third-party': 5 * 60 * 1000,
    // P1 的保守起点：1080p/16 采样约 43 分钟/90 帧，720p 约 19 分钟（Blender 5.3.0
    // 复测 720p/16 采样 10.3–12.7s/帧、1080p/16 采样 ≈ 26.7s/帧）。
    // 默认 30 分钟总预算下只够 draft 短样片；正式 standard/hero 必须显式提高
    // VIDEO_TASK_DEADLINE_MS，不能靠这里给一个乐观数字把任务放进必败区。
    'blender-3d': 15 * 60 * 1000,
  };
  return estimates[engine] ?? 5 * 60 * 1000;
}

/**
 * Blender 单 Job 的预算估算。以 1280×720 为基准做像素面积缩放；仅用于启动前拒绝
 * 明显超预算的任务，不作为性能承诺。环境有 GPU 后应用实测值替换。
 *
 * 系数 0.8 的依据（CPU Cycles）：Blender 4.2 的 1080p/16 采样 ≈ 28.5s/帧；
 * Blender 5.3.0 复测（2026-12-10）720p/16 采样 10.3–12.7s/帧、1080p/16 采样
 * ≈ 26.7s/帧，均落在估算值（12.8 / 28.8）以内，所以系数保持不变、偏保守。
 */
export function blenderJobEstimateMs(
  durationFrames: number,
  samples: number,
  width = 1280,
): number {
  const frames = Math.max(24, Math.round(durationFrames));
  const sampleCount = Math.max(1, Math.round(samples));
  const pixelScale = Math.max(0.05, (width / 1280) ** 2);
  return Math.ceil(frames * sampleCount * 0.8 * pixelScale * 1000);
}
