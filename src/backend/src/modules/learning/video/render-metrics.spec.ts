import { computeRenderMetrics, percentileMs, summarizeDurations } from './render-metrics';

describe('render metrics', () => {
  it('computes nearest-rank percentiles', () => {
    expect(percentileMs([], 50)).toBeNull();
    expect(percentileMs([100, 200, 300, 400], 50)).toBe(200);
    expect(percentileMs([100, 200, 300, 400], 75)).toBe(300);
    expect(percentileMs([100, 200, 300, 400], 95)).toBe(400);
    expect(summarizeDurations([100, 200, 300])).toMatchObject({
      count: 3,
      p50Ms: 200,
      p75Ms: 300,
      p95Ms: 300,
      maxMs: 300,
    });
  });

  it('aggregates durations, rates, blender volume and failure evidence', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const metrics = computeRenderMetrics(
      [
        {
          id: 1,
          status: 'completed',
          renderEngine: 'blender-3d',
          actualEngine: 'blender-3d',
          startedAt: '2026-12-06T10:00:00.000Z',
          completedAt: '2026-12-06T10:10:00.000Z',
          createdAt: '2026-12-06T09:59:00.000Z',
          qaPassed: true,
          qaEvidence: {
            blender: {
              costEstimate: { estimatedCostUsd: 0.52 },
              scenes: [
                { frameCount: 24, elapsedSec: 100, totalBytes: 1000 },
                { frameCount: 48, elapsedSec: 200, totalBytes: 2000 },
              ],
            },
          },
        },
        {
          id: 2,
          status: 'completed',
          renderEngine: 'remotion',
          actualEngine: 'remotion',
          startedAt: '2026-12-06T10:00:00.000Z',
          completedAt: '2026-12-06T10:05:00.000Z',
          createdAt: '2026-12-06T09:58:00.000Z',
          qaPassed: false,
        },
        {
          id: 3,
          status: 'failed',
          stage: 'rendering',
          renderEngine: 'blender-3d',
          actualEngine: null,
          errorCode: 'blender_render_failed',
          errorMessage: 'worker crashed',
          attemptCount: 2,
          createdAt: '2026-12-06T11:00:00.000Z',
          updatedAt: '2026-12-06T11:05:00.000Z',
          qaEvidence: {
            blender: {
              failure: { code: 'blender_render_failed', message: 'worker crashed' },
              decisions: [{ sceneId: 'scene-1', source: 'blender' }],
            },
          },
        },
        {
          id: 4,
          status: 'processing',
          renderEngine: 'remotion',
          createdAt: '2026-12-06T11:30:00.000Z',
        },
        {
          id: 5,
          status: 'pending',
          renderEngine: 'auto',
          createdAt: '2026-12-06T11:50:00.000Z',
        },
        {
          id: 6,
          status: 'completed',
          renderEngine: 'remotion',
          actualEngine: 'remotion',
          startedAt: '2026-11-01T10:00:00.000Z',
          completedAt: '2026-11-01T10:05:00.000Z',
          createdAt: '2026-11-01T09:59:00.000Z',
        },
      ],
      { windowDays: 7, now },
    );

    expect(metrics.totals).toEqual({
      total: 5,
      pending: 1,
      processing: 1,
      completed: 2,
      failed: 1,
    });
    expect(metrics.rates.successRate).toBeCloseTo(2 / 3);
    expect(metrics.rates.failureRate).toBeCloseTo(1 / 3);
    expect(metrics.rates.degradationRate).toBe(0);
    expect(metrics.rates.qaPassRate).toBe(0.5);
    expect(metrics.durationMs).toMatchObject({
      count: 2,
      p50Ms: 300_000,
      p75Ms: 600_000,
    });
    expect(metrics.durationByEngine['blender-3d']).toMatchObject({
      count: 1,
      p50Ms: 600_000,
    });
    expect(metrics.durationByEngine.remotion).toMatchObject({
      count: 1,
      p50Ms: 300_000,
    });
    expect(metrics.blender).toMatchObject({
      tasks: 2,
      completed: 1,
      failed: 1,
      frames: 72,
      artifactBytes: 3000,
      estimatedCostUsd: 0.52,
      tasksWithCostEstimate: 1,
      averageSceneRenderSec: 300,
      failureCodes: { blender_render_failed: 1 },
    });
    expect(metrics.recentFailures).toHaveLength(1);
    expect(metrics.recentFailures[0]).toMatchObject({
      id: 3,
      errorCode: 'blender_render_failed',
      attemptCount: 2,
      hasEvidence: true,
    });
  });

  it('counts explicit engine downgrades as degradation', () => {
    const metrics = computeRenderMetrics(
      [
        {
          id: 7,
          status: 'completed',
          renderEngine: 'blender-3d',
          actualEngine: 'remotion',
          startedAt: '2026-12-06T10:00:00.000Z',
          completedAt: '2026-12-06T10:01:00.000Z',
          createdAt: '2026-12-06T09:59:00.000Z',
          qaEvidence: { blender: { degradedTo: 'remotion' } },
        },
        {
          id: 8,
          status: 'completed',
          renderEngine: 'auto',
          actualEngine: 'remotion',
          startedAt: '2026-12-06T10:00:00.000Z',
          completedAt: '2026-12-06T10:02:00.000Z',
          createdAt: '2026-12-06T09:59:00.000Z',
        },
        {
          id: 9,
          status: 'completed',
          renderEngine: 'remotion',
          actualEngine: 'dynamic-remotion',
          startedAt: '2026-12-06T10:00:00.000Z',
          completedAt: '2026-12-06T10:03:00.000Z',
          createdAt: '2026-12-06T09:59:00.000Z',
        },
      ],
      { windowDays: 7, now: new Date('2026-12-06T12:00:00.000Z') },
    );

    expect(metrics.rates.degradationRate).toBeCloseTo(1 / 3);
    expect(metrics.blender.degraded).toBe(1);
  });
});
