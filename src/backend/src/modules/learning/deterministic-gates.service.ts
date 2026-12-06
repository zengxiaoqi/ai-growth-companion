import { Injectable, Logger, Optional } from '@nestjs/common';
import { spawn } from 'child_process';
import { VoiceService } from '../voice/voice.service';
import {
  AudioStackService,
  type AsrLineRequest,
  type AudioMixOutcome,
  type AudioStaging,
} from './audio-stack.service';
import { readCheck } from './video/read-check';
import type { AudioCueSheet } from './video/audio-cue-sheet';
import { isDeadlineError } from './video-reliability';

/**
 * 确定性门禁：只看数据，不请模型。
 *
 * 与视觉 QA（`RENDERED_QA_VERSION`）分开版本号：那边评"画面好不好"，这边量
 * "字幕停多久、声音落点偏几帧、旁白有没有念错、响度对不对、有没有黑场"。
 * 每个门禁独立 `off | warn | block`，默认全 off——先有证据，再决定是否拦。
 *
 * 三条纪律：
 * - 跑不起来（worker 不可用、ffmpeg 缺失、模型没装）算失败，不算通过：block 模式下拦。
 * - 取消/超时不是门禁失败，必须原样上抛让任务停下。
 * - 证据里同时留"逐字判定"与"拼音判定"，同音字为什么放行查得到。
 */

export const DETERMINISTIC_QA_VERSION = 1;

export type GateMode = 'off' | 'warn' | 'block';

export type DeterministicGateName = 'readcheck' | 'cuecheck' | 'asr' | 'loudness' | 'blackdetect';

const GATE_ENV: Record<DeterministicGateName, string> = {
  readcheck: 'VIDEO_READCHECK',
  cuecheck: 'VIDEO_CUECHECK',
  asr: 'VIDEO_ASR_CHECK',
  loudness: 'VIDEO_LOUDNESS_CHECK',
  blackdetect: 'VIDEO_BLACKDETECT',
};

export class VideoDeterministicGateError extends Error {
  constructor(
    readonly gates: DeterministicGateName[],
    message: string,
    /** 拦截时也带着证据：不然被拦的任务查不到是哪一条、差多少。 */
    readonly evidence?: DeterministicGatesEvidence,
  ) {
    super(message);
    this.name = 'VideoDeterministicGateError';
  }
}

export type DeterministicGatesEvidence = {
  version: number;
  modes: Record<DeterministicGateName, GateMode>;
  readcheck: Record<string, any> | null;
  cuecheck: Record<string, any> | null;
  asr: Record<string, any> | null;
  loudness: Record<string, any> | null;
  blackdetect: Record<string, any> | null;
  /** 没过的门禁（不论模式） */
  failed: DeterministicGateName[];
  /** 当前配置下不适用、因此没跑的门禁（例如声音栈关着时的响度/落点） */
  skipped: DeterministicGateName[];
  /** block 模式下没过的门禁：非空即失败 */
  blocking: DeterministicGateName[];
};

@Injectable()
export class DeterministicGatesService {
  private readonly logger = new Logger(DeterministicGatesService.name);

  constructor(
    private readonly voiceService: VoiceService,
    @Optional() private readonly audioStack?: AudioStackService,
  ) {}

  mode(name: DeterministicGateName): GateMode {
    const raw = String(process.env[GATE_ENV[name]] || 'off').trim().toLowerCase();
    return raw === 'warn' || raw === 'block' ? raw : 'off';
  }

  modes(): Record<DeterministicGateName, GateMode> {
    return {
      readcheck: this.mode('readcheck'),
      cuecheck: this.mode('cuecheck'),
      asr: this.mode('asr'),
      loudness: this.mode('loudness'),
      blackdetect: this.mode('blackdetect'),
    };
  }

  hasEnabledGates(): boolean {
    return Object.values(this.modes()).some((mode) => mode !== 'off');
  }

  /** 需要 worker（产物根暂存 + HTTP）的门禁 */
  needsWorker(): boolean {
    return this.mode('asr') !== 'off';
  }

