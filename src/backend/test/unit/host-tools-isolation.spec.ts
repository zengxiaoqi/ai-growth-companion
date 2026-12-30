import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import childProcess from 'child_process';
import { PassThrough } from 'stream';
import type { ToolExecutionContext } from '../../src/agent-framework/core';
import { courseDesignerDefinition } from '../../src/agent-framework/agents/definitions/course-designer.agent';
import {
  HOST_TOOL_NAMES,
  hostToolEnvironment,
} from '../../src/agent-framework/tools/host-tool-policy';
import { ToolRegistryService } from '../../src/agent-framework/tools/tool-registry.service';
import { ExecuteCommandTool } from '../../src/agent-framework/tools/impl/execute-command';
import { ReadFileTool, WriteFileTool } from '../../src/agent-framework/tools/impl/file-operations';
import { PatchFileTool } from '../../src/agent-framework/tools/impl/patch-file';

const context: ToolExecutionContext = {
  ageGroup: 'parent',
  conversationId: 'host-tools-test',
  extra: {},
};

describe('host-tool isolation', () => {
  const savedEnv = process.env;
  let directory: string;
  let root: string;
  let outside: string;
  const reader = new ReadFileTool();
  const writer = new WriteFileTool();
  const command = new ExecuteCommandTool();

  beforeEach(async () => {
    process.env = { ...savedEnv };
    delete process.env.AI_HOST_TOOLS_ENABLED;
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-host-tools-'));
    root = path.join(directory, 'allowed');
    outside = path.join(directory, 'allowed-sibling');
    await fs.mkdir(root);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'secret.txt'), 'outside');
    process.env.AI_HOST_TOOLS_ROOTS = JSON.stringify([root]);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    process.env = savedEnv;
    await fs.rm(directory, { recursive: true, force: true });
  });

  function registry() {
    const tools = [command, reader, writer, new PatchFileTool()];
    const discovery = {
      getProviders: () => tools.map((tool) => ({ metatype: tool.constructor, instance: tool })),
    };
    return { service: new ToolRegistryService(discovery as any, {} as any), tools };
  }

  it.each([undefined, 'false', '1', 'TRUE', ' true '])(
    'does not register host tools for flag %s through discovery or manual registration',
    async (flag) => {
      if (flag !== undefined) process.env.AI_HOST_TOOLS_ENABLED = flag;
      const { service, tools } = registry();
      service.onModuleInit();
      service.registerAll(tools);
      expect(service.getAll()).toEqual([]);
      expect(service.getToolDefinitions()).toEqual([]);
      for (const name of HOST_TOOL_NAMES) {
        expect(service.has(name)).toBe(false);
        expect(service.get(name)).toBeUndefined();
        expect((await service.execute(name, {}, context)).success).toBe(false);
      }
    },
  );

  it('registers host tools only after explicit opt-in', () => {
    process.env.AI_HOST_TOOLS_ENABLED = 'true';
    const { service } = registry();
    service.onModuleInit();
    expect(
      service
        .getAll()
        .map((tool) => tool.metadata.name)
        .sort(),
    ).toEqual([...HOST_TOOL_NAMES].sort());
  });

  it('does not grant generic host tools to the course designer', () => {
    expect(
      courseDesignerDefinition.allowedTools.filter((name) => HOST_TOOL_NAMES.has(name)),
    ).toEqual([]);
  });

  it('passes only the explicit environment allowlist to the spawned process', async () => {
    Object.assign(process.env, {
      JWT_SECRET: 'test-jwt',
      DATABASE_URL: 'test-database',
      OPENAI_API_KEY: 'test-provider',
      NODE_OPTIONS: '--require=untrusted',
      LD_PRELOAD: 'untrusted',
      NEW_PROVIDER_TOKEN: 'test-new-secret',
    });
    const spawn = jest.spyOn(childProcess, 'spawn');
    const result = await command.execute({ command: 'echo', args: ['ok'], cwd: root }, context);
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ stdout: 'ok\n', exitCode: 0 });
    expect(spawn).toHaveBeenCalledWith(
      '/usr/bin/echo',
      ['ok'],
      expect.objectContaining({ shell: false, stdio: ['ignore', 'pipe', 'pipe'] }),
    );
    const env = spawn.mock.calls[0][2].env;
    expect(env).toEqual(hostToolEnvironment());
    expect(
      Object.keys(env).every((key) => ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ'].includes(key)),
    ).toBe(true);
    for (const key of [
      'JWT_SECRET',
      'DATABASE_URL',
      'OPENAI_API_KEY',
      'NODE_OPTIONS',
      'LD_PRELOAD',
      'NEW_PROVIDER_TOKEN',
    ]) {
      expect(env).not.toHaveProperty(key);
    }
  });

  it.each([
    'node',
    'npm',
    'npx',
    '/tmp/echo',
    '/usr/bin/echo',
    'echo;pwd',
    'echo\npwd',
    'constructor',
  ])('rejects executable %s', async (executable) => {
    expect((await command.execute({ command: executable, cwd: root }, context)).success).toBe(
      false,
    );
  });

  it('passes shell metacharacters as literal arguments', async () => {
    const marker = path.join(root, 'injected');
    const argument = `$(touch ${marker}); touch ${marker} | sh > ${marker}`;
    const result = await command.execute({ command: 'echo', args: [argument], cwd: root }, context);
    expect(result.data).toMatchObject({ stdout: `${argument}\n` });
    await expect(fs.access(marker)).rejects.toThrow();
  });

  it('rejects a command cwd outside the allowed roots', async () => {
    const spawn = jest.spyOn(childProcess, 'spawn');
    expect((await command.execute({ command: 'pwd', cwd: outside }, context)).success).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  function fakeProcess() {
    const proc = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: jest.fn(),
    });
    proc.kill.mockImplementation(() => {
      proc.emit('close', null);
      return true;
    });
    let notify: () => void;
    const started = new Promise<void>((resolve) => {
      notify = resolve;
    });
    jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
      notify();
      return proc as any;
    });
    return { proc, started };
  }

  it('kills and waits for close on timeout', async () => {
    jest.useFakeTimers();
    const { proc, started } = fakeProcess();
    const pending = command.execute({ command: 'pwd', cwd: root, timeout: 1000 }, context);
    await started;
    jest.advanceTimersByTime(1000);
    expect((await pending).error).toContain('timed out');
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('bounds the combined stdout/stderr buffer and kills an overproducing process', async () => {
    const { proc, started } = fakeProcess();
    const pending = command.execute({ command: 'pwd', cwd: root }, context);
    await started;
    proc.stdout.emit('data', Buffer.alloc(40 * 1024));
    proc.stderr.emit('data', Buffer.alloc(40 * 1024));
    expect((await pending).error).toContain('output exceeded');
    expect(proc.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('reads and writes normal nested paths, including a new allowed root', async () => {
    root = path.join(root, 'new-root');
    process.env.AI_HOST_TOOLS_ROOTS = JSON.stringify([root]);
    const file = path.join(root, 'nested', 'lesson.tsx');
    expect((await writer.execute({ path: file, content: '正常内容' }, context)).success).toBe(true);
    expect((await reader.execute({ path: file }, context)).data).toMatchObject({
      content: '正常内容',
      exists: true,
    });
    expect(
      (await reader.execute({ path: path.join(root, 'missing.txt') }, context)).data,
    ).toMatchObject({ exists: false });
    expect((await writer.execute({ path: file, content: '更新' }, context)).success).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe('更新');
  });

  it.each(['traversal', 'prefix', 'generated', 'directory-link', 'file-link', 'dangling-link'])(
    'rejects read and write escape via %s',
    async (variant) => {
      let file: string;
      switch (variant) {
        case 'traversal':
          file = `${root}/../allowed-sibling/secret.txt`;
          break;
        case 'prefix':
          file = path.join(outside, 'secret.txt');
          break;
        case 'generated':
          file = path.join(outside, '.generated', 'new.txt');
          break;
        case 'directory-link':
          await fs.symlink(outside, path.join(root, 'linked'));
          file = path.join(root, 'linked', 'new', 'secret.txt');
          break;
        case 'file-link':
          file = path.join(root, 'linked.txt');
          await fs.symlink(path.join(outside, 'secret.txt'), file);
          break;
        default:
          file = path.join(root, 'dangling.txt');
          await fs.symlink(path.join(outside, 'new.txt'), file);
      }
      expect((await reader.execute({ path: file }, context)).success).toBe(false);
      expect((await writer.execute({ path: file, content: 'overwrite' }, context)).success).toBe(
        false,
      );
      expect(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('outside');
      await expect(fs.access(path.join(outside, 'new'))).rejects.toThrow();
      await expect(fs.access(path.join(outside, 'new.txt'))).rejects.toThrow();
    },
  );

  it('rejects an allowed root replaced by a symlink', async () => {
    await fs.rmdir(root);
    await fs.symlink(outside, root);
    expect(
      (await writer.execute({ path: path.join(root, 'secret.txt'), content: 'overwrite' }, context))
        .success,
    ).toBe(false);
  });

  it('rejects patchFile against a fabricated task directory outside the allowed roots', async () => {
    const taskDir = path.join(outside, '.generated', 'remotion-tasks', 'fake');
    const file = path.join(taskDir, 'GeneratedLesson.tsx');
    await fs.mkdir(taskDir, { recursive: true });
    await fs.writeFile(file, 'original');
    const result = await new PatchFileTool().execute(
      {
        taskDir,
        path: 'GeneratedLesson.tsx',
        patches: [{ oldText: 'original', newText: 'changed' }],
      },
      context,
    );
    expect(result.success).toBe(false);
    expect(await fs.readFile(file, 'utf8')).toBe('original');
  });

  it('preserves content and size limits on allowed paths', async () => {
    const file = path.join(root, 'large.txt');
    expect(
      (await writer.execute({ path: file, content: 'x'.repeat(2 * 1024 * 1024 + 1) }, context))
        .success,
    ).toBe(false);
    await fs.writeFile(file, 'x'.repeat(3000));
    expect((await reader.execute({ path: file }, context)).data).toMatchObject({
      truncated: true,
      content: 'x'.repeat(2800),
    });
    await fs.truncate(file, 5 * 1024 * 1024 + 1);
    expect((await reader.execute({ path: file }, context)).success).toBe(false);
  });

  it('accepts a symlink alias that resolves into an explicitly allowed physical root', async () => {
    const alias = path.join(directory, 'remotion-alias');
    await fs.symlink(root, alias);
    const result = await writer.execute(
      { path: path.join(alias, 'lesson.tsx'), content: 'allowed' },
      context,
    );
    expect(result.success).toBe(true);
    expect(await fs.readFile(path.join(root, 'lesson.tsx'), 'utf8')).toBe('allowed');
  });

  it.each(['not-json', '[]', '["relative"]', '[5]'])(
    'fails closed for invalid roots configuration %s',
    async (value) => {
      process.env.AI_HOST_TOOLS_ROOTS = value;
      expect(
        (await writer.execute({ path: path.join(root, 'test.txt'), content: 'x' }, context))
          .success,
      ).toBe(false);
    },
  );

  it('does not allow project secrets or arbitrary temporary files by default', async () => {
    delete process.env.AI_HOST_TOOLS_ROOTS;
    for (const file of [path.resolve('.env'), path.join(outside, 'secret.txt')]) {
      expect((await reader.execute({ path: file }, context)).success).toBe(false);
      expect((await writer.execute({ path: file, content: 'overwrite' }, context)).success).toBe(
        false,
      );
    }
  });
});
