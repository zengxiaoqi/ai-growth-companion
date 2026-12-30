/** Bounded, shell-free host diagnostics. Not an OS sandbox. */
import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';
import * as path from 'path';
import { BaseTool } from '../base-tool';
import { RegisterTool } from '../decorators/register-tool';
import { hostToolEnvironment, resolveHostToolPath } from '../host-tool-policy';
import type { ToolMetadata, ToolResult, ToolExecutionContext } from '../../core';

type ExecuteCommandArgs = {
  command: string;
  args?: string[];
  cwd?: string;
  timeout?: number;
};

const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 300_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
// No interpreters, package managers, scripts, or caller-selected executable paths.
const EXECUTABLES: Readonly<Record<string, string>> = {
  echo: '/usr/bin/echo',
  pwd: '/usr/bin/pwd',
};

@Injectable()
@RegisterTool()
export class ExecuteCommandTool extends BaseTool<ExecuteCommandArgs> {
  readonly metadata: ToolMetadata = {
    name: 'executeCommand',
    description: '运行受限主机诊断命令（echo、pwd），不支持 shell、脚本或包管理器',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', enum: Object.keys(EXECUTABLES) },
        args: { type: 'array', items: { type: 'string' } },
        cwd: { type: 'string', description: '已存在且位于允许根目录内的工作目录' },
        timeout: { type: 'number', description: '超时毫秒数，默认 120000，最大 300000' },
      },
      required: ['command'],
    },
    concurrencySafe: false,
    readOnly: false,
    requiresChildId: false,
    requiresParentId: false,
    requiresAgeGroup: false,
  };

  async execute(args: ExecuteCommandArgs, context: ToolExecutionContext): Promise<ToolResult> {
    context.abortSignal?.throwIfAborted();
    if (
      typeof args?.command !== 'string' ||
      !Object.prototype.hasOwnProperty.call(EXECUTABLES, args.command)
    ) {
      return this.fail('Command rejected: only echo and pwd are allowed');
    }
    if (
      args.args !== undefined &&
      (!Array.isArray(args.args) ||
        args.args.some((arg) => typeof arg !== 'string' || arg.includes('\0')))
    ) {
      return this.fail('Command rejected: args must be an array of strings without NUL');
    }
    const cmdArgs = args.args ?? [];
    if (Buffer.byteLength(cmdArgs.join(' ')) > MAX_OUTPUT_BYTES) {
      return this.fail('Command rejected: arguments too large');
    }
    const requestedTimeout = Number(args.timeout);
    const timeout = Number.isFinite(requestedTimeout)
      ? Math.max(1000, Math.min(MAX_TIMEOUT, Math.trunc(requestedTimeout)))
      : DEFAULT_TIMEOUT;
    try {
      const cwd = await resolveHostToolPath(args.cwd ?? path.resolve('storage', 'ai-host-tools'));
      context.abortSignal?.throwIfAborted();
      return this.ok(
        await this.runCommand(
          EXECUTABLES[args.command],
          cmdArgs,
          cwd,
          timeout,
          context.abortSignal,
        ),
      );
    } catch (error: unknown) {
      if (context.abortSignal?.aborted) throw error;
      return this.fail(
        `Command execution failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private runCommand(
    command: string,
    args: string[],
    cwd: string,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
    duration: number;
  }> {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let failure: Error | undefined;
      const proc = spawn(command, args, {
        cwd,
        shell: false,
        env: hostToolEnvironment(),
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
      });
      const stop = (error: Error) => {
        failure ??= error;
        // The allowlist contains no commands that spawn descendants.
        proc.kill('SIGKILL');
      };
      const timer = setTimeout(
        () => stop(new Error(`Command timed out after ${timeout}ms`)),
        timeout,
      );
      const collect = (chunks: Buffer[], data: Buffer) => {
        outputBytes += data.length;
        if (outputBytes > MAX_OUTPUT_BYTES) {
          stop(new Error(`Command output exceeded ${MAX_OUTPUT_BYTES} bytes`));
          return;
        }
        chunks.push(data);
      };
      proc.stdout?.on('data', (data: Buffer) => collect(stdout, data));
      proc.stderr?.on('data', (data: Buffer) => collect(stderr, data));
      proc.on('error', (error) => {
        failure ??= error;
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (failure) return reject(failure);
        resolve({
          exitCode: code ?? 1,
          stdout: Buffer.concat(stdout).toString('utf8').slice(0, 5000),
          stderr: Buffer.concat(stderr).toString('utf8').slice(0, 2000),
          duration: Date.now() - start,
        });
      });
    });
  }
}
