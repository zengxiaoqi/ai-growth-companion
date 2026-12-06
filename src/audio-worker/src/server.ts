import http from 'http';
import { promises as fs } from 'fs';
import * as path from 'path';
import { randomUUID, timingSafeEqual } from 'crypto';
import { audioJobSchema, asrJobSchema, type AudioJob, type AsrJob } from './job-schema';
import { resolveUnderRoot } from './paths';
import { runProcess, ProcessCancelledError } from './runner';
import { readMasterTarget, type MasterTarget } from './mastering';

export const WORKER_VERSION = '1';

const WORKER_ROOT = path.resolve(__dirname, '..');
const BUILD_MIX = path.join(WORKER_ROOT, 'audio', 'build_mix.py');
const ASR_LINES = path.join(WORKER_ROOT, 'audio', 'asr_lines.py');
const MUX_SCRIPT = path.join(WORKER_ROOT, 'vendor', 'lemo-opuscar', 'render', 'mux.sh');

const HOST = (process.env.AUDIO_WORKER_HOST || '127.0.0.1').trim();
const PORT = Number(process.env.AUDIO_WORKER_PORT || 3102);
const TOKEN = (process.env.AUDIO_WORKER_TOKEN || '').trim();
const ARTIFACT_ROOT = (process.env.AUDIO_WORKER_ARTIFACT_ROOT || '').trim();
const PYTHON =
  (process.env.AUDIO_WORKER_PYTHON || '').trim() ||
  path.join(WORKER_ROOT, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', 'python');
const FFMPEG = (process.env.AUDIO_WORKER_FFMPEG || 'ffmpeg').trim();
const FFPROBE = (process.env.AUDIO_WORKER_FFPROBE || 'ffprobe').trim();
const SH = (process.env.AUDIO_WORKER_SH || 'sh').trim();
const AUDIO_TIMEOUT_MS = Number(process.env.AUDIO_WORKER_TIMEOUT_MS || 900000);
const ASR_TIMEOUT_MS = Number(process.env.AUDIO_WORKER_ASR_TIMEOUT_MS || 1800000);
const ASR_MODEL = (process.env.AUDIO_WORKER_ASR_MODEL || '').trim();
const MAX_QUEUE = Number(process.env.AUDIO_WORKER_MAX_QUEUE || 4);
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** 失败 job 的工作目录保留多少份：失败证据（job.json / result.json / 中间产物）是定位根因的唯一现场。 */
const KEEP_FAILED_WORKDIRS = Number(process.env.AUDIO_WORKER_KEEP_FAILED || 5);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

type JobKind = 'audio' | 'asr';
type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

type JobRecord = {
  id: string;
  kind: JobKind;
  status: JobStatus;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  result?: unknown;
  error?: string;
  abort: AbortController;
  workdir: string;
  run: (signal: AbortSignal) => Promise<unknown>;
  timeoutMs: number;
};

const jobs = new Map<string, JobRecord>();
const queue: JobRecord[] = [];
const liveWorkdirs = new Set<string>();
let running: JobRecord | null = null;
let masterTarget: MasterTarget | null = null;

function tail(text: string, limit = 1500): string {
  const trimmed = (text || '').trim();
  return trimmed.length > limit ? trimmed.slice(trimmed.length - limit) : trimmed;
}

function toolEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (path.isAbsolute(FFMPEG)) {
    const dir = path.dirname(FFMPEG);
    const separator = process.platform === 'win32' ? ';' : ':';
    env.PATH = `${dir}${separator}${env.PATH || ''}`;
  }
  env.AUDIO_WORKER_FFMPEG = FFMPEG;
  env.AUDIO_WORKER_FFPROBE = FFPROBE;
  return env;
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

function describe(job: JobRecord): Record<string, unknown> {
  return {
    jobId: job.id,
    kind: job.kind,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    result: job.result,
    error: job.error,
    ...(job.status === 'failed'
      ? { workdir: path.relative(ARTIFACT_ROOT, job.workdir).split(path.sep).join('/') }
      : {}),
  };
}

async function createWorkdir(jobId: string): Promise<string> {
  const base = path.join(ARTIFACT_ROOT, '.jobs');
  await fs.mkdir(base, { recursive: true });
  const workdir = path.join(base, `${jobId}-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(workdir, { recursive: true });
  liveWorkdirs.add(workdir);
  return workdir;
}

async function dropWorkdir(workdir: string): Promise<void> {
  liveWorkdirs.delete(workdir);
  await fs.rm(workdir, { recursive: true, force: true }).catch(() => {});
}

/** 失败现场要留得住，但磁盘不能无限长：只保留最近 KEEP_FAILED_WORKDIRS 份已结束 job 的目录。 */
async function pruneFailedWorkdirs(): Promise<void> {
  const base = path.join(ARTIFACT_ROOT, '.jobs');
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  const finished: Array<{ dir: string; mtime: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(base, entry.name);
    if (liveWorkdirs.has(dir)) continue;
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
    await dropWorkdir(job.workdir);
  } catch (error) {
    if (job.abort.signal.aborted || error instanceof ProcessCancelledError) {
      job.status = 'cancelled';
      job.error = 'cancelled';
      await dropWorkdir(job.workdir);
    } else {
      job.status = 'failed';
      job.error = error instanceof Error ? tail(error.message) : tail(String(error));
      // 失败现场必须留住：job.json / result.json / 中间产物是定位根因的唯一证据。
      liveWorkdirs.delete(job.workdir);
      await pruneFailedWorkdirs();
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
    void dropWorkdir(job.workdir);
    return;
  }
  if (job.status === 'running') {
    job.abort.abort(new Error('cancelled by client'));
  }
}

async function safeResolve(rel: string): Promise<string> {
  try {
    return await resolveUnderRoot(ARTIFACT_ROOT, rel);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : String(error));
  }
}

async function runPython(
  script: string,
  args: string[],
  resultFile: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<unknown> {
  const result = await runProcess(PYTHON, [script, ...args], {
    cwd: WORKER_ROOT,
    env: toolEnv(),
    signal,
    timeoutMs,
  });
  if (result.code !== 0) {
    throw new Error(
      `${path.basename(script)} exited with ${result.code}: ${tail(result.stderr || result.stdout)}`,
    );
  }
  const text = await fs.readFile(resultFile, 'utf8');
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `${path.basename(script)} wrote a result that is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      } — tail: ${tail(text, 400)}`,
    );
  }
}

async function startAudioJob(job: AudioJob): Promise<JobRecord> {
  const video = await safeResolve(job.video.path);
  const output = await safeResolve(job.output.path);
  if (video === output) throw new HttpError(400, 'output path must differ from the input video');
  await fs.access(video).catch(() => {
    throw new HttpError(400, `video not found: ${job.video.path}`);
  });
  await fs.mkdir(path.dirname(output), { recursive: true });

  const workdir = await createWorkdir(job.jobId);
  const record: JobRecord = {
    id: job.jobId,
    kind: 'audio',
    status: 'queued',
    createdAt: Date.now(),
    abort: new AbortController(),
    workdir,
    timeoutMs: AUDIO_TIMEOUT_MS,
    run: async (signal) => {
      const jobFile = path.join(workdir, 'job.json');
      const resultFile = path.join(workdir, 'result.json');
      const resolved = { ...job, video: { path: video }, output: { path: output } };
      await fs.writeFile(jobFile, JSON.stringify(resolved), 'utf8');
      return runPython(
        BUILD_MIX,
        [
          '--job',
          jobFile,
          '--result',
          resultFile,
          '--workdir',
          workdir,
          '--mux',
          MUX_SCRIPT,
          '--ffmpeg',
          FFMPEG,
          '--ffprobe',
          FFPROBE,
          '--sh',
          SH,
          '--master-target',
          JSON.stringify(masterTarget),
        ],
        resultFile,
        signal,
        AUDIO_TIMEOUT_MS,
      );
    },
  };
  return record;
}

async function startAsrJob(job: AsrJob): Promise<JobRecord> {
  const lines: Array<{
    id: string;
    text: string;
    path: string;
    startSec?: number;
    durationSec?: number;
  }> = [];
  for (const line of job.lines) {
    const absolute = await safeResolve(line.path);
    await fs.access(absolute).catch(() => {
      throw new HttpError(400, `narration file not found: ${line.path}`);
    });
    lines.push({
      id: line.id,
      text: line.text,
      path: absolute,
      ...(line.startSec === undefined ? {} : { startSec: line.startSec }),
      ...(line.durationSec === undefined ? {} : { durationSec: line.durationSec }),
    });
  }

  const workdir = await createWorkdir(job.jobId);
  const record: JobRecord = {
    id: job.jobId,
    kind: 'asr',
    status: 'queued',
    createdAt: Date.now(),
    abort: new AbortController(),
    workdir,
    timeoutMs: ASR_TIMEOUT_MS,
    run: async (signal) => {
      const jobFile = path.join(workdir, 'job.json');
      const resultFile = path.join(workdir, 'result.json');
      const model = job.model || ASR_MODEL || undefined;
      const resolved = { ...job, model, lines };
      await fs.writeFile(jobFile, JSON.stringify(resolved), 'utf8');
      return runPython(
        ASR_LINES,
        [
          '--job',
          jobFile,
          '--result',
          resultFile,
          '--workdir',
          workdir,
          '--asr-check',
          path.join(WORKER_ROOT, 'vendor', 'lemo-opuscar', 'tts', 'asr_check.py'),
          '--ffmpeg',
          FFMPEG,
          '--python',
          PYTHON,
        ],
        resultFile,
        signal,
        ASR_TIMEOUT_MS,
      );
    },
  };
  return record;
}

const JOB_ID = /^[A-Za-z0-9._-]+$/;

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
      masterTarget,
      queue: queue.length,
      running: running?.id ?? null,
    });
    return;
  }

  const isAudio = segments[1] === 'audio-jobs';
  const isAsr = segments[1] === 'asr-checks';
  if (!isAudio && !isAsr) throw new HttpError(404, 'not found');

  if (segments.length === 2 && method === 'POST') {
    const body = await readJsonBody(req);
    const parsed = (isAudio ? audioJobSchema : asrJobSchema).safeParse(body);
    if (!parsed.success) {
      throw new HttpError(400, `invalid job: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    const jobId = (parsed.data as { jobId: string }).jobId;
    if (jobs.has(jobId)) throw new HttpError(409, `job already exists: ${jobId}`);
    const record = isAudio
      ? await startAudioJob(parsed.data as AudioJob)
      : await startAsrJob(parsed.data as AsrJob);
    try {
      enqueue(record);
    } catch (error) {
      await dropWorkdir(record.workdir);
      throw error;
    }
    sendJson(res, 202, describe(record));
    return;
  }

  if (segments.length === 3 && (method === 'GET' || method === 'DELETE')) {
    const id = segments[2];
    if (!JOB_ID.test(id)) throw new HttpError(400, 'invalid job id');
    const job = jobs.get(id);
    if (!job || job.kind !== (isAudio ? 'audio' : 'asr')) throw new HttpError(404, 'job not found');
    if (method === 'DELETE') {
      cancelJob(job);
      sendJson(res, 200, describe(job));
      return;
    }
    sendJson(res, 200, describe(job));
    return;
  }

  throw new HttpError(404, 'not found');
}