  async run(input: {
    /** 引擎没给 cue 表时为 null/undefined：只有不依赖 cue 的门禁能跑，其余记 skipped */
    cueSheet?: AudioCueSheet | null;
    staging: AudioStaging | null;
    /** 最终成片（声音栈应用后） */
    filmPath: string;
    audio: AudioMixOutcome;
    signal?: AbortSignal;
  }): Promise<DeterministicGatesEvidence> {
    const modes = this.modes();
    const evidence: DeterministicGatesEvidence = {
      version: DETERMINISTIC_QA_VERSION,
      modes,
      readcheck: null,
      cuecheck: null,
      asr: null,
      loudness: null,
      blackdetect: null,
      failed: [],
      skipped: [],
      blocking: [],
    };

    const evaluate = async (name: DeterministicGateName, run: () => Promise<Record<string, any>>) => {
      if (modes[name] === 'off') return;
      try {
        const result = await run();
        (evidence as any)[name] = result;
        // "不适用"既不是通过也不是失败：声音栈被配置关掉时，响度/落点根本没有可比对象。
        if (result.skipped === true) evidence.skipped.push(name);
        else if (result.passed === false) evidence.failed.push(name);
      } catch (error: any) {
        if (isDeadlineError(error)) throw error;
        this.logger.warn(`[deterministicGates] ${name} could not run: ${error?.message || error}`);
        (evidence as any)[name] = {
          ran: false,
          passed: false,
          error: String(error?.message || error),
        };
        evidence.failed.push(name);
      }
    };

    await evaluate('readcheck', async () => this.runReadcheck(input.cueSheet));
    await evaluate('asr', async () => this.runAsr(input));
    await evaluate('cuecheck', async () => this.runCuecheck(input.audio));
    await evaluate('loudness', async () => this.runLoudness(input.filmPath, input.audio));
    await evaluate('blackdetect', async () => this.runBlackdetect(input.filmPath));

    evidence.blocking = evidence.failed.filter((name) => modes[name] === 'block');
    if (evidence.blocking.length > 0) {
      throw new VideoDeterministicGateError(
        evidence.blocking,
        `deterministic gates failed: ${evidence.blocking.join(', ')}`,
        evidence,
      );
    }
    if (evidence.failed.length > 0) {
      this.logger.warn(`[deterministicGates] warn-only failures: ${evidence.failed.join(', ')}`);
    }
    return evidence;
  }

  private async runReadcheck(cueSheet: AudioCueSheet | null | undefined): Promise<Record<string, any>> {
    if (!cueSheet) {
      return { ran: false, skipped: true, reason: 'no-cue-sheet' };
    }
    const result = readCheck(cueSheet);
    // 一页都没量到不等于"字幕没问题"：没有可验对象必须记不适用。
    if (result.pages.length === 0) {
      return {
        ran: false,
        skipped: true,
        reason: 'no-subtitle-timeline',
        scenesWithoutSubtitles: result.scenesWithoutSubtitles,
      };
    }
    return {
      ran: true,
      passed: result.passed,
      pages: result.pages.length,
      scenesWithoutSubtitles: result.scenesWithoutSubtitles,
      violations: result.violations.slice(0, 20).map((page) => ({
        sceneId: page.sceneId,
        pageIndex: page.pageIndex,
        chars: page.chars,
        requiredFrames: page.requiredFrames,
        actualFrames: page.actualFrames,
        shortfallFrames: page.shortfallFrames,
      })),
      violationCount: result.violations.length,
    };
  }

