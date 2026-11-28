import { EventEmitter } from 'events';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import {
  readCompleteStillsEvidence,
  RenderStillsTool,
  validateCandidateFrames,
} from '../../src/agent-framework/tools/impl/render-stills';
import { validateAuthorTaskDir } from '../../src/modules/learning/video/author-contract';

jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../src/modules/learning/video/author-contract', () => ({
  validateAuthorTaskDir: jest.fn(),
}));

const hash = (value: string) => createHash('sha1').update(value).digest('hex');
const context = () => ({ ageGroup: '5-6' as const, conversationId: 'stills-test', extra: {} });

describe('RenderStillsTool candidate-scoped checkpoints', () => {
  let root: string;
  let remotionDir: string;
  let taskDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-stills-checkpoint-'));
    remotionDir = path.join(root, 'remotion');
    taskDir = path.join(root, '.generated', 'remotion-tasks', 'task');
    sourcePath = path.join(taskDir, 'GeneratedLesson.tsx');
    const cli = path.join(remotionDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    await fs.mkdir(path.dirname(cli), { recursive: true });
    await fs.mkdir(taskDir, { recursive: true });
    await fs.writeFile(cli, '');
    await fs.writeFile(path.join(taskDir, 'index.ts'), 'export {};');
    await fs.writeFile(sourcePath, 'export const lesson = "original";');
    await fs.writeFile(path.join(taskDir, 'props.json'), '{"scenes":[]}');
    (validateAuthorTaskDir as jest.Mock).mockResolvedValue({ ok: true, errors: [] });
    jest.spyOn(RenderStillsTool.prototype as any, 'findRemotionRoot').mockReturnValue(remotionDir);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  function mockRender(options: { failFrame?: number; mutateSource?: string } = {}) {
    (spawn as jest.Mock).mockImplementation((_executable: string, args: string[]) => {
      const child = new EventEmitter() as any;
      child.stderr = new EventEmitter();
      child.kill = jest.fn();
      const frame = Number(args.find((arg) => arg.startsWith('--frame='))?.slice(8));
      process.nextTick(async () => {
        try {
          await fs.mkdir(path.dirname(args[4]), { recursive: true });
          await fs.writeFile(args[4], `${await fs.readFile(sourcePath, 'utf-8')}\nframe=${frame}`);
          if (options.mutateSource) await fs.writeFile(sourcePath, options.mutateSource);
          child.emit('close', frame === options.failFrame ? 1 : 0);
        } catch (error) {
          child.emit('error', error);
        }
      });
      return child;
    });
  }

  it('persists rounds across tool instances and never overwrites an accepted candidate frame', async () => {
    mockRender();
    const first = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0, 12] },
      context(),
    );
    expect(first.error).toBeUndefined();
    expect(first.success).toBe(true);
    const firstData = first.data as any;
    expect(firstData.roundsUsed).toBe(1);
    expect(firstData.candidateId).toBe(
      `candidate-${hash('export const lesson = "original";').slice(0, 10)}`,
    );
    const firstEvidence = await readCompleteStillsEvidence(taskDir, firstData.manifestPath);
    expect(firstEvidence).toMatchObject({
      candidateId: firstData.candidateId,
      sourceHash: firstData.sourceHash,
      propsHash: firstData.propsHash,
      round: 1,
      frameNumbers: [0, 12],
      frames: firstData.frames,
    });
    const originalFrame = await fs.readFile(firstData.frames[0], 'utf-8');

    await fs.writeFile(sourcePath, 'export const lesson = "rejected-repair";');
    const second = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    expect(second.success).toBe(true);
    const secondData = second.data as any;
    expect(secondData.roundsUsed).toBe(2);
    expect(secondData.candidateId).not.toBe(firstData.candidateId);
    expect(secondData.frames[0]).not.toBe(firstData.frames[0]);
    expect(await fs.readFile(firstData.frames[0], 'utf-8')).toBe(originalFrame);
    expect(await fs.readFile(secondData.frames[0], 'utf-8')).toContain('rejected-repair');
    expect(await readCompleteStillsEvidence(taskDir, firstData.manifestPath)).not.toBeNull();

    const exhausted = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    expect(exhausted).toMatchObject({
      success: false,
      error: expect.stringContaining('budget exhausted'),
    });
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it('cleans an incomplete repair without publishing it or consuming the retry round', async () => {
    mockRender();
    const first = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    const firstData = first.data as any;
    const originalFrame = await fs.readFile(firstData.frames[0], 'utf-8');
    await fs.writeFile(sourcePath, 'export const lesson = "repair";');

    mockRender({ failFrame: 12 });
    const failed = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0, 12] },
      context(),
    );
    expect(failed.success).toBe(false);
    expect(await fs.readFile(firstData.frames[0], 'utf-8')).toBe(originalFrame);
    const repairDir = path.join(
      taskDir,
      'stills',
      'candidates',
      `candidate-${hash('export const lesson = "repair";')}`,
    );
    expect(await fs.readdir(repairDir)).toEqual([]);

    mockRender();
    const retry = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    expect(retry.data).toMatchObject({ roundsUsed: 2, roundsLeft: 0 });
    expect(spawn).toHaveBeenCalledTimes(4);
  });

  it('renders full multi-scene coverage and rejects oversized requests without truncation', async () => {
    mockRender();
    const frames = Array.from({ length: 32 }, (_, index) => index * 2);
    const result = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames },
      context(),
    );
    expect(result.success).toBe(true);
    const evidence = await readCompleteStillsEvidence(taskDir, (result.data as any).manifestPath);
    expect(evidence?.frameNumbers).toEqual(frames);
    expect(spawn).toHaveBeenCalledTimes(32);

    const oversized = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [...frames, 64] },
      context(),
    );
    expect(oversized).toMatchObject({
      success: false,
      error: expect.stringContaining('at most 32'),
    });
    expect(spawn).toHaveBeenCalledTimes(32);
  });

  it('rejects missing checkpoint frames and frames scoped to another source candidate', async () => {
    mockRender();
    const result = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    const data = result.data as any;
    await expect(
      validateCandidateFrames(taskDir, data.candidateId, data.sourceHash, [data.frames[0]]),
    ).resolves.toEqual([data.frames[0]]);

    const otherHash = hash('another source');
    await expect(
      validateCandidateFrames(taskDir, `candidate-${otherHash.slice(0, 10)}`, otherHash, [
        data.frames[0],
      ]),
    ).rejects.toThrow(/unscoped frame/);

    await fs.rm(data.frames[0]);
    await expect(
      validateCandidateFrames(taskDir, data.candidateId, data.sourceHash, [data.frames[0]]),
    ).rejects.toThrow(/frame is missing/);
    expect(await readCompleteStillsEvidence(taskDir, data.manifestPath)).toBeNull();
  });

  it('does not publish frames if the authored source changes during rendering', async () => {
    mockRender({ mutateSource: 'export const lesson = "changed-after-render";' });
    const result = await new RenderStillsTool().execute(
      { taskDir, compositionId: 'Lesson', frames: [0] },
      context(),
    );
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining('source or props changed'),
    });
    const candidatesDir = path.join(taskDir, 'stills', 'candidates');
    for (const candidate of await fs.readdir(candidatesDir)) {
      expect(await fs.readdir(path.join(candidatesDir, candidate))).toEqual([]);
    }
  });

  it('keeps legacy checkpoint frames readable only when they still exist', async () => {
    const sourceHash = hash('legacy source');
    const candidateId = `candidate-${sourceHash.slice(0, 10)}`;
    const stillsDir = path.join(taskDir, 'stills');
    const legacy = path.join(stillsDir, 'round1-f0.png');
    await fs.mkdir(stillsDir, { recursive: true });
    await fs.writeFile(legacy, 'legacy');
    await expect(
      validateCandidateFrames(taskDir, candidateId, sourceHash, [legacy]),
    ).resolves.toEqual([legacy]);
    await fs.rm(legacy);
    await expect(
      validateCandidateFrames(taskDir, candidateId, sourceHash, [legacy]),
    ).rejects.toThrow(/frame is missing/);
  });
});
