/**
 * Blender 渲染成本估算与门禁。
 *
 * 这里的金额不是账单，而是启动前的 GPU 等价估算：当前环境是 CPU Cycles，
 * 没有真实 GPU 单价可用。默认按 GPU 实例 $1.44/小时（≈0.0004 美元/秒）
 * 折算，用于在任务进入分钟级渲染前拦住明显超预算的 standard/hero 场景。
 * 接入真实 GPU 计费后，用环境变量覆盖单价和上限即可，不需要改调用方。
 */
import { blenderJobEstimateMs } from '../video-reliability';

export const DEFAULT_GPU_USD_PER_SECOND = 0.0004;
export const DEFAULT_MAX_TASK_COST_USD = 1;
export const DEFAULT_MAX_TASK_RENDER_SEC = 2400;

export interface BlenderCostModel {
  /** 每秒渲染的估算单价（美元）。0 表示只做时长门禁。 */
  ratePerSecondUsd: number;
  /** 单任务估算金额上限（美元）。0 表示不限制金额。 */
  maxTaskCostUsd: number;
  /** 单任务估算渲染时长上限（秒）。0 表示不限制时长。 */
  maxRenderSec: number;
  /** 让证据里一眼能看出金额口径。 */
  pricingModel: 'gpu-equivalent-assumption' | 'custom';
}

export interface BlenderCostEstimate {
  frames: number;
  samples: number;
  width: number;
  height: number;
  estimatedRenderSec: number;
  estimatedCostUsd: number;
  pricingModel: BlenderCostModel['pricingModel'];
  assumptions: {
    formula: string;
    gpuHourlyUsd: number;
    note: string;
  };
}

export interface BlenderCostGateResult {
  allowed: boolean;
  reason?: string;
  code?: 'blender_budget_exhausted';
}

function readNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function resolveBlenderCostModel(
  env: Record<string, string | undefined> = process.env,
): BlenderCostModel {
  const rate = readNumber(
    env.BLENDER_COST_USD_PER_SECOND,
    DEFAULT_GPU_USD_PER_SECOND,
    0,
    1,
  );
  return {
    ratePerSecondUsd: rate,
    maxTaskCostUsd: readNumber(
      env.BLENDER_MAX_TASK_COST_USD,
      DEFAULT_MAX_TASK_COST_USD,
      0,
      1000,
    ),
    maxRenderSec: readNumber(
      env.BLENDER_MAX_TASK_RENDER_SEC,
      DEFAULT_MAX_TASK_RENDER_SEC,
      0,
      86400,
    ),
    pricingModel: env.BLENDER_COST_USD_PER_SECOND === undefined ? 'gpu-equivalent-assumption' : 'custom',
  };
}

export function estimateBlenderCost(
  input: { frames: number; samples: number; width: number; height: number },
  model: BlenderCostModel = resolveBlenderCostModel(),
): BlenderCostEstimate {
  const frames = Math.max(0, Math.round(Number(input.frames) || 0));
  const samples = Math.max(1, Math.round(Number(input.samples) || 1));
  const width = Math.max(320, Math.round(Number(input.width) || 1280));
  const height = Math.max(180, Math.round(Number(input.height) || 720));
  const estimateMs = blenderJobEstimateMs(frames, samples, width);
  const estimatedRenderSec = Math.ceil(estimateMs / 1000);
  const estimatedCostUsd = Math.round(estimatedRenderSec * model.ratePerSecondUsd * 10000) / 10000;
  return {
    frames,
    samples,
    width,
    height,
    estimatedRenderSec,
    estimatedCostUsd,
    pricingModel: model.pricingModel,
    assumptions: {
      formula: 'frames * samples * 0.8 * (width / 1280)^2 * 1000 ms',
      gpuHourlyUsd: Math.round(model.ratePerSecondUsd * 3600 * 100) / 100,
      note: 'GPU 等价估算；当前 CPU Cycles 环境没有真实 GPU 单价，接入实测计费后通过环境变量覆盖',
    },
  };
}

export function evaluateBlenderCostGate(
  estimate: BlenderCostEstimate,
  model: BlenderCostModel,
): BlenderCostGateResult {
  if (model.maxRenderSec > 0 && estimate.estimatedRenderSec > model.maxRenderSec) {
    return {
      allowed: false,
      code: 'blender_budget_exhausted',
      reason: `estimated ${estimate.estimatedRenderSec}s exceeds BLENDER_MAX_TASK_RENDER_SEC=${model.maxRenderSec}s (${estimate.frames} frames, ${estimate.samples} samples, ${estimate.width}x${estimate.height})`,
    };
  }
  if (model.maxTaskCostUsd > 0 && estimate.estimatedCostUsd > model.maxTaskCostUsd) {
    return {
      allowed: false,
      code: 'blender_budget_exhausted',
      reason: `estimated $${estimate.estimatedCostUsd} exceeds BLENDER_MAX_TASK_COST_USD=$${model.maxTaskCostUsd} (${estimate.estimatedRenderSec}s at $${model.ratePerSecondUsd}/s GPU-equivalent)`,
    };
  }
  return { allowed: true };
}
