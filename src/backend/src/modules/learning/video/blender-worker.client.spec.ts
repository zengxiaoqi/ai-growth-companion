import { promises as fs } from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import type { ResolvedAction3D } from './action3d-registry';
import {
  buildBlenderJob,
  type BlenderJobInput,
  type BlenderWorkerResult,
} from './blender-job';
import {
  assertAllowedWorkerUrl,
  BlenderWorkerClient,
  BlenderWorkerError,
} from './blender-worker.client';

type Handler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string,
) => void;

const TOKEN = '0123456789abcdef';

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function startServer(handler: Handler): Promise<{ url: string; server: http.Server }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => handler(req, res, body));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${address.port}`, server });
    });
  });
}

async function stopServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    (server as any).closeAllConnections?.();
  });
}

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

function buildJob(): BlenderJobInput {
  return buildBlenderJob({
    jobId: 'job-1',
    sceneId: 'scene-1',
    action: slideAction,
    durationFrames: 120,
  });
}

function workerResult(): BlenderWorkerResult {
  return {
    jobId: 'job-1',
    templateId: 'bear-slide',
    blenderVersion: '4.2.3',
    width: 1280,
    height: 720,
    fps: 30,
    frameCount: 120,
    durationFrames: 120,
    totalBytes: 123,
    sequenceSha256: 'abc',
    keyFrames: { first: 'frame-0001.png', middle: 'frame-0060.png', last: 'frame-0120.png' },
    elapsedSec: 10,
    manifest: 'job-1/manifest.json',
    framesDir: 'job-1/frames',
    preview: 'job-1/preview.mp4',
    previewInfo: {
      bytes: 1,
      sha256: 'x',
      codec: 'h264',
      width: 1280,
      height: 720,
      pixFmt: 'yuv420p',
      frames: 120,
      durationSec: 4,
      },
  };
}

function createClient(baseUrl: string, artifactRoot: string, overrides: Partial<ConstructorParameters<typeof BlenderWorkerClient>[0]> = {}) {
  return new BlenderWorkerClient({
    baseUrl,
    token: TOKEN,
    artifactRoot,
    pollIntervalMs: 5,
    ...overrides,
  });
}

describe('BlenderWorkerClient URL guard', () => {
  it('accepts loopback and private hosts by default', () => {
    expect(assertAllowedWorkerUrl('http://127.0.0.1:8080').hostname).toBe('127.0.0.1');
    expect(assertAllowedWorkerUrl('http://localhost:8080').hostname).toBe('localhost');
    expect(assertAllowedWorkerUrl('http://10.1.2.3:8080').hostname).toBe('10.1.2.3');
    expect(assertAllowedWorkerUrl('http://172.20.0.1:8080').hostname).toBe('172.20.0.1');
    expect(assertAllowedWorkerUrl('http://192.168.1.2:8080').hostname).toBe('192.168.1.2');
  });

  it('rejects public hosts unless explicitly allowed', () => {
    expect(() => assertAllowedWorkerUrl('http://example.com')).toThrow(BlenderWorkerError);
    expect(assertAllowedWorkerUrl('http://example.com', { allowRemote: true }).hostname).toBe(
      'example.com',
    );
    expect(
      assertAllowedWorkerUrl('http://worker.internal', { allowedHosts: ['worker.internal'] })
        .hostname,
    ).toBe('worker.internal');
    expect(() => assertAllowedWorkerUrl('http://172.32.0.1')).toThrow(BlenderWorkerError);
  });

  it('rejects credentials, non-http protocols and malformed URLs', () => {
    expect(() => assertAllowedWorkerUrl('https://user:pass@localhost')).toThrow(
      'must not embed credentials',
    );
    expect(() => assertAllowedWorkerUrl('ftp://localhost')).toThrow('http or https');
    expect(() => assertAllowedWorkerUrl('not a url')).toThrow('not a valid URL');
  });
});

describe('BlenderWorkerClient HTTP', () => {
  let artifactRoot: string;
  const servers: http.Server[] = [];

  beforeEach(async () => {
    artifactRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'blender-client-'));
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => stopServer(server)));
    await fs.rm(artifactRoot, { recursive: true, force: true });
  });

  it('sends the bearer token and reads health', async () => {
    let authorization = '';
    const { url, server } = await startServer((req, res) => {
      authorization = String(req.headers.authorization || '');
      sendJson(res, 200, {
        status: 'ok',
        version: 'worker-1',
        blenderVersion: '4.2.3',
        queue: 0,
      });
    });
    servers.push(server);

    const health = await createClient(url, artifactRoot).health();

    expect(authorization).toBe(`Bearer ${TOKEN}`);
    expect(health).toMatchObject({ status: 'ok', version: 'worker-1', blenderVersion: '4.2.3' });
  });

  it('maps worker HTTP errors to stable codes', async () => {
    const { url: invalidUrl, server: invalidServer } = await startServer((req, res) => {
      sendJson(res, 400, { error: 'bad job' });
    });
    servers.push(invalidServer);
    await expect(createClient(invalidUrl, artifactRoot).createJob(buildJob())).rejects.toMatchObject({
      code: 'blender_job_invalid',
      retryable: false,
    });

    const { url: authUrl, server: authServer } = await startServer((req, res) => {
      sendJson(res, 401, { error: 'denied' });
    });
    servers.push(authServer);
    await expect(createClient(authUrl, artifactRoot).health()).rejects.toMatchObject({
      code: 'blender_unavailable',
      retryable: false,
    });

    const { url: unavailableUrl, server: unavailableServer } = await startServer((req, res) => {
      sendJson(res, 503, { error: 'busy' });
    });
    servers.push(unavailableServer);
    await expect(createClient(unavailableUrl, artifactRoot).health()).rejects.toMatchObject({
      code: 'blender_unavailable',
      retryable: true,
    });
  });

  it('turns request timeouts into blender_unavailable', async () => {
    const { url, server } = await startServer((req, res) => {
      setTimeout(() => sendJson(res, 200, { jobId: 'job-1', status: 'queued' }), 200);
    });
    servers.push(server);

    const client = createClient(url, artifactRoot, { requestTimeoutMs: 30 });
    await expect(client.createJob(buildJob())).rejects.toMatchObject({
      code: 'blender_unavailable',
      retryable: true,
    });
  });

  it('treats a 409 create as an idempotent re-entry and reads the existing job', async () => {
    const calls: string[] = [];
    const result = workerResult();
    const { url, server } = await startServer((req, res) => {
      calls.push(`${req.method} ${req.url}`);
      if (req.method === 'POST') {
        sendJson(res, 409, { error: 'job already exists' });
        return;
      }
      sendJson(res, 200, { jobId: 'job-1', status: 'succeeded', result });
    });
    servers.push(server);

    const state = await createClient(url, artifactRoot).createJob(buildJob());

    expect(state.status).toBe('succeeded');
    expect(state.result?.framesDir).toBe('job-1/frames');
    expect(calls).toEqual(['POST /v1/render-jobs', 'GET /v1/render-jobs/job-1']);
  });

  it('polls progress and returns the worker result', async () => {
    let polls = 0;
    const progress: number[] = [];
    const result = workerResult();
    const { url, server } = await startServer((req, res) => {
      polls += 1;
      if (polls === 1) {
        sendJson(res, 200, {
          jobId: 'job-1',
          status: 'running',
          progress: { frame: 5, total: 10, status: 'rendering' },
        });
        return;
      }
      sendJson(res, 200, { jobId: 'job-1', status: 'succeeded', result });
    });
    servers.push(server);

    const final = await createClient(url, artifactRoot).waitForJob('job-1', {
      pollIntervalMs: 5,
      onProgress: (item) => progress.push(item.percent),
    });

    expect(final).toEqual(result);
    expect(polls).toBe(2);
    expect(progress).toEqual([50]);
  });

  it('maps failed and cancelled jobs to blender_render_failed', async () => {
    const { url, server } = await startServer((req, res) => {
      sendJson(res, 200, { jobId: 'job-1', status: 'failed', error: 'CUDA exploded' });
    });
    servers.push(server);
    await expect(
      createClient(url, artifactRoot).waitForJob('job-1', { pollIntervalMs: 5 }),
    ).rejects.toMatchObject({
      code: 'blender_render_failed',
      message: 'blender render failed: CUDA exploded',
    });

    const { url: cancelledUrl, server: cancelledServer } = await startServer((req, res) => {
      sendJson(res, 200, { jobId: 'job-1', status: 'cancelled' });
    });
    servers.push(cancelledServer);
    await expect(
      createClient(cancelledUrl, artifactRoot).waitForJob('job-1', { pollIntervalMs: 5 }),
    ).rejects.toMatchObject({ code: 'blender_render_failed' });
  });

  it('cancels the worker job and reports budget exhaustion on timeout', async () => {
    let deleted = false;
    const { url, server } = await startServer((req, res) => {
      if (req.method === 'DELETE') {
        deleted = true;
        sendJson(res, 200, { ok: true });
        return;
      }
      sendJson(res, 200, {
        jobId: 'job-1',
        status: 'running',
        progress: { frame: 0, total: 10, status: 'rendering' },
      });
    });
    servers.push(server);

    await expect(
      createClient(url, artifactRoot).waitForJob('job-1', {
        timeoutMs: 60,
        pollIntervalMs: 10,
      }),
    ).rejects.toMatchObject({ code: 'blender_budget_exhausted' });
    expect(deleted).toBe(true);
  });
});

describe('BlenderWorkerClient artifact confinement', () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'blender-artroot-'));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('resolves relative paths inside the artifact root', async () => {
    await fs.mkdir(path.join(root, 'job-1', 'frames'), { recursive: true });
    const client = new BlenderWorkerClient({
      baseUrl: 'http://127.0.0.1:1',
      token: TOKEN,
      artifactRoot: root,
    });

    await expect(client.resolveArtifactPath('job-1/frames')).resolves.toBe(
      path.join(root, 'job-1', 'frames'),
    );
  });

  it('rejects absolute paths, traversal, NUL bytes and symlink escapes', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'blender-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
      await fs.symlink(outside, path.join(root, 'link'));

      const client = new BlenderWorkerClient({
        baseUrl: 'http://127.0.0.1:1',
        token: TOKEN,
        artifactRoot: root,
      });

      await expect(client.resolveArtifactPath('/etc/passwd')).rejects.toThrow(
        'absolute artifact path not allowed',
      );
      await expect(client.resolveArtifactPath('C:\\Windows\\win.ini')).rejects.toThrow(
        'absolute artifact path not allowed',
      );
      await expect(client.resolveArtifactPath('../outside')).rejects.toThrow(
        'artifact path escapes root',
      );
      await expect(client.resolveArtifactPath('job/../../etc')).rejects.toThrow(
        'artifact path escapes root',
      );
      await expect(client.resolveArtifactPath('bad\0name')).rejects.toThrow('contains NUL');
      await expect(client.resolveArtifactPath('link')).rejects.toThrow(
        'symlink escapes artifact root',
      );
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('reads and validates the manifest job id', async () => {
    await fs.mkdir(path.join(root, 'job-1'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'job-1', 'manifest.json'),
      JSON.stringify({ jobId: 'job-1', schemaVersion: 1 }),
    );
    await fs.mkdir(path.join(root, 'job-2'), { recursive: true });
    await fs.writeFile(
      path.join(root, 'job-2', 'manifest.json'),
      JSON.stringify({ jobId: 'someone-else', schemaVersion: 1 }),
    );

    const client = new BlenderWorkerClient({
      baseUrl: 'http://127.0.0.1:1',
      token: TOKEN,
      artifactRoot: root,
    });

    await expect(client.readManifest('job-1')).resolves.toMatchObject({ jobId: 'job-1' });
    await expect(client.readManifest('job-2')).rejects.toThrow(
      'manifest jobId someone-else != job-2',
    );
  });
});

describe('BlenderWorkerClient.fromEnv', () => {
  const keys = [
    'BLENDER_WORKER_URL',
    'BLENDER_WORKER_TOKEN',
    'BLENDER_ARTIFACT_ROOT',
    'BLENDER_WORKER_REQUEST_TIMEOUT_MS',
    'BLENDER_WORKER_POLL_MS',
    'BLENDER_JOB_TIMEOUT_MS',
    'BLENDER_WORKER_ALLOW_REMOTE',
    'BLENDER_WORKER_ALLOWED_HOSTS',
  ] as const;
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of keys) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of keys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
  });

  it('requires a URL, a 16+ character token and an artifact root', () => {
    expect(() => BlenderWorkerClient.fromEnv()).toThrow('BLENDER_WORKER_URL is not configured');

    process.env.BLENDER_WORKER_URL = 'http://127.0.0.1:8080';
    expect(() => BlenderWorkerClient.fromEnv()).toThrow('BLENDER_WORKER_TOKEN is required');

    process.env.BLENDER_WORKER_TOKEN = 'short';
    expect(() => BlenderWorkerClient.fromEnv()).toThrow('at least 16 characters');

    process.env.BLENDER_WORKER_TOKEN = TOKEN;
    expect(() => BlenderWorkerClient.fromEnv()).toThrow('BLENDER_ARTIFACT_ROOT is not configured');
  });

  it('builds a client from a complete environment', () => {
    process.env.BLENDER_WORKER_URL = 'http://127.0.0.1:8080';
    process.env.BLENDER_WORKER_TOKEN = TOKEN;
    process.env.BLENDER_ARTIFACT_ROOT = '/tmp/blender-artifacts';
    process.env.BLENDER_WORKER_POLL_MS = '100';
    const client = BlenderWorkerClient.fromEnv();
    expect(client.root).toBe(path.resolve('/tmp/blender-artifacts'));
  });
});
