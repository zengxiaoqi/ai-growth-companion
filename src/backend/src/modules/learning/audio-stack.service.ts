import { Injectable, Logger } from '@nestjs/common';
import { promises as fs } from 'fs';
import * as path from 'path';
import { throwIfVideoAborted } from './video-reliability';
import type { AudioCueSheet } from './video/audio-cue-sheet';

/**
 * 声音栈的 worker 客户端：暂存成片 → 提交 job → 轮询 → 取回结果。
 *
 * 边界：
 * - worker 只认"产物根下的相对路径"，所以成片必须先复制进产物根；job 里永远不带绝对路径。
 * - 密钥只出现在 Authorization 头里，不写进 job、manifest 或日志。
 * - 取消/超时都会 DELETE job，让 worker 杀掉真实的子进程树（Python / ffmpeg / mux.sh）。
 * - 这里不做"要不要用声音栈"的决定：开关与降级由调用方（门禁服务）裁决。
 */

export type AudioStaging = {
  dir: string;
  /** 产物根内的旁白-only 成片副本（worker 的输入，也是 ASR 回环的音源） */
  filmPath: string;
  filmRel: string;
  outputPath: string;
  outputRel: string;
};

/** worker job 失败时带上 jobId：失败现场（worker 保留的 job.json / result.json）按 jobId 命名，
 *  证据里没有 jobId 就只能靠猜。 */
export class AudioJobError extends Error {
  constructor(
    readonly jobId: string,
    message: string,
  ) {
    super(message);
    this.name = 'AudioJobError';
  }
}

export type AudioMixOutcome = {
  applied: boolean;
  jobId?: string;
  result?: Record<string, any>;
  reason?: string;
  degradedTo?: 'no-audio-stack';
};

export type AsrLineRequest = {
  /** worker 侧的文件名安全 id */
  lineId: string;
  sceneId: string;
  text: string;
  startSec: number;
  durationSec: number;
};

export type AsrLineOutcome = {
  sceneId: string;
  lineId: string;
  want: string;
  got: string;
  ok: boolean;
  why: string;
  passed: boolean;
  pinyin?: { ok: boolean; why: string };
};

export type AsrCheckOutcome = {
  ran: boolean;
  jobId?: string;
  passed?: boolean;
  mismatches?: number;
  model?: string;
  lang?: string;
  threshold?: number;
  lines: AsrLineOutcome[];
  reason?: string;
};

const POLL_INTERVAL_MS = 1500;
const REQUEST_TIMEOUT_MS = 30000;

@Injectable()
export class AudioStackService {
  private readonly logger = new Logger(AudioStackService.name);

  private readonly enabled = String(process.env.VIDEO_AUDIO_STACK || 'off').trim().toLowerCase() === 'on';
  private readonly baseUrl = String(process.env.VIDEO_AUDIO_WORKER_URL || 'http://127.0.0.1:3102')
    .trim()
    .replace(/\/+$/, '');
  private readonly token = String(process.env.VIDEO_AUDIO_WORKER_TOKEN || '').trim();
  private readonly artifactRoot = path.resolve(
    String(process.env.VIDEO_AUDIO_ARTIFACT_ROOT || path.join(process.cwd(), 'storage', 'audio-jobs')).trim(),
  );
  private readonly musicEnabled = String(process.env.VIDEO_MUSIC || 'on').trim().toLowerCase() !== 'off';
  private readonly foleyEnabled = String(process.env.VIDEO_FOLEY || 'on').trim().toLowerCase() !== 'off';
  private readonly jobTimeoutMs = this.toInt(process.env.VIDEO_AUDIO_JOB_TIMEOUT_MS, 600000, 30000, 3600000);
  private readonly asrTimeoutMs = this.toInt(process.env.VIDEO_ASR_JOB_TIMEOUT_MS, 1200000, 60000, 3600000);
  private readonly asrModel = String(process.env.VIDEO_ASR_MODEL || '').trim();
  private readonly asrThreshold = (() => {
    const raw = Number(process.env.VIDEO_ASR_THRESHOLD);
    return Number.isFinite(raw) && raw >= 0.5 && raw <= 1 ? raw : 0.92;
  })();

  /** worker 可达（地址 + 密钥齐全）。与"要不要给成片加声音栈"是两件事：
   *  旁白回环只需要一份旁白-only 成片和 worker，不该被 VIDEO_AUDIO_STACK 开关连坐。 */
  get isWorkerConfigured(): boolean {
    return Boolean(this.baseUrl) && Boolean(this.token);
  }

