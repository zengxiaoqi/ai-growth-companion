import { createHash } from 'crypto';
import { promises as fs, createReadStream } from 'fs';
import * as path from 'path';
import { runProcess } from './runner';

export type FrameRecord = { frame: number; file: string; bytes: number; sha256: string };

export type BlenderManifest = {
  schemaVersion: number;
  jobId: string;
  templateId: string;
  assetSetVersion: string;
  blenderVersion: string;
  templateBlenderVersion?: string;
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
  frames: FrameRecord[];
  elapsedSec: number;
  secondsPerFrame: number;
  renderedAt: string;
};

export type PreviewInfo = {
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

export async function sha256File(file: string): Promise<string> {
  const digest = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on('data', (chunk) => digest.update(chunk as Buffer));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return digest.digest('hex');
}

export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await fs.rename(tmp, file);
}

export function sequenceDigest(frames: FrameRecord[]): string {
  return createHash('sha256')
    .update(frames.map((frame) => frame.sha256).join('\n'), 'ascii')
    .digest('hex');
}

/**
 * Re-reads the manifest and every frame from disk. A render that exited 0 but wrote an
 * incomplete or corrupted sequence must never be published as a success.
 */
export async function verifyBlenderManifest(
  framesDir: string,
  job: {
    jobId: string;
    templateId: string;
    assetSetVersion: string;
    width: number;
    height: number;
    durationFrames: number;
    samples: number;
    seed: number;
  },
  verifyHashes: boolean,
): Promise<BlenderManifest> {
  const manifestPath = path.join(framesDir, 'manifest.json');
  let manifest: BlenderManifest;
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as BlenderManifest;
  } catch (error) {
    throw new Error(`manifest.json missing or unreadable: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (manifest.schemaVersion !== 1) throw new Error(`unexpected manifest schemaVersion: ${manifest.schemaVersion}`);
  if (manifest.jobId !== job.jobId) throw new Error(`manifest jobId ${manifest.jobId} != ${job.jobId}`);
  if (manifest.templateId !== job.templateId) throw new Error('manifest templateId mismatch');
  if (manifest.assetSetVersion !== job.assetSetVersion) throw new Error('manifest assetSetVersion mismatch');
  if (manifest.width !== job.width || manifest.height !== job.height) throw new Error('manifest resolution mismatch');
  if (manifest.fps !== 30) throw new Error(`manifest fps ${manifest.fps} != 30`);
  if (manifest.samples !== job.samples || manifest.seed !== job.seed) throw new Error('manifest render settings mismatch');
  if (manifest.durationFrames !== job.durationFrames) throw new Error('manifest durationFrames mismatch');
  if (manifest.partial) throw new Error('refusing to publish a partial render');
  if (manifest.frameCount !== job.durationFrames) {
    throw new Error(`manifest frameCount ${manifest.frameCount} != ${job.durationFrames}`);
  }
  if (!Array.isArray(manifest.frames) || manifest.frames.length !== job.durationFrames) {
    throw new Error('manifest frame list length mismatch');
  }

  let totalBytes = 0;
  for (let index = 0; index < manifest.frames.length; index += 1) {
    const record = manifest.frames[index];
    const expectedNumber = index + 1;
    const expectedFile = `frame-${String(expectedNumber).padStart(4, '0')}.png`;
    if (record.frame !== expectedNumber || record.file !== expectedFile) {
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
  const digest = sequenceDigest(manifest.frames);
  if (manifest.sequenceSha256 !== digest) throw new Error('manifest sequenceSha256 mismatch');
  return manifest;
}

export async function encodePreview(
  framesDir: string,
  outFile: string,
  frames: number,
  ffmpeg: string,
  signal?: AbortSignal,
): Promise<void> {
  const result = await runProcess(
    ffmpeg,
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      '30',
      '-start_number',
      '1',
      '-i',
      path.join(framesDir, 'frame-%04d.png'),
      '-frames:v',
      String(frames),
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '18',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outFile,
    ],
    { signal, timeoutMs: 30 * 60 * 1000, maxOutputBytes: 64 * 1024 },
  );
  if (result.code !== 0) {
    throw new Error(`ffmpeg preview encode failed (${result.code}): ${(result.stderr || result.stdout).trim()}`);
  }
}

type ProbeStream = { codec_name?: string; width?: number; height?: number; pix_fmt?: string; nb_read_frames?: string };
type ProbeFormat = { duration?: string };

export async function probePreview(
  file: string,
  ffprobe: string,
  expected: { width: number; height: number; frames: number },
  signal?: AbortSignal,
): Promise<Omit<PreviewInfo, 'file' | 'bytes' | 'sha256'>> {
  const result = await runProcess(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-count_frames',
      '-show_entries',
      'stream=codec_name,width,height,pix_fmt,nb_read_frames',
      '-show_entries',
      'format=duration',
      '-of',
      'json',
      file,
    ],
    { signal, timeoutMs: 10 * 60 * 1000, maxOutputBytes: 64 * 1024 },
  );
  if (result.code !== 0) throw new Error(`ffprobe failed (${result.code}): ${result.stderr.trim()}`);
  const parsed = JSON.parse(result.stdout) as { streams?: ProbeStream[]; format?: ProbeFormat };
  const stream = parsed.streams?.[0];
  if (!stream) throw new Error('ffprobe returned no video stream');
  const frames = Number(stream.nb_read_frames);
  if (stream.codec_name !== 'h264') throw new Error(`preview codec ${stream.codec_name} != h264`);
  if (stream.pix_fmt !== 'yuv420p') throw new Error(`preview pix_fmt ${stream.pix_fmt} != yuv420p`);
  if (stream.width !== expected.width || stream.height !== expected.height) throw new Error('preview resolution mismatch');
  if (frames !== expected.frames) throw new Error(`preview frame count ${frames} != ${expected.frames}`);
  const durationSec = Number(parsed.format?.duration);
  if (!Number.isFinite(durationSec) || Math.abs(durationSec - expected.frames / 30) > 0.25) {
    throw new Error(`preview duration ${durationSec}s does not match ${expected.frames} frames @ 30fps`);
  }
  return {
    codec: 'h264',
    width: expected.width,
    height: expected.height,
    pixFmt: 'yuv420p',
    frames,
    durationSec: Math.round(durationSec * 1000) / 1000,
  };
}