  private async runAsr(input: {
    cueSheet?: AudioCueSheet | null;
    staging: AudioStaging | null;
    signal?: AbortSignal;
  }): Promise<Record<string, any>> {
    const fps = input.cueSheet && input.cueSheet.fps > 0 ? input.cueSheet.fps : 30;
    const lines: AsrLineRequest[] = (input.cueSheet?.scenes || [])
      .map((scene, index) => ({ scene, index }))
      .filter(({ scene }) => scene.narration.trim().length > 0)
      .map(({ scene, index }) => ({
        lineId: `s${index + 1}`,
        sceneId: scene.sceneId,
        text: this.voiceService.sanitizeForSpeech(scene.narration),
        startSec: scene.startFrame / fps,
        durationSec: scene.durationFrames / fps,
      }))
      .filter((line) => line.text.length > 0);

    // 没有旁白可回环：不适用，而不是"没东西可错所以通过"。
    if (lines.length === 0) {
      return { ran: false, skipped: true, reason: 'no-narration' };
    }
    if (!this.audioStack?.isWorkerConfigured) {
      return { ran: false, passed: false, error: 'audio worker is not configured' };
    }
    if (!input.staging) {
      return { ran: false, passed: false, error: 'no staged narration film' };
    }

    const outcome = await this.audioStack.runAsrCheck({
      staging: input.staging,
      lines,
      label: `asr-${Date.now()}`,
      signal: input.signal,
    });
    if (!outcome.ran) {
      return { ran: false, passed: false, reason: outcome.reason || 'not-run' };
    }
    return {
      ran: true,
      passed: outcome.passed === true,
      mismatches: outcome.mismatches,
      model: outcome.model,
      lang: outcome.lang,
      threshold: outcome.threshold,
      lines: outcome.lines.map((line) => ({
        sceneId: line.sceneId,
        want: line.want,
        got: line.got,
        charOk: line.ok,
        why: line.why,
        pinyinOk: line.pinyin?.ok,
        passed: line.passed,
      })),
    };
  }

  private async runCuecheck(audio: AudioMixOutcome): Promise<Record<string, any>> {
    if (!audio.applied || !audio.result) {
      return this.notApplied(audio);
    }
    const summary = audio.result.cueSummary || {};
    // 一个 cue 都没有：不适用。空集合"没有超差项"不是通过。
    if ((Number(summary.total) || 0) === 0) {
      return { ran: false, skipped: true, reason: 'no-cues' };
    }
    const tolerance = this.number(process.env.VIDEO_CUECHECK_TOLERANCE_FRAMES, 2, 0, 30);
    const cues = Array.isArray(audio.result.cues) ? audio.result.cues : [];
    const violations = cues
      .map((cue: any) => ({
        frame: Number(cue?.frame) || 0,
        kind: String(cue?.kind ?? ''),
        key: String(cue?.key ?? ''),
        deviationFrames: Number(cue?.measurement?.deviationFrames),
        measured: cue?.measurement?.audible === true,
      }))
      .filter((cue: any) => cue.measured && Math.abs(cue.deviationFrames) > tolerance);

    // 没被测到的 cue 不等于错：键不在映射表里本来就不发声（worker 记 skipped）。
    const passed = violations.length === 0;
    return {
      ran: true,
      passed,
      toleranceFrames: tolerance,
      total: Number(summary.total) || 0,
      measured: Number(summary.measured) || 0,
      skipped: Number(summary.skipped) || 0,
      masked: Number(summary.masked) || 0,
      silent: Number(summary.silent) || 0,
      maxAbsDeviationFrames: Number(summary.maxAbsDeviationFrames) || 0,
      violations: violations.slice(0, 20),
    };
  }

