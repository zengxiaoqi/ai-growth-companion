import { spawn } from 'child_process';

/**
 * 成片的真实帧率与总帧数。
 *
 * 只有"引擎没给 cue 表"的路径需要它：母带、配乐铺底和门禁都得知道成片有多长，
 * 而 worker 的 job 契约要求 `durationFrames >= 1`。拿不到就返回 null，由调用方
 * 整段跳过——宁可不出声，也不拿一个猜出来的时长去铺底。
 */

export type FilmTiming = { fps: number; durationFrames: number };

const PROBE_TIMEOUT_MS = 10_000;

/** "30/1" → 30；"0/0"、空串、非数字一律返回 null。 */
export function parseFrameRate(raw: unknown): number | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const [numerator, denominator] = text.split('/');
  const num = Number(numerator);
  const den = denominator === undefined ? 1 : Number(denominator);
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return null;
  const fps = num / den;
  return Number.isFinite(fps) && fps > 0 ? fps : null;
}

/** 优先用容器里的帧数；没有就用时长 × 帧率换算。两者都不可信时返回 null。 */
export function resolveDurationFrames(
  stream: { nb_frames?: unknown; duration?: unknown },
  fps: number,
): number | null {
  const nbFrames = Number(stream?.nb_frames);
  if (Number.isFinite(nbFrames) && nbFrames >= 1) return Math.round(nbFrames);
  const seconds = Number(stream?.duration);
  if (Number.isFinite(seconds) && seconds > 0) {
    const frames = Math.round(seconds * fps);
    return frames >= 1 ? frames : null;
  }
  return null;
}

export function probeFilmTiming(filmPath: string, signal?: AbortSignal): Promise<FilmTiming | null> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let settled = false;
    let stdout = '';
    let child: ReturnType<typeof spawn> | undefined;
    const finish = (error?: Error, timing?: FilmTiming | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(timing ?? null);
    };
    const onAbort = () => {
      child?.kill('SIGKILL');
      finish(signal?.reason instanceof Error ? signal.reason : new Error('film probe cancelled'));
    };
    const timer = setTimeout(() => {
      child?.kill('SIGKILL');
      finish();
    }, PROBE_TIMEOUT_MS);

    try {
      child = spawn(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=avg_frame_rate,nb_frames,duration',
          '-of',
          'json',
          filmPath,
        ],
        { windowsHide: true },
      );
    } catch {
      finish();
      return;
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout += String(chunk);
    });
    child.on('error', () => finish());
    child.on('close', () => {
      try {
        const parsed = JSON.parse(stdout || '{}');
        const stream = Array.isArray(parsed?.streams) ? parsed.streams[0] : null;
        const fps = parseFrameRate(stream?.avg_frame_rate);
        if (!fps) return finish();
        const durationFrames = resolveDurationFrames(stream ?? {}, fps);
        if (!durationFrames) return finish();
        finish(undefined, { fps, durationFrames });
      } catch {
        finish();
      }
    });
  });
}
