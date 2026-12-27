import { createHash } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import * as path from 'path';
import type { ResolvedAction3D } from './action3d-registry';
import {
  BLENDER_TEMPLATES_BY_ID,
  BLENDER_TEMPLATE_IDS,
  templateForActorAndMotion,
  type BlenderParamSpec,
  type BlenderTemplateId,
  type BlenderTemplateSpec,
} from './blender-templates';

/**
 * Blender Job 契约（后端侧）。
 *
 * 与 `src/blender-renderer/worker/job-schema.ts` 的 zod schema 和
 * `blender/validate_scene.py` 一一对应，三者都由
 * `src/blender-renderer/blender/registry.json` 派生。后端单独部署、不能读 worker 的
 * 包，所以 `blender-templates.ts` 保留一张镜像表，由 `blender-registry.spec.ts` 与
 * registry.json 逐项对账；表里多一个模板就是多一处声明，而不是每个分支各改一次。
 *
 * 后端不能把任意 JSON 透传给 worker：入口先做一次严格白名单校验，worker 再做一次，
 * 两次都通过才允许触碰 .blend 文件。
 *
 * Job 不带模板参数：声明面只有意图，参数由 worker 的注册表默认值兜底
 * （三层校验器都允许省略有默认值的参数）。需要覆盖参数时在 Job 层做，
 * 不通过分镜声明。
 */

export const BLENDER_JOB_SCHEMA_VERSION = 1 as const;
export const BLENDER_FRAME_PATTERN = 'frame-%04d.png' as const;
export const BLENDER_PIPELINE_VERSION = 'blender-pipeline-v2' as const;

export const BLENDER_QUALITIES = ['draft', 'standard', 'hero'] as const;
export type BlenderQuality = (typeof BLENDER_QUALITIES)[number];

export const BLENDER_RENDER_ENGINES = ['cycles', 'eevee'] as const;
export type BlenderRenderEngine = (typeof BLENDER_RENDER_ENGINES)[number];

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