  private async runLoudness(filmPath: string, audio: AudioMixOutcome): Promise<Record<string, any>> {
    const target = audio.result?.mastering;
    if (!audio.applied || !target) {
      return this.notApplied(audio);
    }
    const tolerance = this.number(process.env.VIDEO_LOUDNESS_TOLERANCE_LU, 1, 0, 6);
    const peakTolerance = this.number(process.env.VIDEO_LOUDNESS_PEAK_TOLERANCE_DB, 1, 0, 6);
    const { stderr } = await this.runFfmpeg([
      '-hide_banner',
      '-nostats',
      '-i',
      filmPath,
      '-map',
      '0:a:0',
      '-af',
      'ebur128=peak=true',
      '-f',
      'null',
      '-',
    ]);
    const measuredLufs = this.lastNumber(stderr, /I:\s+(-?\d+(?:\.\d+)?) LUFS/);
    const measuredLra = this.lastNumber(stderr, /LRA:\s+(-?\d+(?:\.\d+)?) LU/);
    const measuredPeak = this.lastNumber(stderr, /Peak:\s+(-?\d+(?:\.\d+)?) dBFS/);
    if (measuredLufs === undefined) {
      return { ran: false, passed: false, error: 'ebur128 produced no integrated loudness' };
    }
    const targetLufs = Number(target.targetLufs);
    const targetPeak = Number(target.targetTruePeakDb);
    const passed =
      Math.abs(measuredLufs - targetLufs) <= tolerance &&
      (measuredPeak === undefined || measuredPeak <= targetPeak + peakTolerance);
    return {
      ran: true,
      passed,
      toleranceLu: tolerance,
      peakToleranceDb: peakTolerance,
      targetLufs,
      measuredLufs,
      targetTruePeakDb: targetPeak,
      measuredTruePeakDb: measuredPeak,
      measuredLra,
    };
  }

  private async runBlackdetect(filmPath: string): Promise<Record<string, any>> {
    const minSec = this.number(process.env.VIDEO_BLACKDETECT_MIN_SEC, 0.5, 0.1, 10);
    const { stderr } = await this.runFfmpeg([
      '-hide_banner',
      '-nostats',
      '-i',
      filmPath,
      '-map',
      '0:v:0',
      '-vf',
      `blackdetect=d=${minSec}:pic_th=0.98:pix_th=0.10`,
      '-an',
      '-f',
      'null',
      '-',
    ]);
    const intervals: Array<{ start: number; end: number; duration: number }> = [];
    const pattern = /black_start:([\d.]+) black_end:([\d.]+) black_duration:([\d.]+)/g;
    for (let match = pattern.exec(stderr); match; match = pattern.exec(stderr)) {
      intervals.push({
        start: Number(match[1]),
        end: Number(match[2]),
        duration: Number(match[3]),
      });
    }
    return {
      ran: true,
      passed: intervals.length === 0,
      minSec,
      intervals: intervals.slice(0, 20),
    };
  }

  /**
   * 依赖声音栈的门禁在"没应用"时的统一口径。
   * 两种"没应用"必须分开：配置关掉是不适用（skip）；开关开着却降级了，是成片真的缺母带（fail）。
   */
  private notApplied(audio: AudioMixOutcome): Record<string, any> {
    if (audio.degradedTo) {
      return {
        ran: false,
        passed: false,
        reason: 'audio-stack-degraded',
        error: audio.reason || audio.degradedTo,
      };
    }
    return { ran: false, skipped: true, reason: audio.reason || 'audio-stack-disabled' };
  }

  private lastNumber(text: string, pattern: RegExp): number | undefined {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let value: number | undefined;
    for (let match = global.exec(text); match; match = global.exec(text)) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) value = parsed;
    }
    return value;
  }

  private ffmpegPath(): string | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const binary = require('ffmpeg-static');
      if (typeof binary === 'string' && binary.trim()) return binary;
    } catch {
      // fall through to env
    }
    const fromEnv = String(process.env.FFMPEG_PATH || '').trim();
    return fromEnv || null;
  }

  private runFfmpeg(args: string[], signal?: AbortSignal): Promise<{ code: number; stderr: string }> {
    const binary = this.ffmpegPath();
    if (!binary) throw new Error('ffmpeg not available (ffmpeg-static / FFMPEG_PATH)');
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const child = spawn(binary, args, { windowsHide: true });
      let stderr = '';
      let settled = false;
      const finish = (error?: Error, code = -1) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve({ code, stderr });
      };
      const onAbort = () => {
        child.kill('SIGKILL');
        finish(signal?.reason instanceof Error ? signal.reason : new Error('ffmpeg cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderr += String(chunk);
      });
      child.on('error', (error) => finish(error));
      child.on('close', (code) => finish(undefined, code ?? -1));
    });
  }

  private number(raw: string | undefined, fallback: number, min: number, max: number): number {
    const value = Number(raw);
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }
}
