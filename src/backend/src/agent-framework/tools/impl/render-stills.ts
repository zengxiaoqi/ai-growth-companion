/**
 * RenderStillsTool — agent-remotion 闭环的"渲染静帧"面。
 *
 * 创作 agent 写完 GeneratedLesson.tsx 后调它渲 beat 边界静帧，再调 visualQa
 * 看帧修代码。契约校验先于渲染（静态禁项 + 真 tsc），违例错误回喂 agent。
 * 每个任务目录最多 2 轮静帧（首渲 + ≤1 轮修复），整轮共享总时间预算。
 */

import { Injectable, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { promises as fs, existsSync } from 'fs';
import * as path from 'path';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import type { ToolMetadata, ToolResult, ToolExecutionContext } from '../../core';
import { validateAuthorTaskDir } from '../../../modules/learning/video/author-contract';

type RenderStillsArgs = {
  taskDir: string;
  compositionId: string;
  frames: number[];
};

const MAX_STILLS_ROUNDS = 2;
const MAX_FRAMES_PER_ROUND = 32;
const STILL_TIMEOUT = 180_000;
const KILL_GRACE_MS = 2_000;
const STILLS_MANIFEST = 'manifest.json';

export type StillsFrameEvidence = {
  version: 1;
  renderId: string;
  candidateId: string;
  sourceHash: string;
  propsHash: string;
  round: number;
  frameNumbers: number[];
  frames: string[];
  createdAt: string;
};

function sha1(value: string | Buffer): string {
  return createHash('sha1').update(value).digest('hex');
}

function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return (
    Boolean(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function candidateIdForSource(sourceHash: string): string {
  return `candidate-${sourceHash.slice(0, 10)}`;
}

function candidateDirName(sourceHash: string): string {
  return `candidate-${sourceHash}`;
}

/**
 * A checkpoint must never point at another candidate's frames (or at a path
 * outside this task). Legacy top-level round*.png frames remain readable so an
 * otherwise valid pre-manifest checkpoint can still be resumed.
 */
export async function validateCandidateFrames(
  taskDir: string,
  candidateId: string,
  sourceHash: string,
  frames: unknown,
): Promise<string[]> {
  if (!/^[a-f0-9]{40}$/.test(sourceHash) || candidateId !== candidateIdForSource(sourceHash)) {
    throw new Error('checkpoint candidate/source hash mismatch');
  }
  if (!Array.isArray(frames) || !frames.length) {
    throw new Error(`checkpoint candidate ${candidateId} has no still frames`);
  }
  const stillsRoot = path.resolve(taskDir, 'stills');
  const candidateRoot = path.join(stillsRoot, 'candidates', candidateDirName(sourceHash));
  const validated: string[] = [];
  for (const frame of frames) {
    if (typeof frame !== 'string' || !path.isAbsolute(frame)) {
      throw new Error(`checkpoint candidate ${candidateId} has an invalid frame path`);
    }
    const resolved = path.resolve(frame);
    const legacyFrame =
      path.dirname(resolved) === stillsRoot && /^round\d+-f\d+\.png$/.test(path.basename(resolved));
    if (!isPathInside(candidateRoot, resolved) && !legacyFrame) {
      throw new Error(
        `checkpoint candidate ${candidateId} references an unscoped frame: ${resolved}`,
      );
    }
    const stat = await fs.stat(resolved).catch(() => null);
    if (!stat?.isFile()) {
      throw new Error(`checkpoint candidate ${candidateId} frame is missing: ${resolved}`);
    }
    validated.push(resolved);
  }
  return validated;
}

/** Read one atomically published round and verify its source/frame association. */
export async function readCompleteStillsEvidence(
  taskDir: string,
  manifestPath: unknown,
): Promise<StillsFrameEvidence | null> {
  try {
    if (typeof manifestPath !== 'string' || !manifestPath) return null;
    const candidatesRoot = path.resolve(taskDir, 'stills', 'candidates');
    const resolved = path.resolve(taskDir, manifestPath);
    if (path.basename(resolved) !== STILLS_MANIFEST || !isPathInside(candidatesRoot, resolved))
      return null;
    const attemptDir = path.dirname(resolved);
    const candidateDir = path.basename(path.dirname(attemptDir));
    const renderId = path.basename(attemptDir);
    const raw = JSON.parse(await fs.readFile(resolved, 'utf-8')) as Partial<StillsFrameEvidence>;
    if (
      raw.version !== 1 ||
      raw.renderId !== renderId ||
      !/^[a-f0-9]{40}$/.test(String(raw.sourceHash)) ||
      !/^[a-f0-9]{40}$/.test(String(raw.propsHash)) ||
      candidateDir !== candidateDirName(String(raw.sourceHash))
    )
      return null;
    const candidateId = candidateIdForSource(String(raw.sourceHash));
    if (
      raw.candidateId !== candidateId ||
      !Number.isInteger(raw.round) ||
      Number(raw.round) < 1 ||
      Number(raw.round) > MAX_STILLS_ROUNDS ||
      !/^round\d+-[a-f0-9-]{36}$/.test(renderId) ||
      raw.renderId !== `round${raw.round}-${renderId.slice(renderId.indexOf('-') + 1)}` ||
      !Array.isArray(raw.frameNumbers) ||
      !Array.isArray(raw.frames) ||
      raw.frameNumbers.length !== raw.frames.length ||
      !raw.frameNumbers.length ||
      raw.frameNumbers.length > MAX_FRAMES_PER_ROUND ||
      raw.frameNumbers.some((frame) => !Number.isInteger(frame) || Number(frame) < 0) ||
      typeof raw.createdAt !== 'string'
    )
      return null;
    const frames = await validateCandidateFrames(
      taskDir,
      candidateId,
      String(raw.sourceHash),
      raw.frames,
    );
    return {
      version: 1,
      renderId,
      candidateId,
      sourceHash: String(raw.sourceHash),
      propsHash: String(raw.propsHash),
      round: Number(raw.round),
      frameNumbers: raw.frameNumbers.map(Number),
      frames,
      createdAt: raw.createdAt,
    };
  } catch {
    return null;
  }
}

@Injectable()
@RegisterTool()
export class RenderStillsTool extends BaseTool<RenderStillsArgs> {
  private readonly logger = new Logger(RenderStillsTool.name);

  readonly metadata: ToolMetadata = {
    name: 'renderStills',
    description:
      '渲染当前 GeneratedLesson.tsx 的指定帧静帧（先过契约校验）。用于自检画面：渲帧→visualQa→修代码。每个任务最多 2 轮，整轮共享时间预算。',
    inputSchema: {
      type: 'object',
      properties: {
        taskDir: {
          type: 'string',
          description:
            '任务目录绝对路径（.generated/remotion-tasks/<task>，服务层在任务提示里给出）',
        },
        compositionId: { type: 'string', description: 'composition ID（任务提示里给出）' },
        frames: {
          type: 'array',
          items: { type: 'number' },
          description: '要渲染的帧号（0 起），最多 32 个；选 beat 中段而非转场边界',
        },
      },
      required: ['taskDir', 'compositionId', 'frames'],
    },
    concurrencySafe: false,
    readOnly: false,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  async execute(args: RenderStillsArgs, context: ToolExecutionContext): Promise<ToolResult> {
    context.abortSignal?.throwIfAborted();
    const taskDir = path.resolve(String(args?.taskDir || ''));
    const compositionId = String(args?.compositionId || '').trim();
    if (!taskDir || !compositionId) return this.fail('taskDir and compositionId are required');
    if (!taskDir.includes(`${path.sep}.generated${path.sep}remotion-tasks${path.sep}`)) {
      return this.fail('taskDir must be a .generated/remotion-tasks/<task> directory');
    }
    const frames = (Array.isArray(args?.frames) ? args.frames : [])
      .map((n) => Math.trunc(Number(n)))
      .filter((n) => Number.isFinite(n) && n >= 0);
    if (!frames.length) return this.fail('frames must be a non-empty array of frame numbers');
    if (frames.length > MAX_FRAMES_PER_ROUND) {
      return this.fail(`frames must contain at most ${MAX_FRAMES_PER_ROUND} frame numbers`);
    }

    const used = await this.readUsedStillsRounds(taskDir);
    if (used >= MAX_STILLS_ROUNDS) {
      return this.fail(
        `stills budget exhausted (${MAX_STILLS_ROUNDS} rounds). Finalize your answer now; do not render again.`,
      );
    }

    const remotionDir = this.findRemotionRoot();
    if (!remotionDir) return this.fail('Remotion project not found');

    const rawDeadline = (context.extra as Record<string, any> | undefined)?.authorDeadlineAt;
    const deadlineMs =
      typeof rawDeadline === 'number'
        ? rawDeadline
        : typeof rawDeadline === 'string'
          ? Date.parse(rawDeadline)
          : NaN;
    const remainingAuthorMs = Number.isFinite(deadlineMs) ? deadlineMs - Date.now() : Infinity;
    const totalBudgetMs = Math.max(
      0,
      Math.min(MAX_STILLS_ROUNDS * STILL_TIMEOUT, remainingAuthorMs),
    );
    const round = this.createRoundSignal(context.abortSignal, totalBudgetMs);
    const startedAt = Date.now();
    const out: string[] = [];
    let attemptDir: string | undefined;
    let published = false;
    try {
      round.signal.throwIfAborted();
      const entryPath = path.join(taskDir, 'index.ts');
      const sourcePath = path.join(taskDir, 'GeneratedLesson.tsx');
      const propsPath = path.join(taskDir, 'props.json');
      const [source, props] = await Promise.all([
        fs.readFile(sourcePath, 'utf-8'),
        fs.readFile(propsPath, 'utf-8'),
      ]);
      const sourceHash = sha1(source);
      const propsHash = sha1(props);
      const candidateId = candidateIdForSource(sourceHash);
      const sourceUnchanged = async () => {
        const [currentSource, currentProps] = await Promise.all([
          fs.readFile(sourcePath, 'utf-8'),
          fs.readFile(propsPath, 'utf-8'),
        ]);
        return sha1(currentSource) === sourceHash && sha1(currentProps) === propsHash;
      };
      const contract = await validateAuthorTaskDir(taskDir, remotionDir, round.signal);
      round.signal.throwIfAborted();
      if (!contract.ok) {
        return this.fail(
          `contract violation, fix GeneratedLesson.tsx:\n${contract.errors.join('\n')}`,
        );
      }
      if (!(await sourceUnchanged()))
        throw new Error('source or props changed during stills validation');

      const roundNumber = used + 1;
      const renderId = `round${roundNumber}-${randomUUID()}`;
      const candidateDir = path.join(taskDir, 'stills', 'candidates', candidateDirName(sourceHash));
      await fs.mkdir(candidateDir, { recursive: true });
      // A fresh attempt directory makes even a failed/repeated render immutable
      // with respect to frames already referenced by a checkpoint.
      attemptDir = path.join(candidateDir, renderId);
      await fs.mkdir(attemptDir);

      for (const frame of frames) {
        round.signal.throwIfAborted();
        const file = path.join(attemptDir, `f${frame}.png`);
        const run = await this.runStill(
          entryPath,
          compositionId,
          file,
          frame,
          propsPath,
          remotionDir,
          round.signal,
        );
        round.signal.throwIfAborted();
        if (!(await sourceUnchanged()))
          throw new Error('source or props changed during stills rendering');
        if (run.exitCode !== 0 || !existsSync(file)) {
          throw new Error(`remotion still failed at frame ${frame}: ${run.stderr.slice(0, 400)}`);
        }
        out.push(file);
        this.logger.log(`[renderStills] frame=${frame} elapsedMs=${run.durationMs} exitCode=${run.exitCode}`);
      }
      if (!(await sourceUnchanged()))
        throw new Error('source or props changed before stills were published');

      const manifestPath = path.join(attemptDir, STILLS_MANIFEST);
      const tempPath = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`;
      const manifest: StillsFrameEvidence = {
        version: 1,
        renderId,
        candidateId,
        sourceHash,
        propsHash,
        round: roundNumber,
        frameNumbers: [...frames],
        frames: out,
        createdAt: new Date().toISOString(),
      };
      await fs.writeFile(tempPath, JSON.stringify(manifest, null, 2), 'utf-8');
      await fs.rename(tempPath, manifestPath);
      published = true;
      const relativeManifestPath = path.relative(taskDir, manifestPath);
      this.logger.log(`[renderStills] ${taskDir} round ${roundNumber}: ${out.length} frames elapsedMs=${Date.now() - startedAt}`);
      return this.ok({
        frames: out,
        candidateId,
        sourceHash,
        propsHash,
        stillsRound: roundNumber,
        manifestPath: relativeManifestPath,
        roundsUsed: roundNumber,
        roundsLeft: MAX_STILLS_ROUNDS - roundNumber,
      });
    } catch (error: unknown) {
      if (attemptDir && !published) {
        await fs.rm(attemptDir, { recursive: true, force: true }).catch(() => {});
      }
      if (round.signal.aborted || (error as any)?.name === 'AbortError') {
        throw round.signal.reason ?? error;
      }
      return this.fail(error instanceof Error ? error.message : 'remotion still failed');
    } finally {
      round.dispose();
    }
  }

  /** Completed manifests are the durable budget; incomplete attempts are retryable. */
  private async readUsedStillsRounds(taskDir: string): Promise<number> {
    const stillsDir = path.join(taskDir, 'stills');
    let used = 0;
    try {
      const entries = await fs.readdir(stillsDir, { withFileTypes: true });
      for (const entry of entries) {
        const legacyRound = entry.isFile() ? /^round(\d+)-f\d+\.png$/.exec(entry.name) : null;
        if (legacyRound) used = Math.max(used, Number(legacyRound[1]));
      }
      const candidatesDir = path.join(stillsDir, 'candidates');
      for (const candidate of await fs
        .readdir(candidatesDir, { withFileTypes: true })
        .catch(() => [])) {
        if (!candidate.isDirectory()) continue;
        const candidatePath = path.join(candidatesDir, candidate.name);
        for (const attempt of await fs
          .readdir(candidatePath, { withFileTypes: true })
          .catch(() => [])) {
          if (!attempt.isDirectory()) continue;
          const manifest = await fs
            .readFile(path.join(candidatePath, attempt.name, STILLS_MANIFEST), 'utf-8')
            .then((raw) => JSON.parse(raw))
            .catch(() => null);
          if (Number.isInteger(manifest?.round) && manifest.round > 0)
            used = Math.max(used, manifest.round);
        }
      }
    } catch {
      // A missing/unreadable stills directory has no completed rounds.
    }
    return used;
  }

  /** One deadline covers the whole round; parent cancellation always wins immediately. */
  private createRoundSignal(
    parent: AbortSignal | undefined,
    budgetMs: number,
  ): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController();
    const onAbort = () =>
      controller.abort(parent?.reason ?? new DOMException('Render stills aborted', 'AbortError'));
    if (parent?.aborted) onAbort();
    else parent?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      controller.abort(
        new DOMException(`Render stills round budget (${budgetMs}ms) exhausted`, 'AbortError'),
      );
    }, budgetMs);
    return {
      signal: controller.signal,
      dispose: () => {
        clearTimeout(timer);
        parent?.removeEventListener('abort', onAbort);
      },
    };
  }

  private runStill(
    entryPath: string,
    compositionId: string,
    outPath: string,
    frame: number,
    propsPath: string,
    remotionDir: string,
    signal: AbortSignal,
  ): Promise<{ exitCode: number; stderr: string; durationMs: number }> {
    signal.throwIfAborted();
    // 与 RemotionRenderService.buildRemotionCliInvocation 同口径：node 直跑
    // remotion-cli.js。npx 在 Windows 上首次解析可挂起 >2min，且 shell:true
    // 对含空格路径有引号问题。
    const cliPath = path.join(remotionDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    if (!existsSync(cliPath)) {
      return Promise.resolve({ exitCode: 1, stderr: `remotion cli not found at ${cliPath}`, durationMs: 0 });
    }
    const chromePath = process.env.CHROME_PATH;
    const controller = new AbortController();
    const onParentAbort = () => controller.abort(signal.reason);
    if (signal.aborted) onParentAbort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
    const childSignal = controller.signal;
    const timeout = setTimeout(() => {
      const error = new Error(`remotion still timed out (${STILL_TIMEOUT}ms) at frame ${frame}`);
      error.name = 'TimeoutError';
      controller.abort(error);
    }, STILL_TIMEOUT);
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
      let stderr = '';
      let settled = false;
      let killTimer: NodeJS.Timeout | undefined;
      let closeTimer: NodeJS.Timeout | undefined;
      const proc = spawn(
        process.execPath,
        [
          cliPath,
          'still',
          entryPath,
          compositionId,
          outPath,
          `--frame=${frame}`,
          `--props=${propsPath}`,
          '--log=error',
          ...(chromePath && existsSync(chromePath) ? [`--browser-executable=${chromePath}`] : []),
        ],
        {
          cwd: remotionDir,
          env: { ...process.env },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
          signal: childSignal,
        },
      );
      const cleanup = () => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        clearTimeout(closeTimer);
        childSignal.removeEventListener('abort', onAbort);
        signal.removeEventListener('abort', onParentAbort);
      };
      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (childSignal.aborted) reject(childSignal.reason);
        else resolve({ exitCode, stderr, durationMs: Date.now() - startedAt });
      };
      const onAbort = () => {
        if (settled) return;
        this.logger.warn(`[renderStills] cancelled frame=${frame} pid=${proc.pid} elapsedMs=${Date.now() - startedAt}`);
        try {
          proc.kill('SIGTERM');
        } catch {
          /* process may already have exited */
        }
        killTimer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            /* process may already have exited */
          }
        }, KILL_GRACE_MS);
        closeTimer = setTimeout(() => finish(1), KILL_GRACE_MS);
      };
      childSignal.addEventListener('abort', onAbort, { once: true });
      if (childSignal.aborted) onAbort();
      proc.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      proc.on('error', (err) => {
        stderr += String(err?.message || err);
        if (!childSignal.aborted) finish(1);
      });
      proc.on('close', (code) => finish(code ?? 1));
    });
  }

  private findRemotionRoot(): string | null {
    const candidates = [
      path.join(process.cwd(), 'video-remotion'),
      path.join(process.cwd(), 'src', 'video-remotion'),
      path.join(process.cwd(), '..', 'video-remotion'),
    ];
    for (const candidate of candidates) {
      if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    }
    return null;
  }
}
