import {
  DEFAULT_GPU_USD_PER_SECOND,
  evaluateBlenderCostGate,
  estimateBlenderCost,
  resolveBlenderCostModel,
} from './blender-cost';

describe('blender cost gate', () => {
  it('uses explicit GPU-equivalent assumptions by default', () => {
    const model = resolveBlenderCostModel({});
    expect(model.ratePerSecondUsd).toBe(DEFAULT_GPU_USD_PER_SECOND);
    expect(model.maxTaskCostUsd).toBe(1);
    expect(model.maxRenderSec).toBe(2400);
    expect(model.pricingModel).toBe('gpu-equivalent-assumption');

    const estimate = estimateBlenderCost({ frames: 103, samples: 16, width: 1280, height: 720 }, model);
    expect(estimate.estimatedRenderSec).toBe(1319);
    expect(estimate.estimatedCostUsd).toBe(0.5276);
    expect(estimate.assumptions.gpuHourlyUsd).toBe(1.44);
    expect(evaluateBlenderCostGate(estimate, model).allowed).toBe(true);
  });

  it('blocks hero-quality estimates before a job starts', () => {
    const model = resolveBlenderCostModel({});
    const estimate = estimateBlenderCost({ frames: 90, samples: 64, width: 1920, height: 1080 }, model);
    expect(estimate.estimatedRenderSec).toBe(10368);
    expect(estimate.estimatedCostUsd).toBe(4.1472);

    const gate = evaluateBlenderCostGate(estimate, model);
    expect(gate.allowed).toBe(false);
    expect(gate.code).toBe('blender_budget_exhausted');
    expect(gate.reason).toContain('BLENDER_MAX_TASK_RENDER_SEC');
  });

  it('lets deployments override price and limits without changing callers', () => {
    const model = resolveBlenderCostModel({
      BLENDER_COST_USD_PER_SECOND: '0',
      BLENDER_MAX_TASK_COST_USD: '0',
      BLENDER_MAX_TASK_RENDER_SEC: '600',
    });
    expect(model.pricingModel).toBe('custom');
    expect(model.ratePerSecondUsd).toBe(0);
    expect(model.maxTaskCostUsd).toBe(0);

    const estimate = estimateBlenderCost({ frames: 90, samples: 16, width: 1280, height: 720 }, model);
    expect(estimate.estimatedRenderSec).toBe(1152);
    expect(estimate.estimatedCostUsd).toBe(0);
    const gate = evaluateBlenderCostGate(estimate, model);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toContain('BLENDER_MAX_TASK_RENDER_SEC=600s');
  });

  it('falls back to safe limits for invalid or negative overrides', () => {
    const model = resolveBlenderCostModel({
      BLENDER_COST_USD_PER_SECOND: 'not-a-number',
      BLENDER_MAX_TASK_COST_USD: '-5',
      BLENDER_MAX_TASK_RENDER_SEC: '9999999',
    });
    expect(model.ratePerSecondUsd).toBe(DEFAULT_GPU_USD_PER_SECOND);
    expect(model.maxTaskCostUsd).toBe(1);
    expect(model.maxRenderSec).toBe(86400);
  });
});
