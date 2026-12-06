import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { SubtitleHoldCut } from './subtitle-hold';

/**
 * 旁白静音拼接：按规划器给的切点，把一段静音插进配音里。
 *
 * 为什么不用 SSML <break>：实测 Edge TTS 对任何形式的 <break> 都直接拒单
 * （"The service refused the request: SSML is invalid"），控制组（同样的文本、
 * 不带 break）正常返回。所以停顿只能在音频上拼。
 *
 * 拼接方式：按切点把音频切成 N+1 段，段与段之间接一段 anullsrc 静音，再 concat。
 * 切点都在词与词之间（TTS 在那里本来就是低幅停顿），仍然在切口两侧各加 8ms 淡入
 * 淡出，避免 MP3 帧边界带来的爆音。
 */

const SAMPLE_RATE = 24000;
const FADE_SEC = 0.008;

export type SpliceSilenceOptions = {
  fps: number;
  /** 临时文件目录；缺省用系统临时目录 */
  workDir?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

/** 与门禁/抽帧同一套解析顺序：ffmpeg-static → FFMPEG_PATH。 */
export function resolveFfmpegBinary(): string | null {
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

/** 同一个切点出现多次时合并（总静音不变），并丢掉非正数的切点。 */
function normalizeCuts(cuts: SubtitleHoldCut[]): SubtitleHoldCut[] {
  const usable = (cuts || [])
    .filter((cut) => Number.isFinite(cut?.atTicks) && cut.atTicks > 0 && cut.gapFrames > 0)
    .sort((a, b) => a.atTicks - b.atTicks);
  const merged: SubtitleHoldCut[] = [];
  for (const cut of usable) {
    const last = merged[merged.length - 1];
    if (last && last.atTicks === cut.atTicks) last.gapFrames += cut.gapFrames;
    else merged.push({ atTicks: cut.atTicks, gapFrames: cut.gapFrames });
  }
  return merged;
}

function buildFilter(cuts: SubtitleHoldCut[], fps: number): string {
  const segments = cuts.length + 1;
  const split = Array.from({ length: segments }, (_, i) => `[s${i}]`).join('');
  const parts: string[] = [
    `[0:a]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=mono,asplit=${segments}${split}`,
  ];

  for (let i = 0; i < segments; i += 1) {
    const start = i === 0 ? 0 : cuts[i - 1].atTicks / 1e7;
    const end = i < cuts.length ? cuts[i].atTicks / 1e7 : null;
    const chain = [
      end === null ? `atrim=start=${start}` : `atrim=start=${start}:end=${end}`,
      'asetpts=PTS-STARTPTS',
    ];
    if (i > 0) chain.push(`afade=t=in:st=0:d=${FADE_SEC}`);
    // 段尾淡出用 areverse 反转后做淡入，省得先量这一段有多长
    if (i < cuts.length) chain.push(`areverse,afade=t=in:st=0:d=${FADE_SEC},areverse`);
    parts.push(`[s${i}]${chain.join(',')}[o${i}]`);
  }

  for (let i = 0; i < cuts.length; i += 1) {
    const seconds = cuts[i].gapFrames / fps;
    parts.push(
      `anullsrc=r=${SAMPLE_RATE}:cl=mono,atrim=end=${seconds},asetpts=PTS-STARTPTS[sl${i}]`,
    );
  }

  const concatInputs = Array.from({ length: segments }, (_, i) =>
    i < cuts.length ? `[o${i}][sl${i}]` : `[o${i}]`,
  ).join('');
  parts.push(`${concatInputs}concat=n=${segments * 2 - 1}:v=0:a=1[out]`);
  return parts.join(';');
}

/**
 * 在切点处插入静音，返回新的 MP3。没有切点时原样返回（不碰 ffmpeg）。
 * 拼接失败会抛错：调用方必须退回"不插静音"的原始时间轴，绝不能下发一份
 * 假设音频已经变长的字幕时间轴。
 */
export async function spliceNarrationSilence(
  buffer: Buffer,
  cuts: SubtitleHoldCut[],
  options: SpliceSilenceOptions,
): Promise<Buffer> {
  const normalized = normalizeCuts(cuts);
  if (normalized.length === 0) return buffer;

  const binary = resolveFfmpegBinary();
  if (!binary) throw new Error('ffmpeg not available (ffmpeg-static / FFMPEG_PATH)');

  const fps = options.fps > 0 ? options.fps : 30;
  const workDir = options.workDir || os.tmpdir();
  const stamp = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`;
  const inputPath = path.join(workDir, `narration-in-${stamp}.mp3`);
  const outputPath = path.join(workDir, `narration-out-${stamp}.mp3`);

  await fs.mkdir(workDir, { recursive: true });
  await fs.writeFile(inputPath, buffer);
  try {
    await runFfmpeg(
      binary,
      [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-filter_complex',
        buildFilter(normalized, fps),
        '-map',
        '[out]',
        '-c:a',
        'libmp3lame',
        '-ar',
        String(SAMPLE_RATE),
        '-ac',
        '1',
        '-b:a',
        '96k',
        outputPath,
      ],
      options,
    );
    const output = await fs.readFile(outputPath);
    if (output.length === 0) throw new Error('spliced narration is empty');
    return output;
  } finally {
    await fs.rm(inputPath, { force: true }).catch(() => undefined);
    await fs.rm(outputPath, { force: true }).catch(() => undefined);
  }
}

function runFfmpeg(
  binary: string,
  args: string[],
  options: SpliceSilenceOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const child = spawn(binary, args, { windowsHide: true });
    let stderr = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => {
      child.kill();
      finish(new Error('narration splice cancelled'));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`narration splice timed out after ${options.timeoutMs ?? 60_000}ms`));
    }, options.timeoutMs ?? 60_000);

    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
    child.on('close', (code) => {
      if (code === 0) finish();
      else finish(new Error(`ffmpeg splice exited ${code}: ${stderr.trim().slice(-400)}`));
    });
  });
}