async function verifyToolchain(): Promise<void> {
  if (!TOKEN) throw new Error('AUDIO_WORKER_TOKEN is required (the worker refuses to run unauthenticated)');
  if (!ARTIFACT_ROOT) throw new Error('AUDIO_WORKER_ARTIFACT_ROOT is required');
  if (!Number.isFinite(PORT) || PORT < 1 || PORT > 65535) throw new Error(`invalid AUDIO_WORKER_PORT: ${PORT}`);
  const root = path.resolve(ARTIFACT_ROOT);
  await fs.mkdir(root, { recursive: true });
  await fs.realpath(root);

  const ffmpeg = await runProcess(FFMPEG, ['-version'], { timeoutMs: 30000 });
  if (ffmpeg.code !== 0) throw new Error(`ffmpeg not usable (${FFMPEG}): ${tail(ffmpeg.stderr)}`);
  const probe = await runProcess(FFPROBE, ['-version'], { timeoutMs: 30000 });
  if (probe.code !== 0) throw new Error(`ffprobe not usable (${FFPROBE}): ${tail(probe.stderr)}`);
  const major = /^ffmpeg version n?(\d+)\./.exec(ffmpeg.stdout.split('\n')[0] || '');
  if (major && Number(major[1]) < 7) {
    throw new Error(`vendored mux.sh needs ffmpeg 7 or newer, found ${major[1]} (set AUDIO_WORKER_FFMPEG)`);
  }

  const python = await runProcess(PYTHON, ['-c', 'import numpy, scipy, soundfile, numba'], { timeoutMs: 180000 });
  if (python.code !== 0) {
    throw new Error(`python environment not usable (${PYTHON}): ${tail(python.stderr)}`);
  }

  masterTarget = await readMasterTarget(MUX_SCRIPT);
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
      `audio-worker ${WORKER_VERSION} listening on http://${HOST}:${PORT} (artifact root ${path.resolve(ARTIFACT_ROOT)})\n`,
    );
  });
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`audio-worker failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}

export { verifyToolchain, handle };
