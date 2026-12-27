import http from 'http';
import { promises as fs } from 'fs';
import * as path from 'path';
import { randomUUID, timingSafeEqual } from 'crypto';
import { JOB_ID_PATTERN, renderJobSchema, formatIssues, type RenderJob } from './job-schema';
import { TEMPLATES, WORKER_ROOT } from './registry';
import { runProcess, ProcessCancelledError } from './runner';
import {
  encodePreview,
  probePreview,
  sha256File,
  verifyBlenderManifest,
  writeJsonAtomic,
  type BlenderManifest,
  type PreviewInfo,
} from './artifacts';

export const WORKER_VERSION = '1';

const BLENDER_SCRIPT = path.join(WORKER_ROOT, 'blender', 'render_scene.py');
const VALIDATOR = path.join(WORKER_ROOT, 'blender', 'validate_scene.py');
const TEMPLATES_DIR = path.join(WORKER_ROOT, 'templates');

const HOST = (process.env.BLENDER_WORKER_HOST || '127.0.0.1').trim();
const PORT = Number(process.env.BLENDER_WORKER_PORT || 3103);
const TOKEN = (process.env.BLENDER_WORKER_TOKEN || '').trim();
const ARTIFACT_ROOT = (process.env.BLENDER_WORKER_ARTIFACT_ROOT || '').trim();
const BLENDER = (process.env.BLENDER_BIN || 'blender').trim();
const PYTHON = (process.env.BLENDER_WORKER_PYTHON || 'python3').trim();
const FFMPEG = (process.env.BLENDER_WORKER_FFMPEG || 'ffmpeg').trim();
const FFPROBE = (process.env.BLENDER_WORKER_FFPROBE || 'ffprobe').trim();
const JOB_TIMEOUT_MS = Number(process.env.BLENDER_WORKER_TIMEOUT_MS || 10_800_000);
const MAX_QUEUE = Number(process.env.BLENDER_WORKER_MAX_QUEUE || 2);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_FRAME_BYTES = Number(process.env.BLENDER_WORKER_MAX_FRAME_BYTES || 3 * 1024 * 1024 * 1024);
const MIN_FREE_BYTES = Number(process.env.BLENDER_WORKER_MIN_FREE_MB || 2048) * 1024 * 1024;
const THREADS = Number(process.env.BLENDER_WORKER_THREADS || 0);
const VERIFY_HASHES = (process.env.BLENDER_WORKER_VERIFY_HASHES || '1') !== '0';
const ALLOW_ANY_BLENDER = (process.env.BLENDER_WORKER_ALLOW_ANY_BLENDER || '0') === '1';
const SUPPORTED_BLENDER_VERSIONS = (process.env.BLENDER_WORKER_SUPPORTED_VERSIONS || '5.3.')
  .split(',')
  .map((prefix) => prefix.trim())
  .filter(Boolean);
const KEEP_FAILED_WORKDIRS = Number(process.env.BLENDER_WORKER_KEEP_FAILED || 5);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

type PublishedResult = {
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
  previewInfo: Omit<PreviewInfo, 'file' | 'bytes' | 'sha256'> & { bytes: number; sha256: string };
};

type Progress = { frame: number; total: number; status: string; elapsedSec?: number };

type JobRecord = {
  id: string;
  status: JobStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: PublishedResult;
  error?: string;
  progressFile: string;
  staging: string;
  abort: AbortController;
  run: (signal: AbortSignal) => Promise<PublishedResult>;
};

const jobs = new Map<string, JobRecord>();
const queue: JobRecord[] = [];
const liveStaging = new Set<string>();
let running: JobRecord | null = null;
let blenderVersion = '';

function tail(text: string, limit = 1800): string {
  const trimmed = (text || '').trim();
  return trimmed.length > limit ? trimmed.slice(trimmed.length - limit) : trimmed;
}

