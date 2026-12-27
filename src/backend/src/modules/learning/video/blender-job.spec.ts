import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ResolvedAction3D } from './action3d-registry';
import {
  BLENDER_FRAME_PATTERN,
  BLENDER_JOB_SCHEMA_VERSION,
  BLENDER_PIPELINE_VERSION,
  BlenderJobValidationError,
  blenderCacheSeed,
  buildBlenderJob,
  resolveBlenderOutputSize,
  resolveBlenderQuality,
  resolveBlenderJobFrames,
  resolveBlenderSamples,
  sequenceDigest,
  sha256File,
  validateBlenderJob,
  verifyBlenderArtifact,
  type BlenderManifest,
} from './blender-job';

const ENV_KEYS = [
  'BLENDER_RENDER_QUALITY',
  'BLENDER_RENDER_ENGINE',
  'BLENDER_RENDER_SAMPLES',
  'BLENDER_RENDER_WIDTH',
  'BLENDER_RENDER_HEIGHT',
  'BLENDER_MAX_SCENES',
  'BLENDER_WORKER_VERSION',
  'BLENDER_WORKER_BLENDER_VERSION',
] as const;

const savedEnv = new Map<string, string | undefined>();

const slideAction: ResolvedAction3D = {
  renderer: '3d-procedural',
  motion: 'slide',
  actorId: 'bear',
  propId: 'slide',
  start: [0.66, 2.6, 0],
  end: [4.26, 0.3, 0],
  durationFrames: 90,
  contactFrame: 90,
};

const growAction: ResolvedAction3D = {
  renderer: '3d-procedural',
  motion: 'grow',
  actorId: 'plant',
  propId: 'pot',
  start: [0, 0, 0],
  end: [0, 0, 0],
  durationFrames: 120,
  contactFrame: 0,
};

const dribbleAction: ResolvedAction3D = {
  renderer: '3d-procedural',
  motion: 'dribble',
  actorId: 'bear',
  propId: 'ball',
  start: [0.9, 0.95, 0.35],
  end: [0.9, 0.95, 0.35],
  bounce: { periodFrames: 18, height: 0.62 },
  ballRestY: 0.27,
  durationFrames: 96,
  contactFrame: 0,
};

const attractAction: ResolvedAction3D = {
  renderer: '3d-procedural',
  motion: 'attract',
  actorId: 'magnet',
  propId: 'magnet',
  start: [0, 0, 0],
  end: [0, 0, 0],
  durationFrames: 96,
  contactFrame: 0,
};

function buildValidJob(overrides: Partial<Parameters<typeof buildBlenderJob>[0]> = {}) {
  return buildBlenderJob({
    jobId: 'job-1',
    sceneId: 'scene-1',
    action: slideAction,
    durationFrames: 120,
    ...overrides,
  });
}

function issuesOf(value: unknown): string[] {
  const result = validateBlenderJob(value);
  return result.ok ? [] : (result as { ok: false; issues: string[] }).issues;
}

function baseManifest(frames: BlenderManifest['frames']): BlenderManifest {
  return {
    schemaVersion: 1,
    jobId: 'job-verify',
    sceneId: 'scene-1',
    templateId: 'bear-slide',
    assetSetVersion: 'bear-v1',
    blenderVersion: '4.2.3',
    engine: 'cycles',
    samples: 16,
    seed: 20261206,
    width: 640,
    height: 360,
    fps: 30,
    framePattern: BLENDER_FRAME_PATTERN,
    frameCount: frames.length,
    durationFrames: frames.length,
    partial: false,
    totalBytes: frames.reduce((sum, frame) => sum + frame.bytes, 0),
    sequenceSha256: sequenceDigest(frames),
    keyFrames: {
      first: frames[0]?.file ?? null,
      middle: frames[Math.floor(frames.length / 2)]?.file ?? null,
      last: frames[frames.length - 1]?.file ?? null,
    },
    frames,
    elapsedSec: 1,
    secondsPerFrame: 0.5,
    renderedAt: '2026-12-06T00:00:00.000Z',
  };
}

