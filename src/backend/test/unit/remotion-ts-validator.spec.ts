import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawn } from 'child_process';
import { checkGeneratedFiles } from '../../src/modules/learning/remotion-ts-validator';

jest.mock('child_process', () => ({ spawn: jest.fn() }));

describe('RemotionTsValidator', () => {
  let taskDir: string;

  beforeEach(async () => {
    taskDir = await fs.mkdtemp(join(tmpdir(), 'lingxi-remotion-ts-'));
  });

  afterEach(async () => {
    jest.clearAllMocks();
    await fs.rm(taskDir, { recursive: true, force: true });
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