function authorized(req: http.IncomingMessage): boolean {
  const header = String(req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const given = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(TOKEN, 'utf8');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'request body too large');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'request body is not valid JSON');
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readProgress(file: string): Promise<Progress | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Progress;
    if (typeof parsed.frame !== 'number' || typeof parsed.total !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

async function describe(job: JobRecord): Promise<Record<string, unknown>> {
  const progress = job.status === 'running' || job.status === 'queued' ? await readProgress(job.progressFile) : null;
  return {
    jobId: job.id,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    progress,
    result: job.result,
    error: job.error,
  };
}

async function freeBytes(dir: string): Promise<number> {
  const stat = await fs.statfs(dir);
  return Number(stat.bavail) * Number(stat.bsize);
}async function createStaging(jobId: string): Promise<string> {
  const base = path.join(ARTIFACT_ROOT, '.staging');
  await fs.mkdir(base, { recursive: true });
  const staging = path.join(base, `${jobId}-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(staging, { recursive: true });
  liveStaging.add(staging);
  return staging;
}

async function pruneFailedStaging(): Promise<void> {
  const base = path.join(ARTIFACT_ROOT, '.staging');
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  const finished: Array<{ dir: string; mtime: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(base, entry.name);
    if (liveStaging.has(dir)) continue;
    const stat = await fs.stat(dir).catch(() => null);
    if (stat) finished.push({ dir, mtime: stat.mtimeMs });
  }
  finished.sort((a, b) => b.mtime - a.mtime);
  for (const stale of finished.slice(Math.max(0, KEEP_FAILED_WORKDIRS))) {
    await fs.rm(stale.dir, { recursive: true, force: true }).catch(() => {});
  }
}

function enqueue(job: JobRecord): void {
  if (running && queue.length >= MAX_QUEUE) {
    throw new HttpError(429, 'worker queue is full');
  }
  jobs.set(job.id, job);
  queue.push(job);
  void pump();
}

async function pump(): Promise<void> {
  if (running) return;
  const job = queue.shift();
  if (!job) return;
  running = job;
  job.status = 'running';
  job.startedAt = Date.now();
  try {
    job.result = await job.run(job.abort.signal);
    job.status = 'succeeded';
  } catch (error) {
    if (job.abort.signal.aborted || error instanceof ProcessCancelledError) {
      job.status = 'cancelled';
      job.error = 'cancelled';
      await fs.rm(job.staging, { recursive: true, force: true }).catch(() => {});
    } else {
      job.status = 'failed';
      job.error = error instanceof Error ? tail(error.message) : tail(String(error));
      liveStaging.delete(job.staging);
      await pruneFailedStaging();
    }
  } finally {
    job.finishedAt = Date.now();
    running = null;
    void pump();
  }
}

function cancelJob(job: JobRecord): void {
  if (job.status === 'queued') {
    const index = queue.indexOf(job);
    if (index >= 0) queue.splice(index, 1);
    job.status = 'cancelled';
    job.error = 'cancelled';
    job.finishedAt = Date.now();
    void fs.rm(job.staging, { recursive: true, force: true }).catch(() => {});
    return;
  }
  if (job.status === 'running') {
    job.abort.abort(new Error('cancelled by client'));
  }
}

async function publishedResult(jobId: string): Promise<PublishedResult | null> {
  const manifestPath = path.join(ARTIFACT_ROOT, jobId, 'manifest.json');
  try {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as BlenderManifest & {
      preview: { file: string; bytes: number; sha256: string; codec: string; width: number; height: number; pixFmt: string; frames: number; durationSec: number };
    };
    return {
      jobId,
      templateId: manifest.templateId,
      blenderVersion: manifest.blenderVersion,
      width: manifest.width,
      height: manifest.height,
      fps: manifest.fps,
      frameCount: manifest.frameCount,
      durationFrames: manifest.durationFrames,
      totalBytes: manifest.totalBytes,
      sequenceSha256: manifest.sequenceSha256,
      keyFrames: manifest.keyFrames,
      elapsedSec: manifest.elapsedSec,
      manifest: `${jobId}/manifest.json`,
      framesDir: `${jobId}/frames`,
      preview: `${jobId}/${manifest.preview.file}`,
      previewInfo: {
        bytes: manifest.preview.bytes,
        sha256: manifest.preview.sha256,
        codec: manifest.preview.codec,
        width: manifest.preview.width,
        height: manifest.preview.height,
        pixFmt: manifest.preview.pixFmt,
        frames: manifest.preview.frames,
        durationSec: manifest.preview.durationSec,
      },
    };
  } catch {
    return null;
  }
}

async function startJob(job: RenderJob): Promise<JobRecord> {
  const finalDir = path.join(ARTIFACT_ROOT, job.jobId);
  if (await publishedResult(job.jobId)) throw new HttpError(409, `job already published: ${job.jobId}`);
  if (await fs.stat(finalDir).catch(() => null)) throw new HttpError(409, `artifact directory already exists: ${job.jobId}`);

  const template = TEMPLATES.get(job.templateId);
  if (!template) throw new HttpError(400, `unknown template: ${job.templateId}`);
  const templatePath = path.join(TEMPLATES_DIR, template.blend);
  await fs.access(templatePath).catch(() => {
    throw new HttpError(400, `template not installed: ${job.templateId}`);
  });
  if ((await freeBytes(ARTIFACT_ROOT)) < MIN_FREE_BYTES) {
    throw new HttpError(507, 'insufficient free disk space');
  }

  const staging = await createStaging(job.jobId);
  const progressFile = path.join(staging, 'frames', '_progress.json');
  const jobFile = path.join(staging, 'job.json');
  await fs.writeFile(jobFile, JSON.stringify(job, null, 2), 'utf8');
  const jobSha256 = await sha256File(jobFile);
  const templateSha256 = await sha256File(templatePath);

  const validated = await runProcess(PYTHON, [VALIDATOR, jobFile, '--templates-dir', TEMPLATES_DIR], {
    cwd: WORKER_ROOT,
    timeoutMs: 60_000,
    maxOutputBytes: 64 * 1024,
  });
  if (validated.code !== 0) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    liveStaging.delete(staging);
    throw new HttpError(400, `job rejected by validator: ${tail(validated.stderr || validated.stdout)}`);
  }

  const record: JobRecord = {
    id: job.jobId,
    status: 'queued',
    createdAt: Date.now(),
    progressFile,
    staging,
    abort: new AbortController(),
    run: async (signal) => {
      const framesDir = path.join(staging, 'frames');
      const args = [
        '-b',
        '--factory-startup',
        '--disable-autoexec',
        '-noaudio',
        templatePath,
        '-P',
        BLENDER_SCRIPT,
        '--',
        '--job',
        jobFile,
        '--output-dir',
        framesDir,
        '--templates-dir',
        TEMPLATES_DIR,
        '--progress',
        progressFile,
      ];
      if (THREADS > 0) args.splice(1, 0, '-t', String(THREADS));

      const render = await runProcess(BLENDER, args, {
        cwd: WORKER_ROOT,
        signal,
        timeoutMs: JOB_TIMEOUT_MS,
        maxOutputBytes: 1024 * 1024,
      });
      if (render.code !== 0) {
        throw new Error(`blender exited with ${render.code}: ${tail(render.stderr || render.stdout)}`);
      }

      const manifest = await verifyBlenderManifest(
        framesDir,
        {
          jobId: job.jobId,
          templateId: job.templateId,
          assetSetVersion: job.assetSetVersion,
          width: job.output.width,
          height: job.output.height,
          durationFrames: job.output.durationFrames,
          samples: job.render.samples,
          seed: job.render.seed,
        },
        VERIFY_HASHES,
      );
      if (manifest.totalBytes > MAX_FRAME_BYTES) {
        throw new Error(`frame sequence is ${manifest.totalBytes} bytes, above the ${MAX_FRAME_BYTES} byte job quota`);
      }

      const previewFile = path.join(staging, 'preview.mp4');
      await fs.rm(path.join(framesDir, '_progress.json'), { force: true });
      await encodePreview(framesDir, previewFile, job.output.durationFrames, FFMPEG, signal);
      const previewInfo = await probePreview(
        previewFile,
        FFPROBE,
        { width: job.output.width, height: job.output.height, frames: job.output.durationFrames },
        signal,
      );
      const previewBytes = (await fs.stat(previewFile)).size;
      const previewSha256 = await sha256File(previewFile);

      const publishedManifest = {
        ...manifest,
        workerVersion: WORKER_VERSION,
        jobSha256,
        templateSha256,
        preview: {
          file: 'preview.mp4',
          bytes: previewBytes,
          sha256: previewSha256,
          ...previewInfo,
        },
        artifacts: {
          framesDir: 'frames',
          preview: 'preview.mp4',
          manifest: 'manifest.json',
        },
        publishedAt: new Date().toISOString(),
      };
      await writeJsonAtomic(path.join(staging, 'manifest.json'), publishedManifest);

      await fs.rename(staging, finalDir).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
        const trash = path.join(ARTIFACT_ROOT, '.trash', `${job.jobId}-${randomUUID().slice(0, 8)}`);
        await fs.mkdir(path.dirname(trash), { recursive: true });
        await fs.rename(finalDir, trash);
        await fs.rename(staging, finalDir);
        await fs.rm(trash, { recursive: true, force: true }).catch(() => {});
      });
      liveStaging.delete(staging);

      return {
        jobId: job.jobId,
        templateId: job.templateId,
        blenderVersion: manifest.blenderVersion,
        width: manifest.width,
        height: manifest.height,
        fps: manifest.fps,
        frameCount: manifest.frameCount,
        durationFrames: manifest.durationFrames,
        totalBytes: manifest.totalBytes,
        sequenceSha256: manifest.sequenceSha256,
        keyFrames: manifest.keyFrames,
        elapsedSec: manifest.elapsedSec,
        manifest: `${job.jobId}/manifest.json`,
        framesDir: `${job.jobId}/frames`,
        preview: `${job.jobId}/preview.mp4`,
        previewInfo: {
          bytes: previewBytes,
          sha256: previewSha256,
          ...previewInfo,
        },
      };
    },
  };
  return record;
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const segments = url.pathname.split('/').filter(Boolean);
  const method = (req.method || 'GET').toUpperCase();

  if (segments[0] !== 'v1') throw new HttpError(404, 'not found');
  if (!authorized(req)) throw new HttpError(401, 'unauthorized');

  if (segments[1] === 'health' && segments.length === 2 && method === 'GET') {
    sendJson(res, 200, {
      status: 'ok',
      version: WORKER_VERSION,
      blenderVersion,
      queue: queue.length,
      running: running?.id ?? null,
      artifactRoot: path.resolve(ARTIFACT_ROOT),
      verifyHashes: VERIFY_HASHES,
    });
    return;
  }

  if (segments[1] !== 'render-jobs') throw new HttpError(404, 'not found');

  if (segments.length === 2 && method === 'POST') {
    const body = await readJsonBody(req);
    const parsed = renderJobSchema.safeParse(body);
    if (!parsed.success) throw new HttpError(400, `invalid job: ${formatIssues(parsed.error)}`);
    const jobId = parsed.data.jobId;
    const existing = jobs.get(jobId);
    if (existing) throw new HttpError(409, `job already exists: ${jobId} (${existing.status})`);
    const record = await startJob(parsed.data);
    try {
      enqueue(record);
    } catch (error) {
      await fs.rm(record.staging, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    sendJson(res, 202, await describe(record));
    return;
  }

  if (segments.length === 3 && (method === 'GET' || method === 'DELETE')) {
    const id = segments[2];
    if (!JOB_ID_PATTERN.test(id)) throw new HttpError(400, 'invalid job id');
    const job = jobs.get(id);
    if (method === 'GET') {
      if (job) {
        sendJson(res, 200, await describe(job));
        return;
      }
      const published = await publishedResult(id);
      if (!published) throw new HttpError(404, 'job not found');
      sendJson(res, 200, {
        jobId: id,
        status: 'succeeded',
        createdAt: null,
        startedAt: null,
        finishedAt: null,
        progress: null,
        result: published,
        error: null,
      });
      return;
    }
    if (!job) throw new HttpError(404, 'job not found');
    if (job.status === 'succeeded') throw new HttpError(409, 'job already succeeded');
    cancelJob(job);
    sendJson(res, 200, await describe(job));
    return;
  }

  throw new HttpError(404, 'not found');
}

async function verifyToolchain(): Promise<void> {
  if (!TOKEN || TOKEN.length < 16) {
    throw new Error('BLENDER_WORKER_TOKEN is required and must be at least 16 characters');
  }
  if (!ARTIFACT_ROOT) throw new Error('BLENDER_WORKER_ARTIFACT_ROOT is required');
  if (!Number.isFinite(PORT) || PORT < 1 || PORT > 65535) throw new Error(`invalid BLENDER_WORKER_PORT: ${PORT}`);

  const root = path.resolve(ARTIFACT_ROOT);
  await fs.mkdir(root, { recursive: true });
  await fs.realpath(root);
  await fs.mkdir(path.join(root, '.staging'), { recursive: true });

  for (const file of [BLENDER_SCRIPT, VALIDATOR]) {
    await fs.access(file).catch(() => {
      throw new Error(`missing worker script: ${file}`);
    });
  }
  for (const template of TEMPLATES.values()) {
    await fs.access(path.join(TEMPLATES_DIR, template.blend)).catch(() => {
      throw new Error(`missing template for ${template.id}: ${path.join(TEMPLATES_DIR, template.blend)}`);
    });
  }

  const blender = await runProcess(BLENDER, ['--version'], { timeoutMs: 60_000, maxOutputBytes: 64 * 1024 });
  if (blender.code !== 0) throw new Error(`Blender not usable (${BLENDER}): ${tail(blender.stderr || blender.stdout)}`);
  const firstLine = (blender.stdout || blender.stderr).split('\n')[0].trim();
  const version = /^Blender\s+(\d+\.\d+\.\d+)/.exec(firstLine);
  if (!version) throw new Error(`cannot parse Blender version from: ${firstLine}`);
  blenderVersion = version[1];
  if (!ALLOW_ANY_BLENDER && !SUPPORTED_BLENDER_VERSIONS.some((prefix) => blenderVersion.startsWith(prefix))) {
    throw new Error(
      `Blender ${SUPPORTED_BLENDER_VERSIONS.join(' / ')}x is required (found ${blenderVersion}); ` +
        'set BLENDER_WORKER_SUPPORTED_VERSIONS or BLENDER_WORKER_ALLOW_ANY_BLENDER=1 to override',
    );
  }

  const ffmpeg = await runProcess(FFMPEG, ['-version'], { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
  if (ffmpeg.code !== 0) throw new Error(`ffmpeg not usable (${FFMPEG}): ${tail(ffmpeg.stderr)}`);
  const ffprobe = await runProcess(FFPROBE, ['-version'], { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
  if (ffprobe.code !== 0) throw new Error(`ffprobe not usable (${FFPROBE}): ${tail(ffprobe.stderr)}`);

  const python = await runProcess(PYTHON, ['-c', 'import sys; print(sys.version)'], {
    timeoutMs: 30_000,
    maxOutputBytes: 16 * 1024,
  });
  if (python.code !== 0) throw new Error(`python not usable (${PYTHON}): ${tail(python.stderr)}`);
}

async function main(): Promise<void> {
  await verifyToolchain();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      const status = error instanceof HttpError ? error.status : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.end();
    });
  });
  server.listen(PORT, HOST, () => {
    process.stdout.write(
      `blender-worker ${WORKER_VERSION} listening on http://${HOST}:${PORT} (artifact root ${path.resolve(ARTIFACT_ROOT)}, Blender ${blenderVersion})\n`,
    );
  });
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`blender-worker failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}

export { verifyToolchain, handle };
