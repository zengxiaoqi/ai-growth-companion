import { promises as fs } from 'fs';
import * as path from 'path';
import type {
  BlenderJobInput,
  BlenderJobState,
  BlenderManifest,
  BlenderWorkerResult,
} from './blender-job';

/**
 * Blender worker 的私有 HTTP 客户端。
 *
 * 设计约束（对应方案 §8.3 / §11.2 / §12）：
 *  - 只允许本机或内网地址，避免被业务输入当成 SSRF 跳板；
 *  - token 只来自环境变量，不写入 Job、日志或任务证据；
 *  - 超时、取消和失败映射成稳定错误码，由队列决定是否显式回退；
 *  - 产物路径只接受 worker 返回的相对路径，并在后端再做一次目录逃逸校验。
 */

export type BlenderWorkerErrorCode =
  | 'blender_unavailable'
  | 'blender_render_failed'
  | 'blender_budget_exhausted'
  | 'blender_job_invalid';

export class BlenderWorkerError extends Error {
  constructor(
    readonly code: BlenderWorkerErrorCode,
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'BlenderWorkerError';
  }
}

export interface BlenderWorkerClientConfig {
  baseUrl: string;
  token: string;
  artifactRoot: string;
  requestTimeoutMs?: number;
  pollIntervalMs?: number;
  jobTimeoutMs?: number;
  allowRemote?: boolean;
  allowedHosts?: string[];
}

export interface BlenderWorkerHealth {
  status: string;
  version: string;
  blenderVersion: string;
  queue?: number;
  running?: string | null;
}

export interface WaitForJobOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  pollIntervalMs?: number;
  onProgress?: (progress: { frame: number; total: number; percent: number }) => void;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_JOB_TIMEOUT_MS = 15 * 60 * 1000;

function toInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (/^127\./.test(host)) return true;
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  const match = /^172\.(\d+)\./.exec(host);
  if (match) {
    const second = Number(match[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function assertAllowedWorkerUrl(
  raw: string,
  options: { allowRemote?: boolean; allowedHosts?: string[] } = {},
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlenderWorkerError('blender_unavailable', 'BLENDER_WORKER_URL is not a valid URL', false);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlenderWorkerError('blender_unavailable', 'BLENDER_WORKER_URL must use http or https', false);
  }
  if (url.username || url.password) {
    throw new BlenderWorkerError('blender_unavailable', 'BLENDER_WORKER_URL must not embed credentials', false);
  }
  if (options.allowRemote) return url;
  const allowed = new Set((options.allowedHosts || []).map((host) => host.trim().toLowerCase()));
  if (isPrivateHost(url.hostname) || allowed.has(url.hostname.toLowerCase())) return url;
  throw new BlenderWorkerError(
    'blender_unavailable',
    `BLENDER_WORKER_URL host "${url.hostname}" is not loopback/private; set BLENDER_WORKER_ALLOW_REMOTE=1 or BLENDER_WORKER_ALLOWED_HOSTS to allow it`,
    false,
  );
}

export class BlenderWorkerClient {
  private readonly baseUrl: URL;
  private readonly token: string;
  private readonly artifactRoot: string;
  private readonly requestTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly jobTimeoutMs: number;

  constructor(config: BlenderWorkerClientConfig) {
    this.baseUrl = assertAllowedWorkerUrl(config.baseUrl, {
      allowRemote: config.allowRemote,
      allowedHosts: config.allowedHosts,
    });
    this.token = config.token;
    this.artifactRoot = path.resolve(config.artifactRoot);
    this.requestTimeoutMs =
      config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.jobTimeoutMs = config.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  }

  static fromEnv(): BlenderWorkerClient {
    const baseUrl = String(process.env.BLENDER_WORKER_URL || '').trim();
    const token = String(process.env.BLENDER_WORKER_TOKEN || '').trim();
    const artifactRoot = String(process.env.BLENDER_ARTIFACT_ROOT || '').trim();
    if (!baseUrl) {
      throw new BlenderWorkerError('blender_unavailable', 'BLENDER_WORKER_URL is not configured', false);
    }
    if (!token || token.length < 16) {
      throw new BlenderWorkerError(
        'blender_unavailable',
        'BLENDER_WORKER_TOKEN is required and must be at least 16 characters',
        false,
      );
    }
    if (!artifactRoot) {
      throw new BlenderWorkerError('blender_unavailable', 'BLENDER_ARTIFACT_ROOT is not configured', false);
    }
    return new BlenderWorkerClient({
      baseUrl,
      token,
      artifactRoot,
      requestTimeoutMs: toInt(process.env.BLENDER_WORKER_REQUEST_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, 1_000, 60_000),
      pollIntervalMs: toInt(process.env.BLENDER_WORKER_POLL_MS, DEFAULT_POLL_INTERVAL_MS, 250, 15_000),
      jobTimeoutMs: toInt(
        process.env.BLENDER_JOB_TIMEOUT_MS || process.env.BLENDER_WORKER_TIMEOUT_MS,
        DEFAULT_JOB_TIMEOUT_MS,
        30_000,
        60 * 60 * 1000,
      ),
      allowRemote:
        String(process.env.BLENDER_WORKER_ALLOW_REMOTE || '')
          .trim()
          .toLowerCase() === '1' ||
        String(process.env.BLENDER_WORKER_ALLOW_REMOTE || '')
          .trim()
          .toLowerCase() === 'true',
      allowedHosts: String(process.env.BLENDER_WORKER_ALLOWED_HOSTS || '')
        .split(',')
        .map((host) => host.trim())
        .filter(Boolean),
    });
  }

  private endpoint(relative: string): URL {
    const base = this.baseUrl.href.endsWith('/') ? this.baseUrl : new URL(`${this.baseUrl.href}/`);
    return new URL(relative.replace(/^\//, ''), base);
  }

  private async request(
    relative: string,
    init: RequestInit,
    options: { signal?: AbortSignal; timeoutMs?: number; allowNotFound?: boolean; allowConflict?: boolean } = {},
  ): Promise<{ status: number; body: any; text: string }> {
    const controller = new AbortController();
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    const timer = setTimeout(() => {
      controller.abort(new BlenderWorkerError('blender_unavailable', `worker request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await (globalThis as any).fetch(this.endpoint(relative), {
        ...init,
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: 'application/json',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers || {}),
        },
      });
      const text = await response.text();
      let body: any = null;
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          body = null;
        }
      }
      if (
        !response.ok &&
        !(options.allowNotFound && response.status === 404) &&
        !(options.allowConflict && response.status === 409)
      ) {
        const detail = body?.error || text || response.statusText;
        if (response.status === 400 || response.status === 413) {
          throw new BlenderWorkerError('blender_job_invalid', `worker rejected job: ${detail}`, false);
        }
        if (response.status === 401 || response.status === 403) {
          throw new BlenderWorkerError('blender_unavailable', `worker authentication failed: ${detail}`, false);
        }
        if (response.status === 429 || response.status === 507) {
          throw new BlenderWorkerError('blender_render_failed', `worker resource limit: ${detail}`, true);
        }
        if (response.status === 502 || response.status === 503 || response.status === 504) {
          throw new BlenderWorkerError('blender_unavailable', `worker unavailable (${response.status}): ${detail}`, true);
        }
        throw new BlenderWorkerError('blender_render_failed', `worker error ${response.status}: ${detail}`, true);
      }
      return { status: response.status, body, text };
    } catch (error) {
      if (options.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new BlenderWorkerError('blender_budget_exhausted', 'worker request cancelled');
      }
      if (error instanceof BlenderWorkerError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new BlenderWorkerError('blender_unavailable', `worker request failed: ${message}`, true);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async health(signal?: AbortSignal): Promise<BlenderWorkerHealth> {
    const { body } = await this.request('v1/health', { method: 'GET' }, { signal, timeoutMs: 5_000 });
    return body as BlenderWorkerHealth;
  }

  async createJob(job: BlenderJobInput, signal?: AbortSignal): Promise<BlenderJobState> {
    const { body, status } = await this.request(
      'v1/render-jobs',
      { method: 'POST', body: JSON.stringify(job) },
      { signal, allowConflict: true },
    );
    if (status === 409) {
      // 同一 jobId 已发布（重试重入）时直接查询，避免把已成功的产物当失败。
      return this.getJob(job.jobId, signal);
    }
    return body as BlenderJobState;
  }

  async getJob(jobId: string, signal?: AbortSignal): Promise<BlenderJobState> {
    const { body } = await this.request(`v1/render-jobs/${encodeURIComponent(jobId)}`, { method: 'GET' }, { signal });
    return body as BlenderJobState;
  }

  async cancelJob(jobId: string): Promise<void> {
    try {
      await this.request(
        `v1/render-jobs/${encodeURIComponent(jobId)}`,
        { method: 'DELETE' },
        { timeoutMs: 5_000, allowNotFound: true },
      );
    } catch {
      // 取消失败不覆盖原始错误：worker 不可达时任务仍会按超时/失败语义结束。
    }
  }

  /**
   * 轮询直到成功/失败/超时。进度按帧数上报，由调用方映射到任务进度。
   * 超时会主动 DELETE，避免 worker 继续占用唯一渲染槽。
   */
  async waitForJob(jobId: string, options: WaitForJobOptions = {}): Promise<BlenderWorkerResult> {
    const deadline = Date.now() + (options.timeoutMs ?? this.jobTimeoutMs);
    const pollIntervalMs = options.pollIntervalMs ?? this.pollIntervalMs;
    for (;;) {
      if (options.signal?.aborted) {
        await this.cancelJob(jobId);
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new BlenderWorkerError('blender_budget_exhausted', 'blender job cancelled');
      }
      const state = await this.getJob(jobId, options.signal);
      if (state.progress && state.progress.total > 0) {
        options.onProgress?.({
          frame: state.progress.frame,
          total: state.progress.total,
          percent: Math.min(99, Math.max(0, Math.round((state.progress.frame / state.progress.total) * 100))),
        });
      }
      if (state.status === 'succeeded') {
        if (!state.result) {
          throw new BlenderWorkerError('blender_render_failed', 'worker reported success without a result');
        }
        return state.result;
      }
      if (state.status === 'failed') {
        throw new BlenderWorkerError(
          'blender_render_failed',
          `blender render failed: ${state.error || 'unknown error'}`,
        );
      }
      if (state.status === 'cancelled') {
        throw new BlenderWorkerError('blender_render_failed', 'blender render was cancelled');
      }
      if (Date.now() >= deadline) {
        await this.cancelJob(jobId);
        throw new BlenderWorkerError(
          'blender_budget_exhausted',
          `blender job exceeded ${Math.round((options.timeoutMs ?? this.jobTimeoutMs) / 1000)}s`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  /** 只接受产物根内的相对路径；绝对路径、`..` 与符号链接逃逸一律拒绝。 */
  async resolveArtifactPath(relativePath: string): Promise<string> {
    if (typeof relativePath !== 'string' || !relativePath) {
      throw new BlenderWorkerError('blender_render_failed', 'artifact path is empty');
    }
    if (relativePath.includes('\0')) {
      throw new BlenderWorkerError('blender_render_failed', 'artifact path contains NUL');
    }
    if (
      path.isAbsolute(relativePath) ||
      /^[A-Za-z]:[\\/]/.test(relativePath) ||
      relativePath.startsWith('\\\\')
    ) {
      throw new BlenderWorkerError('blender_render_failed', `absolute artifact path not allowed: ${relativePath}`);
    }
    const segments = relativePath.split(/[\\/]+/);
    if (segments.some((segment) => segment === '..')) {
      throw new BlenderWorkerError('blender_render_failed', `artifact path escapes root: ${relativePath}`);
    }
    const resolved = path.resolve(this.artifactRoot, relativePath);
    const relative = path.relative(this.artifactRoot, resolved);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new BlenderWorkerError('blender_render_failed', `artifact path escapes root: ${relativePath}`);
    }
    await this.assertRealPathInsideRoot(resolved);
    return resolved;
  }

  private async assertRealPathInsideRoot(target: string): Promise<void> {
    const realRoot = await fs.realpath(this.artifactRoot);
    let probe = target;
    for (;;) {
      try {
        const real = await fs.realpath(probe);
        const relative = path.relative(realRoot, real);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          throw new BlenderWorkerError('blender_render_failed', `symlink escapes artifact root: ${target}`);
        }
        return;
      } catch (error: any) {
        if (error?.code !== 'ENOENT') {
          if (error instanceof BlenderWorkerError) throw error;
          throw new BlenderWorkerError(
            'blender_render_failed',
            `cannot resolve artifact path ${target}: ${error?.message || error}`,
          );
        }
        const parent = path.dirname(probe);
        if (parent === probe) {
          throw new BlenderWorkerError('blender_render_failed', `cannot resolve artifact path: ${target}`);
        }
        probe = parent;
      }
    }
  }

  async readManifest(jobId: string): Promise<BlenderManifest> {
    const manifestPath = await this.resolveArtifactPath(`${jobId}/manifest.json`);
    let manifest: BlenderManifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as BlenderManifest;
    } catch (error: any) {
      throw new BlenderWorkerError(
        'blender_render_failed',
        `manifest.json missing or unreadable: ${error?.message || error}`,
      );
    }
    if (manifest.jobId !== jobId) {
      throw new BlenderWorkerError('blender_render_failed', `manifest jobId ${manifest.jobId} != ${jobId}`);
    }
    return manifest;
  }

  get root(): string {
    return this.artifactRoot;
  }
}