  /** 开关打开且 worker 可达：可以真正给成片混音 + 母带 */
  get isConfigured(): boolean {
    return this.enabled && this.isWorkerConfigured;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get asrConfig(): { model?: string; threshold: number } {
    return {
      ...(this.asrModel ? { model: this.asrModel } : {}),
      threshold: this.asrThreshold,
    };
  }

  /** 把成片复制进产物根，返回 worker 可用的相对路径。 */
  async stage(filmPath: string, label: string): Promise<AudioStaging> {
    const dirName = `${label}-${Date.now()}`;
    const dir = path.join(this.artifactRoot, 'staging', dirName);
    await fs.mkdir(dir, { recursive: true });
    const filmRel = path.posix.join('staging', dirName, 'film.mp4');
    const outputRel = path.posix.join('staging', dirName, 'mastered.mp4');
    const stagedFilm = path.join(dir, 'film.mp4');
    await fs.copyFile(filmPath, stagedFilm);
    return {
      dir,
      filmPath: stagedFilm,
      filmRel,
      outputPath: path.join(dir, 'mastered.mp4'),
      outputRel,
    };
  }

  async release(staging: AudioStaging | null | undefined): Promise<void> {
    if (!staging) return;
    await fs.rm(staging.dir, { recursive: true, force: true }).catch(() => {});
  }

  /**
   * 混音 + 母带。成功时把母带片写回 `filmPath`（视频流与原片逐字节相同，音频被替换）。
   * 任何失败都抛错，由调用方决定降级——这里绝不半途覆盖成片。
   */
  async mix(input: {
    staging: AudioStaging;
    cueSheet: AudioCueSheet;
    filmPath: string;
    label: string;
    signal?: AbortSignal;
  }): Promise<AudioMixOutcome> {
    throwIfVideoAborted(input.signal);
    const jobId = `audio-${input.label}-${Date.now()}`;
    const job = {
      schemaVersion: 1,
      jobId,
      video: { path: input.staging.filmRel },
      output: { path: input.staging.outputRel },
      fps: input.cueSheet.fps,
      durationFrames: input.cueSheet.durationFrames,
      music: { enabled: this.musicEnabled },
      foley: { enabled: this.foleyEnabled },
      scenes: input.cueSheet.scenes.map((scene) => ({
        startFrame: scene.startFrame,
        durationFrames: scene.durationFrames,
      })),
      cues: input.cueSheet.cues,
    };

    await this.request('POST', '/v1/audio-jobs', job, input.signal);
    const result = await this.waitFor('audio-jobs', jobId, this.jobTimeoutMs, input.signal);
    if (result?.video?.unchanged !== true) {
      throw new AudioJobError(
        jobId,
        `mastered video stream differs from the rendered film (before=${result?.video?.streamMd5Before} after=${result?.video?.streamMd5After})`,
      );
    }
    await fs.copyFile(input.staging.outputPath, input.filmPath);
    return { applied: true, jobId, result };
  }

  /** 旁白回环：逐幕从旁白-only 成片里切窗，交给 worker 的 Whisper 检查。 */
  async runAsrCheck(input: {
    staging: AudioStaging;
    lines: AsrLineRequest[];
    label: string;
    signal?: AbortSignal;
  }): Promise<AsrCheckOutcome> {
    throwIfVideoAborted(input.signal);
    if (input.lines.length === 0) {
      return { ran: false, lines: [], reason: 'no-narration' };
    }
    const jobId = `asr-${input.label}-${Date.now()}`;
    const job = {
      schemaVersion: 1,
      jobId,
      lang: 'zh',
      threshold: this.asrThreshold,
      ...(this.asrModel ? { model: this.asrModel } : {}),
      lines: input.lines.map((line) => ({
        id: line.lineId,
        text: line.text,
        path: input.staging.filmRel,
        startSec: line.startSec,
        durationSec: line.durationSec,
      })),
    };

    await this.request('POST', '/v1/asr-checks', job, input.signal);
    const result = await this.waitFor('asr-checks', jobId, this.asrTimeoutMs, input.signal);
    const byLineId = new Map<string, AsrLineRequest>(input.lines.map((line) => [line.lineId, line]));
    const lines: AsrLineOutcome[] = (Array.isArray(result?.lines) ? result.lines : []).map((line: any) => ({
      sceneId: byLineId.get(String(line?.id))?.sceneId || String(line?.id ?? ''),
      lineId: String(line?.id ?? ''),
      want: String(line?.want ?? ''),
      got: String(line?.got ?? ''),
      ok: line?.ok === true,
      why: String(line?.why ?? ''),
      passed: line?.passed === true,
      ...(line?.pinyin ? { pinyin: { ok: line.pinyin.ok === true, why: String(line.pinyin.why ?? '') } } : {}),
    }));

    return {
      ran: true,
      jobId,
      passed: result?.passed === true,
      mismatches: Number(result?.mismatches) || 0,
      model: result?.model ? String(result.model) : undefined,
      lang: result?.lang ? String(result.lang) : undefined,
      threshold: Number(result?.threshold) || this.asrThreshold,
      lines,
    };
  }

  private async request(
    method: 'GET' | 'POST' | 'DELETE',
    endpoint: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<any> {
    if (!this.token) throw new Error('VIDEO_AUDIO_WORKER_TOKEN is not configured');
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`worker ${method} ${endpoint} failed (${response.status}): ${text.slice(-500)}`);
    }
    return text ? JSON.parse(text) : {};
  }

  private async cancel(kind: 'audio-jobs' | 'asr-checks', jobId: string): Promise<void> {
    try {
      await this.request('DELETE', `/v1/${kind}/${jobId}`);
    } catch (error: any) {
      this.logger.warn(`[audioStack] cancel ${kind}/${jobId} failed: ${error?.message || error}`);
    }
  }

  private async waitFor(
    kind: 'audio-jobs' | 'asr-checks',
    jobId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (signal?.aborted) {
        await this.cancel(kind, jobId);
        throwIfVideoAborted(signal);
      }
      const job = await this.request('GET', `/v1/${kind}/${jobId}`, undefined, signal);
      if (job?.status === 'succeeded') return job.result;
      if (job?.status === 'failed') {
        throw new AudioJobError(jobId, `worker job ${jobId} failed: ${job?.error || 'unknown'}`);
      }
      if (job?.status === 'cancelled') throw new AudioJobError(jobId, `worker job ${jobId} was cancelled`);
      if (Date.now() >= deadline) {
        await this.cancel(kind, jobId);
        throw new AudioJobError(jobId, `worker job ${jobId} timed out after ${Math.round(timeoutMs / 1000)}s`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  }

  private toInt(raw: string | undefined, fallback: number, min: number, max: number): number {
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(value)));
  }
}