export interface BlenderJobAction {
  kind: string;
  actorId: string;
  propId: string;
  startFrame: number;
  endFrame: number;
  params: Record<string, unknown>;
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
  templateBlenderVersion?: string;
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
const MAX_SCENE_ID_LENGTH = 120;
const TOP_LEVEL_KEYS = [
  'schemaVersion',
  'jobId',
  'sceneId',
  'templateId',
  'assetSetVersion',
  'action',
  'output',
  'render',
];
const ACTION_KEYS = ['kind', 'actorId', 'propId', 'startFrame', 'endFrame', 'params'];
const OUTPUT_KEYS = [
  'width',
  'height',
  'fps',
  'durationFrames',
  'format',
  'bitDepth',
  'framePattern',
  'colorSpace',
];
const RENDER_KEYS = ['quality', 'engine', 'seed', 'samples'];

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

function isRecord(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, any>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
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

function resolveParams(
  template: BlenderTemplateSpec,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(template.params)) {
    if (params[name] !== undefined) resolved[name] = params[name];
    else if (spec.default !== undefined) resolved[name] = spec.default;
  }
  return resolved;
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

  const templateId = templateForActorAndMotion(options.action.actorId, options.action.motion);
  const template = templateId ? BLENDER_TEMPLATES_BY_ID.get(templateId) : undefined;
  if (!templateId || !template) {
    throw new BlenderJobValidationError(
      `no Blender template for actor "${options.action.actorId}" motion "${options.action.motion}"`,
    );
  }

  const job: BlenderJobInput = {
    schemaVersion: BLENDER_JOB_SCHEMA_VERSION,
    jobId: options.jobId,
    sceneId: options.sceneId,
    templateId,
    assetSetVersion: template.assetSetVersion,
    action: {
      kind: template.motion,
      actorId: template.actorId,
      propId: template.propId,
      startFrame: 1,
      endFrame: actionDuration,
      // 声明面只有意图：模板参数由 worker 的注册表默认值兜底，后端不发送。
      params: {},
    },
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

function validateParam(
  spec: BlenderParamSpec,
  value: unknown,
  path: string,
  issues: string[],
): void {
  switch (spec.type) {
    case 'vec3': {
      const min = spec.min as readonly number[];
      const max = spec.max as readonly number[];
      if (
        !Array.isArray(value) ||
        value.length !== 3 ||
        value.some((item) => typeof item !== 'number' || !Number.isFinite(item))
      ) {
        issues.push(`${path} must be a finite vec3`);
        return;
      }
      for (let axis = 0; axis < 3; axis += 1) {
        if (value[axis] < min[axis] || value[axis] > max[axis]) {
          issues.push(`${path}[${axis}] must be within [${min[axis]}, ${max[axis]}]`);
        }
      }
      return;
    }
    case 'number': {
      const min = spec.min as number;
      const max = spec.max as number;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(`${path} must be a finite number`);
        return;
      }
      if (value < min || value > max) issues.push(`${path} must be within [${min}, ${max}]`);
      return;
    }
    case 'integer': {
      const min = spec.min as number;
      const max = spec.max as number;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
        issues.push(`${path} must be an integer within [${min}, ${max}]`);
      }
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') issues.push(`${path} must be a boolean`);
      return;
    case 'object': {
      if (!isRecord(value)) {
        issues.push(`${path} must be an object`);
        return;
      }
      const fields = spec.fields ?? {};
      if (!hasOnlyKeys(value, Object.keys(fields))) issues.push(`${path} contains unknown fields`);
      for (const [name, fieldSpec] of Object.entries(fields)) {
        const fieldPath = `${path}.${name}`;
        if (!(name in value)) issues.push(`${fieldPath} is required`);
        else validateParam(fieldSpec, value[name], fieldPath, issues);
      }
      return;
    }
    default:
      throw new Error(`unknown param type: ${(spec as BlenderParamSpec).type}`);
  }
}

function validateConstraints(
  template: BlenderTemplateSpec,
  params: Record<string, unknown>,
  issues: string[],
): void {
  for (const constraint of template.constraints) {
    if (constraint.type !== 'minAxisDistance') {
      throw new Error(`unknown constraint type: ${constraint.type}`);
    }
    const left = params[constraint.params[0]];
    const right = params[constraint.params[1]];
    if (!Array.isArray(left) || !Array.isArray(right)) continue;
    const leftValue = left[constraint.axis];
    const rightValue = right[constraint.axis];
    if (typeof leftValue !== 'number' || typeof rightValue !== 'number') continue;
    if (Math.abs(rightValue - leftValue) < constraint.min) {
      issues.push(
        `action.params.${constraint.params[0]}/${constraint.params[1]} must be at least ${constraint.min} apart on axis ${constraint.axis}`,
      );
    }
  }
}

/**
 * 与 worker zod schema、Python `validate_job` 等价的白名单校验。任何未知字段都会被
 * 拒绝，避免业务输入顺带改变渲染脚本行为；模板未知时直接失败，不再校验动作。
 */
export function validateBlenderJob(value: unknown): BlenderJobValidation {
  const issues: string[] = [];
  if (!isRecord(value)) return { ok: false, issues: ['job must be an object'] };
  const job = value as Record<string, any>;

  if (!hasOnlyKeys(job, TOP_LEVEL_KEYS)) issues.push('job contains unknown fields');
  if (job.schemaVersion !== BLENDER_JOB_SCHEMA_VERSION) issues.push('schemaVersion must be 1');
  if (typeof job.jobId !== 'string' || !JOB_ID_PATTERN.test(job.jobId)) {
    issues.push('jobId must be filename-safe');
  }
  if (
    typeof job.sceneId !== 'string' ||
    job.sceneId.length < 1 ||
    job.sceneId.length > MAX_SCENE_ID_LENGTH
  ) {
    issues.push(`sceneId must be 1-${MAX_SCENE_ID_LENGTH} characters`);
  }

  const template =
    typeof job.templateId === 'string' ? BLENDER_TEMPLATES_BY_ID.get(job.templateId) : undefined;
  if (!template) {
    issues.push(`templateId must be one of ${BLENDER_TEMPLATE_IDS.join(', ')}`);
    return { ok: false, issues };
  }
  if (job.assetSetVersion !== template.assetSetVersion) {
    issues.push(`assetSetVersion must be ${template.assetSetVersion} for ${template.id}`);
  }

  const output = job.output;
  if (!isRecord(output)) {
    issues.push('output must be an object');
  } else {
    if (!hasOnlyKeys(output, OUTPUT_KEYS)) issues.push('output contains unknown fields');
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
    if (!hasOnlyKeys(render, RENDER_KEYS)) issues.push('render contains unknown fields');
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
    if (!hasOnlyKeys(action, ACTION_KEYS)) issues.push('action contains unknown fields');
    if (action.kind !== template.motion) {
      issues.push(`action.kind must be ${template.motion} for ${template.id}`);
    }
    if (action.actorId !== template.actorId) {
      issues.push(`action.actorId must be ${template.actorId} for ${template.id}`);
    }
    if (action.propId !== template.propId) {
      issues.push(`action.propId must be ${template.propId} for ${template.id}`);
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

    const params = action.params === undefined ? {} : action.params;
    if (!isRecord(params)) {
      issues.push('action.params must be an object');
    } else {
      if (!hasOnlyKeys(params, Object.keys(template.params))) {
        issues.push('action.params contain unknown fields');
      }
      for (const [name, spec] of Object.entries(template.params)) {
        const paramPath = `action.params.${name}`;
        if (!(name in params)) {
          if (spec.default === undefined) issues.push(`${paramPath} is required`);
          continue;
        }
        validateParam(spec, params[name], paramPath, issues);
      }
      validateConstraints(template, resolveParams(template, params), issues);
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
    stream.on('end', () => resolve());
    stream.on('error', reject);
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
  blenderVersion?: string;
  maxScenes?: number;
}): Record<string, unknown> {
  const quality = resolveBlenderQuality(input.quality ?? process.env.BLENDER_RENDER_QUALITY);
  const preset = BLENDER_QUALITY_PRESETS[quality];
  const size = resolveBlenderOutputSize(quality);
  const templateIds = input.templateIds || [];
  return {
    schemaVersion: BLENDER_JOB_SCHEMA_VERSION,
    pipelineVersion: BLENDER_PIPELINE_VERSION,
    composition: 'TopicVideo',
    // 资产集按模板派生：植物任务用 plant-v1，早先写死 bear-v1 会让缓存键与真实资产脱节。
    // 未登记的 id 仍要进 key（否则换了模板集合却复用旧片），所以保留可区分的占位。
    assetSetVersions: Array.from(
      new Set(
        templateIds.map(
          (templateId) => BLENDER_TEMPLATES_BY_ID.get(templateId)?.assetSetVersion ?? `unknown:${templateId}`,
        ),
      ),
    ).sort(),
    templateIds,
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
    // 同理：换 Blender 版本会改变像素（引擎 id、采样器、色彩管理都可能变），必须进缓存键。
    blenderVersion: input.blenderVersion || process.env.BLENDER_WORKER_BLENDER_VERSION || 'unset',
  };
}
