import { spawn, type ChildProcess } from 'child_process';

export type RunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Bytes of stdout/stderr kept; the rest is dropped (the tools we run are not chatty). */
  maxOutputBytes?: number;
};

export type RunResult = { code: number; stdout: string; stderr: string };

export class ProcessCancelledError extends Error {
  constructor(message = 'process cancelled') {
    super(message);
    this.name = 'ProcessCancelledError';
  }
}

/** Kill the child and everything it spawned (ffmpeg/mux.sh start grandchildren). */
export function killTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

export function runProcess(command: string, args: string[], options: RunOptions = {}): Promise<RunResult> {
  const maxOutput = options.maxOutputBytes ?? 2 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new ProcessCancelledError());
      return;
    }
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      killTree(child);
      finish(() => reject(new ProcessCancelledError()));
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          killTree(child);
          finish(() => reject(new Error(`${command} timed out after ${options.timeoutMs}ms`)));
        }, options.timeoutMs)
      : (undefined as unknown as NodeJS.Timeout);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxOutput) stdout += chunk.toString();
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxOutput) stderr += chunk.toString();
    });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => resolve({ code: code ?? -1, stdout, stderr })));
  });
}
