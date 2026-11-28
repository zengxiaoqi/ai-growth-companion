export type VideoFailureCode =
  | 'deadline_exceeded'
  | 'authoring_no_valid_candidate'
  | 'authoring_timeout_with_candidate'
  | 'authoring_failed'
  | 'preflight_failed'
  | 'qa_failed'
  | 'render_failed'
  | 'budget_exhausted';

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
  };
  return estimates[engine] ?? 5 * 60 * 1000;
}
