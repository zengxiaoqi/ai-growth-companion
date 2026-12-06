import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import * as path from 'path';
import type { ResolvedAction3D } from './action3d-registry';

/**
 * Blender Job 契约（后端侧）。
 *
 * 与 `src/blender-renderer/worker/job-schema.ts` 的 zod schema 和
 * `blender/validate_scene.py` 一一对应。后端不能依赖 worker 的包，也不能把
 * 任意 JSON 透传给 worker：入口先做一次严格白名单校验，worker 再做一次，
 * 两次都通过才允许触碰 .blend 文件。
 */

export const BLENDER_JOB_SCHEMA_VERSION = 1 as const;
export const BLENDER_ASSET_SET_VERSION = 'bear-v1' as const;
export const BLENDER_PLANT_ASSET_SET_VERSION = 'plant-v1' as const;
export const BLENDER_FRAME_PATTERN = 'frame-%04d.png' as const;
export const BLENDER_PIPELINE_VERSION = 'blender-pipeline-v1' as const;

export const BLENDER_TEMPLATE_IDS = ['bear-slide', 'bear-dribble', 'plant-growth'] as const;
export type BlenderTemplateId = (typeof BLENDER_TEMPLATE_IDS)[number];

export const BLENDER_QUALITIES = ['draft', 'standard', 'hero'] as const;
export type BlenderQuality = (typeof BLENDER_QUALITIES)[number];

export const BLENDER_RENDER_ENGINES = ['cycles', 'eevee'] as const;
export type BlenderRenderEngine = (typeof BLENDER_RENDER_ENGINES)[number];

export type BlenderMotion = 'slide' | 'dribble' | 'grow';
export type BlenderVec3 = [number, number, number];

export interface BlenderQualityPreset {
  width: number;
  height: number;
  samples: number;
  engine: BlenderRenderEngine;
}

/**
 * 起始质量档位。`standard`/`hero` 的性能结论只适用于有 GPU 的部署：
 * 当前 CPU(llvmpipe) 环境无法复测 Eevee，本地默认走 `draft` + Cycles，
 * 并在设计文档中标注为待 GPU 机器验证的假设。
 */
export const BLENDER_QUALITY_PRESETS: Record<BlenderQuality, BlenderQualityPreset> = {
  draft: { width: 1280, height: 720, samples: 16, engine: 'cycles' },
  standard: { width: 1920, height: 1080, samples: 64, engine: 'eevee' },
  hero: { width: 1920, height: 1080, samples: 128, engine: 'cycles' },
};

export interface BlenderJobOutput {
  width: number;
  height: number;
  fps: 30;
  durationFrames: number;
  format: 'png';
  bitDepth: 8;
  framePattern: typeof BLENDER_FRAME_PATTERN;
  colorSpace: 'srgb';
}

export interface BlenderDribbleBounce {
  periodFrames: number;
  height: number;
}

export interface BlenderSlideAction {
  kind: 'slide';
  actorId: 'bear';
  propId: 'slide';
  startFrame: number;
  endFrame: number;
  params: { start?: BlenderVec3; end?: BlenderVec3 };
}

export interface BlenderDribbleAction {
  kind: 'dribble';
  actorId: 'bear';
  propId: 'ball';
  startFrame: number;
  endFrame: number;
  params: { bounce?: BlenderDribbleBounce; ballRestY?: number };
}

export interface BlenderGrowAction {
  kind: 'grow';
  actorId: 'plant';
  propId: 'pot';
  startFrame: number;
  endFrame: number;
  params: { bloom?: boolean };
}

export type BlenderJobAction = BlenderSlideAction | BlenderDribbleAction | BlenderGrowAction;

export function blenderAssetSetVersion(templateId: BlenderTemplateId): string {
  return templateId === 'plant-growth' ? BLENDER_PLANT_ASSET_SET_VERSION : BLENDER_ASSET_SET_VERSION;
}

