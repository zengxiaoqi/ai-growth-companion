/**
 * 出片任务监控指标。
 *
 * 只做纯计算：调用方负责取数。这样 p50/p75/p95、失败率和降级率可以在
 * 单测里用固定样本核对，不依赖数据库或时间。
 */

export interface RenderMetricsTask {
  id: number;
  status: string;
  stage?: string | null;
  renderEngine?: string | null;
  actualEngine?: string | null;
  startedAt?: Date | string | null;
  completedAt?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  attemptCount?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  qaPassed?: boolean | null;
  qaEvidence?: Record<string, any> | null;
}

export interface DurationSummary {
  count: number;
  p50Ms: number | null;
  p75Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface RenderMetrics {
  windowDays: number;
  since: string;
  totals: {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  };
  rates: {
    successRate: number;
    failureRate: number;
    degradationRate: number;
    qaPassRate: number | null;
  };
  durationMs: DurationSummary;
  durationByEngine: Record<string, DurationSummary>;
  blender: {
    tasks: number;
    completed: number;
    failed: number;
    degraded: number;
    frames: number;
    artifactBytes: number;
    estimatedCostUsd: number;
    tasksWithCostEstimate: number;
    averageSceneRenderSec: number | null;
    failureCodes: Record<string, number>;
  };
  recentFailures: Array<{
    id: number;
    stage: string | null;
    renderEngine: string | null;
    actualEngine: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    attemptCount: number;
    updatedAt: string | null;
    hasEvidence: boolean;
  }>;
}

function toMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/** nearest-rank 百分位：样本小的时候比插值更稳定，也更容易解释。 */
export function percentileMs(values: number[], percentile: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((clampInt(percentile, 1, 100, 50) / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

export function summarizeDurations(values: number[]): DurationSummary {
  return {
    count: values.length,
    p50Ms: percentileMs(values, 50),
    p75Ms: percentileMs(values, 75),
    p95Ms: percentileMs(values, 95),
    maxMs: values.length ? Math.max(...values) : null,
  };
}

function isDegraded(task: RenderMetricsTask): boolean {
  const blender = task.qaEvidence?.blender;
  if (blender?.degradedTo) return true;
  if (!task.actualEngine || !task.renderEngine || task.renderEngine === 'auto') return false;
  // 只有显式点名 blender-3d 却落到别的引擎才算降级；
  // remotion / dynamic-remotion 是正常选路，不是降级。
  return task.renderEngine === 'blender-3d' && task.actualEngine !== 'blender-3d';
}

function sceneRenderSec(task: RenderMetricsTask): number {
  const scenes = Array.isArray(task.qaEvidence?.blender?.scenes)
    ? task.qaEvidence!.blender.scenes
    : [];
  return scenes.reduce((sum: number, scene: any) => {
    const seconds = Number(scene?.elapsedSec);
    return sum + (Number.isFinite(seconds) && seconds > 0 ? seconds : 0);
  }, 0);
}

function artifactBytes(task: RenderMetricsTask): number {
  const scenes = Array.isArray(task.qaEvidence?.blender?.scenes)
    ? task.qaEvidence!.blender.scenes
    : [];
  return scenes.reduce((sum: number, scene: any) => {
    const bytes = Number(scene?.totalBytes);
    return sum + (Number.isFinite(bytes) && bytes > 0 ? bytes : 0);
  }, 0);
}

function estimatedTaskCostUsd(task: RenderMetricsTask): number {
  const cost = Number(task.qaEvidence?.blender?.costEstimate?.estimatedCostUsd);
  return Number.isFinite(cost) && cost > 0 ? cost : 0;
}

export function computeRenderMetrics(
  tasks: RenderMetricsTask[],
  options: { windowDays?: number; recentFailureLimit?: number; now?: Date } = {},
): RenderMetrics {
  const windowDays = clampInt(options.windowDays, 1, 90, 7);
  const now = options.now || new Date();
  const sinceMs = now.getTime() - windowDays * 24 * 60 * 60 * 1000;
  const recentFailureLimit = clampInt(options.recentFailureLimit, 1, 50, 10);
  const inWindow = tasks.filter((task) => {
    const created = toMs(task.createdAt) ?? toMs(task.updatedAt);
    return created === null || created >= sinceMs;
  });

  const totals = {
    total: inWindow.length,
    pending: 0,
    processing: 0,
    completed: 0,
    failed: 0,
  };
  for (const task of inWindow) {
    if (task.status === 'pending') totals.pending += 1;
    else if (task.status === 'processing') totals.processing += 1;
    else if (task.status === 'completed') totals.completed += 1;
    else if (task.status === 'failed') totals.failed += 1;
  }

  const finished = totals.completed + totals.failed;
  const durations: number[] = [];
  const durationByEngineValues = new Map<string, number[]>();
  let qaEvaluated = 0;
  let qaPassed = 0;
  for (const task of inWindow) {
    const started = toMs(task.startedAt);
    const completed = toMs(task.completedAt);
    if (task.status === 'completed' && started !== null && completed !== null && completed >= started) {
      const duration = completed - started;
      durations.push(duration);
      const engine = task.actualEngine || task.renderEngine || 'unknown';
      const bucket = durationByEngineValues.get(engine) || [];
      bucket.push(duration);
      durationByEngineValues.set(engine, bucket);
    }
    if (task.qaPassed !== null && task.qaPassed !== undefined) {
      qaEvaluated += 1;
      if (task.qaPassed) qaPassed += 1;
    }
  }
  const durationByEngine: Record<string, DurationSummary> = {};
  for (const [engine, values] of [...durationByEngineValues.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    durationByEngine[engine] = summarizeDurations(values);
  }

  const blenderTasks = inWindow.filter(
    (task) => task.renderEngine === 'blender-3d' || task.actualEngine === 'blender-3d',
  );
  const blenderCompleted = blenderTasks.filter((task) => task.status === 'completed');
  const blenderFailed = blenderTasks.filter((task) => task.status === 'failed');
  const failureCodes: Record<string, number> = {};
  for (const task of blenderFailed) {
    const code = String(task.errorCode || 'unknown');
    failureCodes[code] = (failureCodes[code] || 0) + 1;
  }
  const blenderRenderSec = blenderCompleted.reduce((sum, task) => sum + sceneRenderSec(task), 0);
  const blenderFrames = blenderCompleted.reduce(
    (sum, task) =>
      sum +
      (Array.isArray(task.qaEvidence?.blender?.scenes) ? task.qaEvidence!.blender.scenes : []).reduce(
        (sceneSum: number, scene: any) =>
          sceneSum + Math.max(0, Number(scene?.frameCount) || 0),
        0,
      ),
    0,
  );

  const recentFailures = inWindow
    .filter((task) => task.status === 'failed')
    .sort((a, b) => (toMs(b.updatedAt) ?? 0) - (toMs(a.updatedAt) ?? 0))
    .slice(0, recentFailureLimit)
    .map((task) => ({
      id: task.id,
      stage: task.stage || null,
      renderEngine: task.renderEngine || null,
      actualEngine: task.actualEngine || null,
      errorCode: task.errorCode || null,
      errorMessage: task.errorMessage ? task.errorMessage.slice(0, 300) : null,
      attemptCount: Math.max(0, Number(task.attemptCount) || 0),
      updatedAt: task.updatedAt ? new Date(task.updatedAt).toISOString() : null,
      hasEvidence: Boolean(
        task.qaEvidence?.blender?.failure ||
          task.qaEvidence?.blender?.scenes?.length ||
          task.qaEvidence?.blender?.decisions?.length,
      ),
    }));

  return {
    windowDays,
    since: new Date(sinceMs).toISOString(),
    totals,
    rates: {
      successRate: finished ? totals.completed / finished : 0,
      failureRate: finished ? totals.failed / finished : 0,
      degradationRate: finished
        ? inWindow.filter((task) => task.status === 'completed' && isDegraded(task)).length / finished
        : 0,
      qaPassRate: qaEvaluated ? qaPassed / qaEvaluated : null,
    },
    durationMs: summarizeDurations(durations),
    durationByEngine,
    blender: {
      tasks: blenderTasks.length,
      completed: blenderCompleted.length,
      failed: blenderFailed.length,
      degraded: blenderTasks.filter((task) => isDegraded(task)).length,
      frames: blenderFrames,
      artifactBytes: blenderCompleted.reduce((sum, task) => sum + artifactBytes(task), 0),
      estimatedCostUsd:
        Math.round(blenderCompleted.reduce((sum, task) => sum + estimatedTaskCostUsd(task), 0) * 10000) /
        10000,
      tasksWithCostEstimate: blenderCompleted.filter((task) => estimatedTaskCostUsd(task) > 0).length,
      averageSceneRenderSec: blenderCompleted.length
        ? Math.round((blenderRenderSec / blenderCompleted.length) * 10) / 10
        : null,
      failureCodes,
    },
    recentFailures,
  };
}