describe('blender-job', () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = savedEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    savedEnv.clear();
  });

  it('builds a valid draft slide job with deterministic defaults', () => {
    const job = buildValidJob();

    expect(job.schemaVersion).toBe(BLENDER_JOB_SCHEMA_VERSION);
    expect(job.templateId).toBe('bear-slide');
    expect(job.assetSetVersion).toBe('bear-v1');
    expect(job.output).toMatchObject({
      width: 1280,
      height: 720,
      fps: 30,
      durationFrames: 120,
      format: 'png',
      bitDepth: 8,
      framePattern: BLENDER_FRAME_PATTERN,
      colorSpace: 'srgb',
    });
    expect(job.render).toMatchObject({ quality: 'draft', engine: 'cycles', samples: 16, seed: 20261206 });
    expect(job.action).toMatchObject({
      kind: 'slide',
      actorId: 'bear',
      propId: 'slide',
      startFrame: 1,
      endFrame: 90,
      // 声明面只有意图：模板参数由 worker 的注册表默认值兜底。
      params: {},
    });
    expect(validateBlenderJob(job).ok).toBe(true);
  });

  it('clamps duration and action ranges to the worker limits', () => {
    const short = buildValidJob({ durationFrames: 3 });
    expect(short.output.durationFrames).toBe(24);
    expect(short.action.endFrame).toBe(24);

    const long = buildValidJob({ durationFrames: 999, action: { ...slideAction, durationFrames: 999 } });
    expect(long.output.durationFrames).toBe(240);
    expect(long.action.endFrame).toBe(240);
  });

  it('caps render frames at the action duration instead of re-rendering static hold frames', () => {
    expect(resolveBlenderJobFrames(180, 90)).toBe(90);
    expect(resolveBlenderJobFrames(117, 96)).toBe(96);
    expect(resolveBlenderJobFrames(60, 90)).toBe(60);
    expect(resolveBlenderJobFrames(3, 90)).toBe(24);
    expect(resolveBlenderJobFrames(180, 500)).toBe(180);
    expect(resolveBlenderJobFrames(999, 999)).toBe(240);
    expect(resolveBlenderJobFrames(Number.NaN, 90)).toBe(90);
  });

  it('never sends template params, whatever the resolved action carries', () => {
    const job = buildValidJob({
      action: {
        ...slideAction,
        start: [-99, 99, 99] as any,
        end: [Number.NaN, 0, -99] as any,
      },
    });
    expect(job.action.kind).toBe('slide');
    expect(job.action.params).toEqual({});
    expect(validateBlenderJob(job).ok).toBe(true);
  });

  it('builds a dribble job without params', () => {
    const job = buildValidJob({
      jobId: 'job-dribble',
      action: dribbleAction,
    });

    expect(job.templateId).toBe('bear-dribble');
    expect(job.action.kind).toBe('dribble');
    expect(job.action.propId).toBe('ball');
    expect(job.action.params).toEqual({});
    expect(validateBlenderJob(job).ok).toBe(true);
  });

  it('honours render overrides from the environment', () => {
    process.env.BLENDER_RENDER_QUALITY = 'standard';
    process.env.BLENDER_RENDER_ENGINE = 'eevee';
    process.env.BLENDER_RENDER_SAMPLES = '8';
    process.env.BLENDER_RENDER_WIDTH = '640';
    process.env.BLENDER_RENDER_HEIGHT = '360';

    const job = buildValidJob();

    expect(job.render).toMatchObject({ quality: 'standard', engine: 'eevee', samples: 8 });
    expect(job.output).toMatchObject({ width: 640, height: 360 });
  });

  it('falls back to draft and ignores unknown engine values', () => {
    expect(resolveBlenderQuality('hero')).toBe('hero');
    expect(resolveBlenderQuality('unknown')).toBe('draft');
    expect(resolveBlenderQuality(undefined)).toBe('draft');
    expect(resolveBlenderSamples('draft')).toBe(16);
    expect(resolveBlenderOutputSize('draft')).toEqual({ width: 1280, height: 720 });
    process.env.BLENDER_RENDER_ENGINE = 'not-an-engine';
    expect(buildValidJob().render.engine).toBe('cycles');
  });

  it('rejects unknown fields and invalid output geometry', () => {
    const job = buildValidJob() as any;
    const withUnknown = { ...job, extra: true };
    expect(issuesOf(withUnknown)).toContain('job contains unknown fields');

    const odd = { ...job, output: { ...job.output, width: 641 } };
    expect(issuesOf(odd)).toContain('output width/height must be even');

    const wide = { ...job, output: { ...job.output, width: 1000 } };
    expect(issuesOf(wide)).toContain('output aspect ratio must be 16:9');
  });

  it('rejects unsafe job ids, unknown output fields and mismatched action templates', () => {
    const job = buildValidJob() as any;
    expect(issuesOf({ ...job, jobId: '../escape' })).toContain('jobId must be filename-safe');
    expect(issuesOf({ ...job, output: { ...job.output, extra: 1 } })).toContain(
      'output contains unknown fields',
    );
    expect(issuesOf({ ...job, templateId: 'bear-dribble' })).toContain(
      'action.kind must be dribble for bear-dribble',
    );
    expect(issuesOf({ ...job, action: { ...job.action, endFrame: 999 } })).toContain(
      'action frame range must fit output.durationFrames',
    );
  });

  it('rejects slide vectors outside the stage and too-short horizontal movement', () => {
    const job = buildValidJob() as any;
    const outside = {
      ...job,
      action: { ...job.action, params: { start: [9, 0.2, 0], end: [4.26, 0.3, 0] } },
    };
    expect(issuesOf(outside)).toContain('action.params.start[0] must be within [-2, 6]');

    const near = {
      ...job,
      action: { ...job.action, params: { start: [1, 1, 0], end: [1.5, 1, 0] } },
    };
    expect(issuesOf(near)).toContain(
      'action.params.start/end must be at least 1 apart on axis 0',
    );
  });

  it('rejects invalid dribble bounce values', () => {
    const job = buildValidJob({ action: dribbleAction, jobId: 'job-d' }) as any;
    const invalid = {
      ...job,
      action: {
        ...job.action,
        params: { bounce: { periodFrames: 2, height: 2 }, ballRestY: 1 },
      },
    };
    const issues = issuesOf(invalid);
    expect(issues).toContain('action.params.bounce.periodFrames must be an integer within [6, 48]');
    expect(issues).toContain('action.params.bounce.height must be within [0.2, 1]');
    expect(issues).toContain('action.params.ballRestY must be within [0.1, 0.45]');
  });

  it('builds a plant growth job with the plant-v1 asset set', () => {
    const job = buildBlenderJob({
      jobId: 'plant-1',
      sceneId: 'scene-2',
      action: growAction,
      durationFrames: 120,
    });

    expect(job.templateId).toBe('plant-growth');
    expect(job.assetSetVersion).toBe('plant-v1');
    expect(job.action).toMatchObject({
      kind: 'grow',
      actorId: 'plant',
      propId: 'pot',
      startFrame: 1,
      endFrame: 120,
      params: {},
    });
    expect(validateBlenderJob(job).ok).toBe(true);
  });

  it('rejects a grow action paired with bear assets or malformed bloom', () => {
    const job = buildBlenderJob({
      jobId: 'plant-3',
      sceneId: 'scene-2',
      action: growAction,
      durationFrames: 120,
    });
    expect(issuesOf({ ...job, assetSetVersion: 'bear-v1' })).toContain(
      'assetSetVersion must be plant-v1 for plant-growth',
    );
    expect(
      issuesOf({
        ...job,
        action: { ...job.action, actorId: 'bear' },
      }),
    ).toContain('action.actorId must be plant for plant-growth');
    expect(
      issuesOf({
        ...job,
        action: { ...job.action, params: { bloom: 'yes' } },
      }),
    ).toContain('action.params.bloom must be a boolean');
  });

  it('builds a magnet job without params', () => {
    const job = buildBlenderJob({
      jobId: 'magnet-1',
      sceneId: 'scene-4',
      action: attractAction,
      durationFrames: 96,
    });

    expect(job.templateId).toBe('magnet-attract');
    expect(job.assetSetVersion).toBe('magnet-v1');
    expect(job.action).toMatchObject({
      kind: 'attract',
      actorId: 'magnet',
      propId: 'magnet',
      startFrame: 1,
      endFrame: 96,
      // objects / distance / staggerFrames 在注册表里都有默认值：不发参数就是让
      // worker 用默认值，而不是后端自己编一组数。
      params: {},
    });
    expect(validateBlenderJob(job).ok).toBe(true);
  });

  it('throws instead of silently picking a template for an unregistered action', () => {
    expect(() =>
      buildBlenderJob({
        jobId: 'unknown-1',
        sceneId: 'scene-1',
        action: { ...slideAction, actorId: 'rabbit' },
        durationFrames: 120,
      }),
    ).toThrow('no Blender template for actor "rabbit" motion "slide"');
  });

  it('throws a validation error instead of building an invalid job', () => {
    expect(() =>
      buildBlenderJob({
        jobId: 'bad id!',
        sceneId: 'scene-1',
        action: slideAction,
        durationFrames: 120,
      }),
    ).toThrow(BlenderJobValidationError);
  });

  it('includes every cache dimension that changes rendered output', () => {
    const seed = blenderCacheSeed({
      templateIds: ['bear-slide'],
      workerVersion: 'worker-1',
      blenderVersion: '5.3.0',
    });
    expect(seed).toMatchObject({
      schemaVersion: BLENDER_JOB_SCHEMA_VERSION,
      pipelineVersion: BLENDER_PIPELINE_VERSION,
      composition: 'TopicVideo',
      assetSetVersions: ['bear-v1'],
      templateIds: ['bear-slide'],
      quality: 'draft',
      engine: 'cycles',
      samples: 16,
      width: 1280,
      height: 720,
      fps: 30,
      colorSpace: 'srgb',
      framePattern: BLENDER_FRAME_PATTERN,
      maxScenes: 2,
      workerVersion: 'worker-1',
      blenderVersion: '5.3.0',
    });

    process.env.BLENDER_RENDER_WIDTH = '640';
    process.env.BLENDER_RENDER_HEIGHT = '360';
    process.env.BLENDER_RENDER_SAMPLES = '8';
    process.env.BLENDER_RENDER_ENGINE = 'eevee';
    process.env.BLENDER_MAX_SCENES = '1';
    process.env.BLENDER_WORKER_BLENDER_VERSION = '5.3.1';
    const overridden = blenderCacheSeed({ templateIds: ['bear-dribble'] });
    expect(overridden).toMatchObject({
      templateIds: ['bear-dribble'],
      assetSetVersions: ['bear-v1'],
      engine: 'eevee',
      samples: 8,
      width: 640,
      height: 360,
      maxScenes: 1,
      workerVersion: 'unset',
      blenderVersion: '5.3.1',
    });
  });

  it('keeps unregistered cache template ids distinguishable in the seed', () => {
    const seed = blenderCacheSeed({ templateIds: ['bear-slide', 'unknown-motion:jump'] });
    expect(seed).toMatchObject({
      templateIds: ['bear-slide', 'unknown-motion:jump'],
      assetSetVersions: ['bear-v1', 'unknown:unknown-motion:jump'],
    });
  });

  describe('artifact verification', () => {
    let framesDir: string;
    let manifest: BlenderManifest;

    beforeAll(async () => {
      framesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blender-artifact-'));
      const contents = ['frame-one', 'frame-two'];
      const frames = [];
      for (let index = 0; index < contents.length; index += 1) {
        const file = `frame-${String(index + 1).padStart(4, '0')}.png`;
        const filePath = path.join(framesDir, file);
        await fs.writeFile(filePath, contents[index]);
        const stat = await fs.stat(filePath);
        frames.push({
          frame: index + 1,
          file,
          bytes: stat.size,
          sha256: await sha256File(filePath),
        });
      }
      manifest = baseManifest(frames);
    });

    afterAll(async () => {
      await fs.rm(framesDir, { recursive: true, force: true });
    });

    const expected = () => ({
      jobId: 'job-verify',
      templateId: 'bear-slide' as const,
      assetSetVersion: 'bear-v1',
      width: 640,
      height: 360,
      durationFrames: 2,
      samples: 16,
      seed: 20261206,
    });

    it('accepts a complete manifest and rejects tampering', async () => {
      await expect(
        verifyBlenderArtifact(manifest, { framesDir, expected: expected() }),
      ).resolves.toBe(manifest);

      await expect(
        verifyBlenderArtifact(
          { ...manifest, partial: true },
          { framesDir, expected: expected() },
        ),
      ).rejects.toThrow('refusing to compose a partial render');

      await expect(
        verifyBlenderArtifact(
          { ...manifest, jobId: 'other' },
          { framesDir, expected: expected() },
        ),
      ).rejects.toThrow('manifest jobId other != job-verify');

      await expect(
        verifyBlenderArtifact(
          { ...manifest, totalBytes: manifest.totalBytes + 1 },
          { framesDir, expected: expected() },
        ),
      ).rejects.toThrow('manifest totalBytes mismatch');
    });

    it('rejects missing, resized and rehashed frames', async () => {
      const secondPath = path.join(framesDir, 'frame-0002.png');
      const original = await fs.readFile(secondPath, 'utf8');

      await fs.unlink(secondPath);
      await expect(
        verifyBlenderArtifact(manifest, { framesDir, expected: expected() }),
      ).rejects.toThrow('missing frame: frame-0002.png');

      await fs.writeFile(secondPath, 'frame-Xwo');
      await expect(
        verifyBlenderArtifact(manifest, {
          framesDir,
          expected: expected(),
          verifyHashes: false,
        }),
      ).resolves.toBe(manifest);
      await expect(
        verifyBlenderArtifact(manifest, { framesDir, expected: expected() }),
      ).rejects.toThrow('frame hash mismatch: frame-0002.png');

      await fs.writeFile(secondPath, original);
    });

    it('hashes files and sequences deterministically', async () => {
      const first = path.join(framesDir, 'frame-0001.png');
      const expectedHash = createHash('sha256').update('frame-one').digest('hex');
      await expect(sha256File(first)).resolves.toBe(expectedHash);
      expect(sequenceDigest(manifest.frames)).toBe(manifest.sequenceSha256);
      expect(
        sequenceDigest([
          { ...manifest.frames[1], sha256: 'a' },
          { ...manifest.frames[0], sha256: 'b' },
        ]),
      ).not.toBe(manifest.sequenceSha256);
    });
  });
});
