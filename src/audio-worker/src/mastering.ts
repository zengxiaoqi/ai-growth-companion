import { promises as fs } from 'fs';

/**
 * The mastering targets are hard-coded in the vendored mux.sh (loudnorm=I=..:TP=..:LRA=..),
 * so the worker reads them from that file instead of keeping a second copy that can drift.
 */
export type MasterTarget = { lufs: number; truePeakDb: number; lra: number };

const LOUDNORM = /loudnorm=I=(-?\d+(?:\.\d+)?):TP=(-?\d+(?:\.\d+)?):LRA=(\d+(?:\.\d+)?)/;

export async function readMasterTarget(muxScript: string): Promise<MasterTarget> {
  const text = await fs.readFile(muxScript, 'utf8');
  const match = LOUDNORM.exec(text);
  if (!match) {
    throw new Error(`cannot read loudnorm targets from ${muxScript}`);
  }
  return { lufs: Number(match[1]), truePeakDb: Number(match[2]), lra: Number(match[3]) };
}