export interface BlenderJobInput {
  schemaVersion: typeof BLENDER_JOB_SCHEMA_VERSION;
  jobId: string;
  sceneId: string;
  templateId: BlenderTemplateId;
  assetSetVersion: string;
  action: BlenderJobAction;
  output: BlenderJobOutput;
  render: {
    quality: BlenderQuality;
    engine: BlenderRenderEngine;
    seed: number;
    samples: number;
  };
}

export interface BlenderFrameRecord {
  frame: number;
  file: string;
  bytes: number;
  sha256: string;
}

export interface BlenderManifest {
  schemaVersion: number;
  jobId: string;
  sceneId?: string;
  templateId: string;
  assetSetVersion: string;
  blenderVersion: string;
  engine: string;
  samples: number;
  seed: number;
  width: number;
  height: number;
  fps: number;
  framePattern: string;
  frameCount: number;
  durationFrames: number;
  partial: boolean;
  totalBytes: number;
  sequenceSha256: string;
  keyFrames: { first: string | null; middle: string | null; last: string | null };
  frames: BlenderFrameRecord[];
  elapsedSec: number;
  secondsPerFrame: number;
  renderedAt: string;
  workerVersion?: string;
  jobSha256?: string;
  templateSha256?: string;
  preview?: {
    file: string;
    bytes: number;
    sha256: string;
    codec: string;
    width: number;
    height: number;
    pixFmt: string;
    frames: number;
    durationSec: number;
  };
}

export type BlenderJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface BlenderWorkerResult {
  jobId: string;
  templateId: string;
  blenderVersion: string;
  width: number;
  height: number;
  fps: number;
  frameCount: number;
  durationFrames: number;
  totalBytes: number;
  sequenceSha256: string;
  keyFrames: BlenderManifest['keyFrames'];
  elapsedSec: number;
  manifest: string;
  framesDir: string;
  preview: string;
  previewInfo: {
    bytes: number;
    sha256: string;
    codec: string;
    width: number;
    height: number;
    pixFmt: string;
    frames: number;
    durationSec: number;
  };
}

export interface BlenderJobState {
  jobId: string;
  status: BlenderJobStatus;
  createdAt: number | null;
  startedAt?: number | null;
  finishedAt?: number | null;
  progress: { frame: number; total: number; status: string; elapsedSec?: number } | null;
  result: BlenderWorkerResult | null;
  error: string | null;
}

export interface BlenderJobBuildOptions {
  jobId: string;
  sceneId: string;
  action: ResolvedAction3D;
  durationFrames: number;
  quality?: BlenderQuality;
  engine?: BlenderRenderEngine;
  samples?: number;
  seed?: number;
  width?: number;
  height?: number;
}

const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const MIN_DURATION_FRAMES = 24;
const MAX_DURATION_FRAMES = 240;

