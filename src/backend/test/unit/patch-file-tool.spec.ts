import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ToolExecutionContext } from '../../src/agent-framework/core';
import { isToolRegistered } from '../../src/agent-framework/tools/decorators/register-tool';
import { PatchFileTool } from '../../src/agent-framework/tools/impl/patch-file';

const GENERATED_FILE = 'GeneratedLesson.tsx';
const context: ToolExecutionContext = {
  ageGroup: '5-6',
  conversationId: 'patch-file-test',
  extra: {},
};

describe('PatchFileTool', () => {
  let root: string;
  let taskDir: string;
  let filePath: string;
  let tool: PatchFileTool;
  let savedRoots: string | undefined;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'patch-file-tool-'));
    savedRoots = process.env.AI_HOST_TOOLS_ROOTS;
    process.env.AI_HOST_TOOLS_ROOTS = JSON.stringify([root]);
    taskDir = path.join(root, '.generated', 'remotion-tasks', 'task-1');
    filePath = path.join(taskDir, GENERATED_FILE);
    await fs.mkdir(taskDir, { recursive: true });
    tool = new PatchFileTool();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (savedRoots === undefined) delete process.env.AI_HOST_TOOLS_ROOTS;
    else process.env.AI_HOST_TOOLS_ROOTS = savedRoots;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('registers a write tool with the required patch schema', () => {
    expect(isToolRegistered(PatchFileTool)).toBe(true);
    expect(tool.metadata).toMatchObject({
      name: 'patchFile',
      readOnly: false,
      concurrencySafe: false,
      inputSchema: {
        required: ['taskDir', 'path', 'patches'],
      },
    });
  });

  it('applies sequential exact patches and returns the resulting SHA-1 and byte size', async () => {
    await fs.writeFile(filePath, 'const title = "旧标题";\nconst count = 1;\n', 'utf8');

    const result = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [
          { oldText: 'const title = "旧标题";', newText: 'const title = "新标题";' },
          { oldText: 'const count = 1;', newText: 'const count = 2;' },
        ],
      },
      context,
    );

    const expected = 'const title = "新标题";\nconst count = 2;\n';
    expect(result).toEqual({
      success: true,
      data: {
        path: filePath,
        applied: 2,
        sourceHash: createHash('sha1').update(expected).digest('hex'),
        size: Buffer.byteLength(expected, 'utf8'),
      },
    });
    expect(await fs.readFile(filePath, 'utf8')).toBe(expected);
    expect(await fs.readdir(taskDir)).toEqual([GENERATED_FILE]);
  });

  it('rejects ambiguous context without writing', async () => {
    const original = "const first = 'repeat';\nconst second = 'repeat';\n";
    await fs.writeFile(filePath, original, 'utf8');

    const result = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [{ oldText: "'repeat'", newText: "'unique'" }],
      },
      context,
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('more than once');
    expect(await fs.readFile(filePath, 'utf8')).toBe(original);
    expect(await fs.readdir(taskDir)).toEqual([GENERATED_FILE]);
  });

  it('leaves the original untouched when a later patch fails', async () => {
    const original = 'const title = "old";\nconst count = 1;\n';
    await fs.writeFile(filePath, original, 'utf8');

    const result = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [
          { oldText: '"old"', newText: '"new"' },
          { oldText: 'const missing = true;', newText: 'const missing = false;' },
        ],
      },
      context,
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('Patch 2 context not found');
    expect(await fs.readFile(filePath, 'utf8')).toBe(original);
    expect(await fs.readdir(taskDir)).toEqual([GENERATED_FILE]);
  });

  it('rejects traversal, absolute paths, and nested targets', async () => {
    const original = 'const value = 1;\n';
    await fs.writeFile(filePath, original, 'utf8');

    for (const targetPath of [
      '../GeneratedLesson.tsx',
      path.join(root, 'outside.tsx'),
      path.join('nested', GENERATED_FILE),
    ]) {
      const result = await tool.execute(
        {
          taskDir,
          path: targetPath,
          patches: [{ oldText: 'const value = 1;', newText: 'const value = 2;' }],
        },
        context,
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain('Path rejected');
    }

    expect(await fs.readFile(filePath, 'utf8')).toBe(original);
  });

  it('performs no write when the context is already aborted', async () => {
    const original = 'const value = 1;\n';
    await fs.writeFile(filePath, original, 'utf8');
    const controller = new AbortController();
    controller.abort(new Error('cancelled before patch'));
    const writeSpy = jest.spyOn(fs, 'writeFile');

    const result = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [{ oldText: 'const value = 1;', newText: 'const value = 2;' }],
      },
      { ...context, abortSignal: controller.signal },
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain('cancelled before patch');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, 'utf8')).toBe(original);
    expect(await fs.readdir(taskDir)).toEqual([GENERATED_FILE]);
  });

  it('rejects omission placeholders and oversized results without writing', async () => {
    const original = 'const value = 1;\n';
    await fs.writeFile(filePath, original, 'utf8');

    const placeholder = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [{ oldText: 'const value = 1;', newText: '// ... unchanged' }],
      },
      context,
    );
    expect(placeholder.success).toBe(false);
    expect(placeholder.error).toContain('omission placeholder');

    const oversized = await tool.execute(
      {
        taskDir,
        path: GENERATED_FILE,
        patches: [{ oldText: 'const value = 1;', newText: 'x'.repeat(2 * 1024 * 1024) }],
      },
      context,
    );
    expect(oversized.success).toBe(false);
    expect(oversized.error).toContain('Result too large');
    expect(await fs.readFile(filePath, 'utf8')).toBe(original);
  });
});
