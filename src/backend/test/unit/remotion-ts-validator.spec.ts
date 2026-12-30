import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import {
  checkGeneratedFiles,
  checkStaticFiles,
} from '../../src/modules/learning/remotion-ts-validator';

jest.mock('child_process', () => ({ spawn: jest.fn() }));

describe('RemotionTsValidator', () => {
  let taskDir: string;

  beforeEach(async () => {
    taskDir = await fs.mkdtemp(join(tmpdir(), 'lingxi-remotion-ts-'));
  });

  afterEach(async () => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    await fs.rm(taskDir, { recursive: true, force: true });
  });

  function createCompilerProcess() {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      pid: number;
      kill: jest.Mock;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 4321;
    child.kill = jest.fn();
    return child;
  }

  async function waitForCompiler(): Promise<ReturnType<typeof createCompilerProcess>> {
    while ((spawn as jest.Mock).mock.calls.length === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return (spawn as jest.Mock).mock.results[0].value;
  }

  it('rejects a pre-aborted generated check without writing or spawning', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      checkGeneratedFiles(taskDir, process.cwd(), controller.signal),
    ).rejects.toMatchObject({ name: 'VideoTaskDeadlineError' });
    await expect(fs.access(join(taskDir, 'tsconfig.json'))).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects a pre-aborted static check before skipping a missing compiler', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(checkStaticFiles(taskDir, controller.signal)).rejects.toMatchObject({
      name: 'VideoTaskDeadlineError',
    });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('propagates cancellation and kills the compiler process group on POSIX', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const child = createCompilerProcess();
    (spawn as jest.Mock).mockReturnValue(child);
    const kill = jest.spyOn(process, 'kill').mockReturnValue(true);
    const controller = new AbortController();

    try {
      const pending = checkGeneratedFiles(taskDir, process.cwd(), controller.signal);
      await waitForCompiler();
      expect((spawn as jest.Mock).mock.calls[0][2]).toMatchObject({
        detached: true,
        signal: controller.signal,
      });
      const rejection = expect(pending).rejects.toMatchObject({
        name: 'VideoTaskDeadlineError',
      });
      controller.abort();
      await rejection;
      expect(kill).toHaveBeenCalledWith(-child.pid, 'SIGKILL');
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it('kills the full compiler tree with taskkill on Windows', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const child = createCompilerProcess();
    const killer = new EventEmitter();
    (spawn as jest.Mock).mockReturnValueOnce(child).mockReturnValueOnce(killer);
    const controller = new AbortController();

    try {
      const pending = checkGeneratedFiles(taskDir, process.cwd(), controller.signal);
      await waitForCompiler();
      const rejection = expect(pending).rejects.toMatchObject({
        name: 'VideoTaskDeadlineError',
      });
      controller.abort();
      await rejection;
      expect(spawn).toHaveBeenNthCalledWith(
        2,
        'taskkill',
        ['/PID', String(child.pid), '/T', '/F'],
        expect.objectContaining({ windowsHide: true }),
      );
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });

  it('preserves the supplied deadline error when compilation is aborted', async () => {
    const child = createCompilerProcess();
    (spawn as jest.Mock).mockReturnValue(child);
    const controller = new AbortController();
    const reason = new Error('task deadline exceeded');
    reason.name = 'VideoTaskDeadlineError';

    const pending = checkGeneratedFiles(taskDir, process.cwd(), controller.signal);
    await waitForCompiler();
    const rejection = expect(pending).rejects.toBe(reason);
    controller.abort(reason);
    await rejection;
  });

  it('excludes immutable candidate snapshots and still evidence from compilation', async () => {
    const child = createCompilerProcess();
    (spawn as jest.Mock).mockReturnValue(child);

    const resultPromise = checkGeneratedFiles(taskDir, process.cwd());
    await waitForCompiler();
    const config = JSON.parse(await fs.readFile(join(taskDir, 'tsconfig.json'), 'utf-8'));
    expect(config.exclude).toEqual(['candidates/**', 'stills/**', 'node_modules/**']);
    expect(config.compilerOptions.rootDir).toBe(process.cwd());
    child.emit('close', 0);

    await expect(resultPromise).resolves.toMatchObject({ passed: true, errors: [] });
  });

  it('fails when tsc exits nonzero without parseable diagnostics', async () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    (spawn as jest.Mock).mockReturnValue(child);

    const resultPromise = checkGeneratedFiles(taskDir, process.cwd());
    while ((spawn as jest.Mock).mock.calls.length === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    child.stderr.emit('data', Buffer.from('compiler failed unexpectedly\n'));
    child.emit('close', 1);
    const result = await resultPromise;

    expect(result.passed).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({ code: 'TSC', message: 'compiler failed unexpectedly' }),
    ]);
  });
});
