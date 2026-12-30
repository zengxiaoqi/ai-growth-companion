import { Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import { resolveHostToolPath } from '../host-tool-policy';
import type { ToolExecutionContext, ToolMetadata, ToolResult } from '../../core';

type PatchFileArgs = {
  taskDir: string;
  path: string;
  patches: Array<{ oldText: string; newText: string }>;
};

type PatchFileResult = {
  path: string;
  applied: number;
  sourceHash: string;
  size: number;
};

const GENERATED_FILE = 'GeneratedLesson.tsx';
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const OMISSION_PLACEHOLDER =
  /(?:\/\/|\/\*|#)\s*(?:\.{3,}\s*)?(?:其余不变|同上|省略|rest\s+(?:of\s+)?(?:code\s+)?unchanged|remaining\s+(?:code\s+)?unchanged|unchanged|omitted)\b|\.{3,}\s*\[\s*truncated\b[^\]]*\]|^\s*(?:\/\/|\/\*|#)\s*\.{3,}\s*$/im;

@Injectable()
@RegisterTool()
export class PatchFileTool extends BaseTool<PatchFileArgs, PatchFileResult> {
  readonly metadata: ToolMetadata = {
    name: 'patchFile',
    description:
      'Apply exact-context patches to GeneratedLesson.tsx in one Remotion task directory. Every patch must match exactly once; all patches are validated before an atomic write.',
    inputSchema: {
      type: 'object',
      properties: {
        taskDir: {
          type: 'string',
          description: 'Absolute .generated/remotion-tasks/<task> directory',
        },
        path: {
          type: 'string',
          enum: [GENERATED_FILE],
          description: 'Must be GeneratedLesson.tsx directly inside taskDir',
        },
        patches: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              oldText: {
                type: 'string',
                minLength: 1,
                description:
                  'Non-empty exact source context occurring exactly once; no omission placeholders',
              },
              newText: {
                type: 'string',
                description: 'Replacement text; no omission placeholders',
              },
            },
            required: ['oldText', 'newText'],
          },
        },
      },
      required: ['taskDir', 'path', 'patches'],
    },
    concurrencySafe: false,
    readOnly: false,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  async execute(
    args: PatchFileArgs,
    context: ToolExecutionContext,
  ): Promise<ToolResult<PatchFileResult>> {
    try {
      context?.abortSignal?.throwIfAborted();

      const target = this.resolveTarget(args);
      if ('error' in target) return this.fail(target.error);
      await resolveHostToolPath(target.taskDir);
      await resolveHostToolPath(target.filePath);
      if (!Array.isArray(args?.patches) || args.patches.length === 0) {
        return this.fail('patches must be a non-empty array');
      }

      for (const [index, patch] of args.patches.entries()) {
        if (
          !patch ||
          typeof patch.oldText !== 'string' ||
          patch.oldText.length === 0 ||
          typeof patch.newText !== 'string'
        ) {
          return this.fail(`Patch ${index + 1} must have non-empty oldText and string newText`);
        }
        if (OMISSION_PLACEHOLDER.test(patch.oldText) || OMISSION_PLACEHOLDER.test(patch.newText)) {
          return this.fail(`Patch ${index + 1} contains an omission placeholder`);
        }
      }

      const [realTaskDir, realTarget, fileStat] = await Promise.all([
        fs.realpath(target.taskDir),
        fs.realpath(target.filePath),
        fs.lstat(target.filePath),
      ]);
      if (!fileStat.isFile() || realTarget !== path.join(realTaskDir, GENERATED_FILE)) {
        return this.fail(
          'Target must be a regular GeneratedLesson.tsx file directly inside taskDir',
        );
      }

      const sourceBuffer = await fs.readFile(target.filePath);
      if (sourceBuffer.length > MAX_FILE_SIZE) {
        return this.fail(`Source too large: ${sourceBuffer.length} bytes (max ${MAX_FILE_SIZE})`);
      }

      let content = sourceBuffer.toString('utf8');
      for (const [index, patch] of args.patches.entries()) {
        const first = content.indexOf(patch.oldText);
        const last = content.lastIndexOf(patch.oldText);
        if (first === -1) {
          return this.fail(`Patch ${index + 1} context not found`);
        }
        if (first !== last) {
          return this.fail(`Patch ${index + 1} context occurs more than once`);
        }
        content =
          content.slice(0, first) + patch.newText + content.slice(first + patch.oldText.length);
      }

      const resultSize = Buffer.byteLength(content, 'utf8');
      if (resultSize > MAX_FILE_SIZE) {
        return this.fail(`Result too large: ${resultSize} bytes (max ${MAX_FILE_SIZE})`);
      }

      const resultBuffer = Buffer.from(content, 'utf8');
      const sourceHash = createHash('sha1').update(resultBuffer).digest('hex');
      const temporaryPath = path.join(
        target.taskDir,
        `.${GENERATED_FILE}.${process.pid}.${randomUUID()}.tmp`,
      );

      context?.abortSignal?.throwIfAborted();
      try {
        await fs.writeFile(temporaryPath, resultBuffer, { flag: 'wx' });
        context?.abortSignal?.throwIfAborted();
        await fs.rename(temporaryPath, target.filePath);
      } finally {
        await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
      }

      return this.ok({
        path: target.filePath,
        applied: args.patches.length,
        sourceHash,
        size: resultSize,
      });
    } catch (error: unknown) {
      return this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private resolveTarget(
    args: PatchFileArgs,
  ): { ok: true; taskDir: string; filePath: string } | { ok: false; error: string } {
    if (typeof args?.taskDir !== 'string' || !args.taskDir || args.taskDir.includes('\0')) {
      return { ok: false, error: 'taskDir is required' };
    }
    if (
      args.taskDir.split(/[\\/]/).includes('..') ||
      args.path !== GENERATED_FILE ||
      path.isAbsolute(args.path)
    ) {
      return {
        ok: false,
        error: 'Path rejected: traversal and absolute file paths are not allowed',
      };
    }

    const taskDir = path.resolve(args.taskDir);
    const tasksDir = path.dirname(taskDir);
    if (
      !path.basename(taskDir) ||
      path.basename(tasksDir) !== 'remotion-tasks' ||
      path.basename(path.dirname(tasksDir)) !== '.generated'
    ) {
      return { ok: false, error: 'taskDir must be a .generated/remotion-tasks/<task> directory' };
    }

    return { ok: true, taskDir, filePath: path.join(taskDir, GENERATED_FILE) };
  }
}