export class BlenderJobValidationError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [message],
  ) {
    super(message);
    this.name = 'BlenderJobValidationError';
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finite(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 每幕渲染帧数 = min(幻灯片时长, 动作时长)。
 *
 * Blender 模板只在前 actionFrames 帧里演出动作，之后保持末帧；Remotion 也会在
 * 序列结束后继续 hold 最后一帧。因此旁白被撑到 6s（180 帧）时再渲染 180 帧，
 * 后 90 帧只是同一张静帧，纯属浪费 CPU。短于动作时仍按幻灯片时长压缩动作。
 */
export function resolveBlenderJobFrames(slideFrames: number, actionFrames: number): number {
  const slide = Math.round(finite(slideFrames, 180));
  const action = Math.round(finite(actionFrames, slide));
  const frames = Math.min(
    slide >= MIN_DURATION_FRAMES ? slide : MIN_DURATION_FRAMES,
    action >= MIN_DURATION_FRAMES ? action : slide,
  );
  return clamp(frames, MIN_DURATION_FRAMES, MAX_DURATION_FRAMES);
}

/**
 * 注册表给的轨迹通常是合法的；模型偶尔会塞进超出舞台的坐标。
 * 越界坐标在 worker 端会被拒绝，P1 在构造 Job 时收敛到模板可承载的区间，
 * 保留动作语义，同时不把非法值送进渲染器。
 */
function toWorkerVec3(value: unknown, fallback: BlenderVec3): BlenderVec3 {
  const raw = Array.isArray(value) ? value : [];
  return [
    clamp(finite(raw[0], fallback[0]), -2, 6),
    clamp(finite(raw[1], fallback[1]), 0.2, 3.5),
    clamp(finite(raw[2], fallback[2]), -0.5, 0.5),
  ];
}

export function templateForMotion(motion: BlenderMotion): BlenderTemplateId {
  if (motion === 'slide') return 'bear-slide';
  if (motion === 'grow') return 'plant-growth';
  return 'bear-dribble';
}

export function resolveBlenderQuality(value: unknown): BlenderQuality {
  const raw = String(value || 'draft')
    .trim()
    .toLowerCase();
  return (BLENDER_QUALITIES as readonly string[]).includes(raw)
    ? (raw as BlenderQuality)
    : 'draft';
}

export function resolveBlenderRenderEngine(value: unknown): BlenderRenderEngine | null {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  return (BLENDER_RENDER_ENGINES as readonly string[]).includes(raw)
    ? (raw as BlenderRenderEngine)
    : null;
}

export function resolveBlenderSamples(quality: BlenderQuality): number {
  const preset = BLENDER_QUALITY_PRESETS[quality];
  return clamp(Math.round(finite(process.env.BLENDER_RENDER_SAMPLES, preset.samples) || preset.samples), 1, 256);
}

export function resolveBlenderOutputSize(quality: BlenderQuality): {
  width: number;
  height: number;
} {
  const preset = BLENDER_QUALITY_PRESETS[quality];
  return {
    width: clamp(
      Math.round(finite(process.env.BLENDER_RENDER_WIDTH, preset.width) || preset.width),
      320,
      1920,
    ),
    height: clamp(
      Math.round(finite(process.env.BLENDER_RENDER_HEIGHT, preset.height) || preset.height),
      180,
      1080,
    ),
  };
}

export function buildBlenderJob(options: BlenderJobBuildOptions): BlenderJobInput {
  const outputDuration = clamp(
    Math.round(options.durationFrames),
    MIN_DURATION_FRAMES,
    MAX_DURATION_FRAMES,
  );
  const actionDuration = clamp(
    Math.round(options.action.durationFrames),
    MIN_DURATION_FRAMES,
    outputDuration,
  );
  const quality = options.quality || resolveBlenderQuality(process.env.BLENDER_RENDER_QUALITY);
  const preset = BLENDER_QUALITY_PRESETS[quality];
  const engine =
    options.engine || resolveBlenderRenderEngine(process.env.BLENDER_RENDER_ENGINE) || preset.engine;
  const size = resolveBlenderOutputSize(quality);
  const samples = clamp(
    Math.round(options.samples ?? resolveBlenderSamples(quality)),
    1,
    256,
  );
  const width = clamp(Math.round(options.width ?? size.width), 320, 1920);
  const height = clamp(Math.round(options.height ?? size.height), 180, 1080);
  const seed = clamp(Math.round(options.seed ?? 20261206), 0, 2147483647);

  const templateId = templateForMotion(options.action.motion);
  const base = {
    schemaVersion: BLENDER_JOB_SCHEMA_VERSION,
    jobId: options.jobId,
    sceneId: options.sceneId,
    templateId,
    assetSetVersion: blenderAssetSetVersion(templateId),
    output: {
      width,
      height,
      fps: 30 as const,
      durationFrames: outputDuration,
      format: 'png' as const,
      bitDepth: 8 as const,
      framePattern: BLENDER_FRAME_PATTERN,
      colorSpace: 'srgb' as const,
    },
    render: {
      quality,
      engine,
      seed,
      samples,
    },
  };

  let action: BlenderJobAction;
  if (options.action.motion === 'grow') {
    action = {
      kind: 'grow',
      actorId: 'plant',
      propId: 'pot',
      startFrame: 1,
      endFrame: actionDuration,
      params: { bloom: options.action.grow?.bloom !== false },
    };
  } else if (options.action.motion === 'slide') {
    action = {
      kind: 'slide',
      actorId: 'bear',
      propId: 'slide',
      startFrame: 1,
      endFrame: actionDuration,
      params: {
        start: toWorkerVec3(options.action.start, [0.66, 2.6, 0]),
        end: toWorkerVec3(options.action.end, [4.26, 0.3, 0]),
      },
    };
  } else {
    const bounce = options.action.bounce;
    action = {
      kind: 'dribble',
      actorId: 'bear',
      propId: 'ball',
      startFrame: 1,
      endFrame: actionDuration,
      params: {
        ...(bounce
          ? {
              bounce: {
                periodFrames: clamp(Math.round(finite(bounce.periodFrames, 18)), 6, 48),
                height: clamp(finite(bounce.height, 0.62), 0.2, 1),
              },
            }
          : {}),
        ...(typeof options.action.ballRestY === 'number'
          ? { ballRestY: clamp(finite(options.action.ballRestY, 0.27), 0.1, 0.45) }
          : {}),
      },
    };
  }

  const job: BlenderJobInput = { ...base, action };
  const validation = validateBlenderJob(job);
  if (!validation.ok) {
    const issues = (validation as { ok: false; issues: string[] }).issues;
    throw new BlenderJobValidationError(
      `invalid blender job: ${issues.join('; ')}`,
      issues,
    );
  }
  return job;
}

export type BlenderJobValidation =
  | { ok: true; job: BlenderJobInput }
  | { ok: false; issues: string[] };

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, any>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/**
 * 与 worker zod schema 等价的白名单校验。错误信息保持稳定，便于任务证据与单测
 * 直接断言；任何未知字段都会被拒绝，避免业务输入顺带改变渲染脚本行为。
 */
export function validateBlenderJob(value: unknown): BlenderJobValidation {
  const issues: string[] = [];
  const job = value as Record<string, any>;

  if (!isRecord(job)) return { ok: false, issues: ['job must be an object'] };
  if (!hasOnlyKeys(job, ['schemaVersion', 'jobId', 'sceneId', 'templateId', 'assetSetVersion', 'action', 'output', 'render'])) {
    issues.push('job contains unknown fields');
  }
  if (job.schemaVersion !== BLENDER_JOB_SCHEMA_VERSION) issues.push('schemaVersion must be 1');
  if (typeof job.jobId !== 'string' || !JOB_ID_PATTERN.test(job.jobId)) {
    issues.push('jobId must be filename-safe');
  }
  if (typeof job.sceneId !== 'string' || job.sceneId.length < 1 || job.sceneId.length > 120) {
    issues.push('sceneId must be 1-120 characters');
  }
  const templateId = (BLENDER_TEMPLATE_IDS as readonly string[]).includes(job.templateId)
    ? (job.templateId as BlenderTemplateId)
    : null;
  if (!templateId) {
    issues.push(`templateId must be one of ${BLENDER_TEMPLATE_IDS.join(', ')}`);
  } else if (job.assetSetVersion !== blenderAssetSetVersion(templateId)) {
    issues.push(`assetSetVersion must be ${blenderAssetSetVersion(templateId)} for ${templateId}`);
  }

  const output = job.output;
  if (!isRecord(output)) {
    issues.push('output must be an object');
  } else {
    if (!hasOnlyKeys(output, ['width', 'height', 'fps', 'durationFrames', 'format', 'bitDepth', 'framePattern', 'colorSpace'])) {
      issues.push('output contains unknown fields');
    }
    for (const [key, min, max] of [
      ['width', 320, 1920],
      ['height', 180, 1080],
      ['durationFrames', MIN_DURATION_FRAMES, MAX_DURATION_FRAMES],
    ] as const) {
      if (!Number.isInteger(output[key]) || output[key] < min || output[key] > max) {
        issues.push(`output.${key} must be an integer in [${min}, ${max}]`);
      }
    }
    if (output.width % 2 !== 0 || output.height % 2 !== 0) {
      issues.push('output width/height must be even');
    }
    if (
      typeof output.width === 'number' &&
      typeof output.height === 'number' &&
      Math.abs(output.width / output.height - 16 / 9) > 0.01
    ) {
      issues.push('output aspect ratio must be 16:9');
    }
    if (output.fps !== 30) issues.push('output.fps must be 30');
    if (output.format !== 'png') issues.push('output.format must be png');
    if (output.bitDepth !== 8) issues.push('output.bitDepth must be 8');
    if (output.framePattern !== BLENDER_FRAME_PATTERN) {
      issues.push(`output.framePattern must be ${BLENDER_FRAME_PATTERN}`);
    }
    if (output.colorSpace !== 'srgb') issues.push('output.colorSpace must be srgb');
  }

  const render = job.render;
  if (!isRecord(render)) {
    issues.push('render must be an object');
  } else {
    if (!hasOnlyKeys(render, ['quality', 'engine', 'seed', 'samples'])) {
      issues.push('render contains unknown fields');
    }
    if (!(BLENDER_QUALITIES as readonly string[]).includes(render.quality)) {
      issues.push(`render.quality must be one of ${BLENDER_QUALITIES.join(', ')}`);
    }
    if (!(BLENDER_RENDER_ENGINES as readonly string[]).includes(render.engine)) {
      issues.push(`render.engine must be one of ${BLENDER_RENDER_ENGINES.join(', ')}`);
    }
    if (!Number.isInteger(render.seed) || render.seed < 0 || render.seed > 2147483647) {
      issues.push('render.seed must be an integer in [0, 2147483647]');
    }
    if (!Number.isInteger(render.samples) || render.samples < 1 || render.samples > 256) {
      issues.push('render.samples must be an integer in [1, 256]');
    }
  }

  const action = job.action;
  if (!isRecord(action)) {
    issues.push('action must be an object');
  } else {
    const isSlide = action.kind === 'slide';
    const isDribble = action.kind === 'dribble';
    const isGrow = action.kind === 'grow';
    if (!isSlide && !isDribble && !isGrow) {
      issues.push('action.kind must be slide, dribble or grow');
    } else {
      if (!hasOnlyKeys(action, ['kind', 'actorId', 'propId', 'startFrame', 'endFrame', 'params'])) {
        issues.push('action contains unknown fields');
      }
      const expectedProp = isSlide ? 'slide' : isDribble ? 'ball' : 'pot';
      const expectedActor = isGrow ? 'plant' : 'bear';
      if (action.actorId !== expectedActor) {
        issues.push(`action.actorId must be ${expectedActor} for ${action.kind}`);
      }
      if (action.propId !== expectedProp) {
        issues.push(`action.propId must be ${expectedProp} for ${action.kind}`);
      }
      if (isSlide && job.templateId !== 'bear-slide') {
        issues.push('action.kind slide requires templateId bear-slide');
      }
      if (isDribble && job.templateId !== 'bear-dribble') {
        issues.push('action.kind dribble requires templateId bear-dribble');
      }
      if (isGrow && job.templateId !== 'plant-growth') {
        issues.push('action.kind grow requires templateId plant-growth');
      }
      if (
        !Number.isInteger(action.startFrame) ||
        !Number.isInteger(action.endFrame) ||
        action.startFrame < 1 ||
        action.endFrame < 1
      ) {
        issues.push('action startFrame/endFrame must be positive integers');
      } else {
        if (action.endFrame <= action.startFrame) {
          issues.push('action.endFrame must be greater than startFrame');
        }
        if (
          isRecord(output) &&
          (action.startFrame > output.durationFrames || action.endFrame > output.durationFrames)
        ) {
          issues.push('action frame range must fit output.durationFrames');
        }
      }

      const params = action.params;
      if (!isRecord(params)) {
        issues.push('action.params must be an object');
      } else if (isSlide) {
        if (!hasOnlyKeys(params, ['start', 'end'])) issues.push('slide params contain unknown fields');
        for (const key of ['start', 'end'] as const) {
          const vec = params[key];
          if (vec === undefined) continue;
          if (
            !Array.isArray(vec) ||
            vec.length !== 3 ||
            vec.some((item) => typeof item !== 'number' || !Number.isFinite(item))
          ) {
            issues.push(`slide params.${key} must be a finite vec3`);
            continue;
          }
          const [x, y, z] = vec;
          if (x < -2 || x > 6 || y < 0.2 || y > 3.5 || z < -0.5 || z > 0.5) {
            issues.push(`slide params.${key} is outside the supported stage bounds`);
          }
        }
        if (Array.isArray(params.start) && Array.isArray(params.end)) {
          if (Math.abs(params.end[0] - params.start[0]) < 1) {
            issues.push('slide start/end must be at least 1 world unit apart horizontally');
          }
        }
      } else if (isGrow) {
        if (!hasOnlyKeys(params, ['bloom'])) {
          issues.push('grow params contain unknown fields');
        }
        if (params.bloom !== undefined && typeof params.bloom !== 'boolean') {
          issues.push('grow bloom must be a boolean');
        }
      } else {
        if (!hasOnlyKeys(params, ['bounce', 'ballRestY'])) {
          issues.push('dribble params contain unknown fields');
        }
        if (params.bounce !== undefined) {
          const bounce = params.bounce;
          if (!isRecord(bounce) || !hasOnlyKeys(bounce, ['periodFrames', 'height'])) {
            issues.push('dribble bounce must contain periodFrames and height only');
          } else {
            if (
              !Number.isInteger(bounce.periodFrames) ||
              bounce.periodFrames < 6 ||
              bounce.periodFrames > 48
            ) {
              issues.push('dribble bounce.periodFrames must be an integer in [6, 48]');
            }
            if (
              typeof bounce.height !== 'number' ||
              !Number.isFinite(bounce.height) ||
              bounce.height < 0.2 ||
              bounce.height > 1
            ) {
              issues.push('dribble bounce.height must be in [0.2, 1]');
            }
          }
        }
        if (params.ballRestY !== undefined) {
          if (
            typeof params.ballRestY !== 'number' ||
            !Number.isFinite(params.ballRestY) ||
            params.ballRestY < 0.1 ||
            params.ballRestY > 0.45
          ) {
            issues.push('dribble ballRestY must be in [0.1, 0.45]');
          }
        }
      }
    }
  }

  return issues.length === 0
    ? { ok: true, job: job as BlenderJobInput }
    : { ok: false, issues };
}

export async function sha256File(file: string): Promise<string> {
  const digest = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on('data', (chunk) => digest.update(chunk as Buffer));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return digest.digest('hex');
}

export function sequenceDigest(frames: BlenderFrameRecord[]): string {
  return createHash('sha256')
    .update(frames.map((frame) => frame.sha256).join('\n'), 'ascii')
    .digest('hex');
}

/**
 * 后端独立复核 worker 的 manifest：不信任 HTTP 响应里的 frameCount。
 * 帧文件留在共享产物根，此函数逐帧检查命名、字节数与 hash；任何缺帧、
 * 半写入或篡改都会让任务失败，而不是把缺帧序列交给 Remotion 合成。
 */
export async function verifyBlenderArtifact(
  manifest: BlenderManifest,
  options: {
    framesDir: string;
    expected: {
      jobId: string;
      templateId: BlenderTemplateId;
      assetSetVersion: string;
      width: number;
      height: number;
      durationFrames: number;
      samples: number;
      seed: number;
    };
    verifyHashes?: boolean;
  },
): Promise<BlenderManifest> {
  const { framesDir, expected } = options;
  const verifyHashes = options.verifyHashes !== false;
  if (manifest.schemaVersion !== 1) throw new Error(`unexpected manifest schemaVersion: ${manifest.schemaVersion}`);
  if (manifest.jobId !== expected.jobId) throw new Error(`manifest jobId ${manifest.jobId} != ${expected.jobId}`);
  if (manifest.templateId !== expected.templateId) throw new Error('manifest templateId mismatch');
  if (manifest.assetSetVersion !== expected.assetSetVersion) throw new Error('manifest assetSetVersion mismatch');
  if (manifest.width !== expected.width || manifest.height !== expected.height) {
    throw new Error('manifest resolution mismatch');
  }
  if (manifest.fps !== 30) throw new Error(`manifest fps ${manifest.fps} != 30`);
  if (manifest.samples !== expected.samples || manifest.seed !== expected.seed) {
    throw new Error('manifest render settings mismatch');
  }
  if (manifest.durationFrames !== expected.durationFrames) throw new Error('manifest durationFrames mismatch');
  if (manifest.partial) throw new Error('refusing to compose a partial render');
  if (manifest.frameCount !== expected.durationFrames) {
    throw new Error(`manifest frameCount ${manifest.frameCount} != ${expected.durationFrames}`);
  }
  if (!Array.isArray(manifest.frames) || manifest.frames.length !== expected.durationFrames) {
    throw new Error('manifest frame list length mismatch');
  }

  let totalBytes = 0;
  for (let index = 0; index < manifest.frames.length; index += 1) {
    const record = manifest.frames[index];
    const expectedFrame = index + 1;
    const expectedFile = `frame-${String(expectedFrame).padStart(4, '0')}.png`;
    if (record.frame !== expectedFrame || record.file !== expectedFile) {
      throw new Error(`frame record ${index} is not ${expectedFile}`);
    }
    const framePath = path.join(framesDir, record.file);
    const stat = await fs.stat(framePath).catch(() => null);
    if (!stat || !stat.isFile()) throw new Error(`missing frame: ${record.file}`);
    if (stat.size !== record.bytes) throw new Error(`frame size mismatch: ${record.file}`);
    totalBytes += stat.size;
    if (verifyHashes) {
      const digest = await sha256File(framePath);
      if (digest !== record.sha256) throw new Error(`frame hash mismatch: ${record.file}`);
    }
  }
  if (manifest.totalBytes !== totalBytes) throw new Error('manifest totalBytes mismatch');
  if (manifest.sequenceSha256 !== sequenceDigest(manifest.frames)) {
    throw new Error('manifest sequenceSha256 mismatch');
  }
  return manifest;
}

export function blenderCacheSeed(input: {
  templateIds?: string[];
  quality?: string;
  engine?: string;
  samples?: number;
  width?: number;
  height?: number;
  workerVersion?: string;
  maxScenes?: number;
}): Record<string, unknown> {
  const quality = resolveBlenderQuality(input.quality ?? process.env.BLENDER_RENDER_QUALITY);
  const preset = BLENDER_QUALITY_PRESETS[quality];
  const size = resolveBlenderOutputSize(quality);
  return {
    schemaVersion: BLENDER_JOB_SCHEMA_VERSION,
    pipelineVersion: BLENDER_PIPELINE_VERSION,
    composition: 'TopicVideo',
    assetSetVersion: BLENDER_ASSET_SET_VERSION,
    templateIds: input.templateIds || [],
    quality,
    engine: input.engine || resolveBlenderRenderEngine(process.env.BLENDER_RENDER_ENGINE) || preset.engine,
    samples: input.samples ?? resolveBlenderSamples(quality),
    width: input.width ?? size.width,
    height: input.height ?? size.height,
    fps: 30,
    colorSpace: 'srgb',
    framePattern: BLENDER_FRAME_PATTERN,
    maxScenes:
      input.maxScenes ??
      Math.max(1, Math.round(Number(process.env.BLENDER_MAX_SCENES || 2) || 2)),
    // worker 版本由部署写入；取不到时记为 unset，显式提示缓存不会自动随二进制升级失效。
    workerVersion: input.workerVersion || process.env.BLENDER_WORKER_VERSION || 'unset',
  };
}
