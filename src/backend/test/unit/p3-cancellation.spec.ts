import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { AgentExecutorService } from '../../src/agent-framework/agents/agent-executor.service';
import { LlmClientService } from '../../src/agent-framework/llm/llm-client.service';
import { RetryStrategy } from '../../src/agent-framework/llm/retry.strategy';
import { RenderStillsTool } from '../../src/agent-framework/tools/impl/render-stills';
import { VisualQaTool } from '../../src/agent-framework/tools/impl/visual-qa';
import { WriteFileTool } from '../../src/agent-framework/tools/impl/file-operations';
import { ToolRegistryService } from '../../src/agent-framework/tools/tool-registry.service';
import { VisualQaService } from '../../src/modules/learning/visual-qa.service';
import { validateAuthorTaskDir } from '../../src/modules/learning/video/author-contract';
import type {
  ILlmClient,
  IToolRegistry,
  LlmResponse,
  LlmToolDefinition,
} from '../../src/agent-framework/core';

jest.mock('openai/index', () => ({ default: jest.fn().mockImplementation(() => ({})) }));
jest.mock('child_process', () => ({ spawn: jest.fn() }));
jest.mock('../../src/modules/learning/video/author-contract', () => ({
  validateAuthorTaskDir: jest.fn(),
}));

const config = { get: (key: string, fallback?: string) => fallback } as any;
const toolCall = (): LlmResponse => ({
  content: '',
  toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'writeFile', arguments: '{}' } }],
});
const toolDef: LlmToolDefinition = {
  type: 'function',
  function: { name: 'writeFile', description: 'write', parameters: {} },
};

function executorFixture() {
  const llm = {
    chatCompletion: jest.fn(),
    chatCompletionStream: jest.fn(async function* (..._args: any[]): AsyncGenerator<string> {}),
  };
  const registry = {
    execute: jest.fn().mockResolvedValue({ success: true, data: {} }),
    get: jest.fn().mockReturnValue({ metadata: {} }),
  };
  const executor = new AgentExecutorService(
    registry as unknown as IToolRegistry,
    llm as unknown as ILlmClient,
  );
  return { llm, registry, executor };
}

const agentContext = (signal?: AbortSignal) => ({
  ageGroup: '5-6' as const,
  conversationId: 'cancel-test',
  messages: [],
  depth: 0,
  metadata: {},
  abortSignal: signal,
});

describe('P3 cancellation propagation', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('passes a combined signal to pi-ai and aborts without provider fallback', async () => {
    const service = new LlmClientService(config);
    const parent = new AbortController();
    const complete = jest.fn((..._args: any[]) => new Promise(() => {}));
    (service as any).piAiEnabled = true;
    (service as any).entries = [
      { config: { id: 'primary', maxTokens: 10, temperature: 0.2 }, model: {} },
    ];
    (service as any).models = { complete };
    (service as any).resolveReady();

    const pending = service.chatCompletion(
      [{ role: 'user', content: 'hi' }],
      undefined,
      undefined,
      false,
      undefined,
      {
        signal: parent.signal,
      },
    );
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    const requestSignal = complete.mock.calls[0][2].signal as AbortSignal;
    expect(requestSignal).not.toBe(parent.signal);
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestSignal.aborted).toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it('propagates generateJson signal to legacy OpenAI and does not retry abort', async () => {
    const service = new LlmClientService(config);
    const parent = new AbortController();
    const create = jest.fn((..._args: any[]) => new Promise(() => {}));
    (service as any).client = { chat: { completions: { create } } };
    (service as any).resolveReady();

    const pending = service.generateJson('{}', undefined, { signal: parent.signal });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(create.mock.calls[0][1].signal.aborted).toBe(false);
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(create.mock.calls[0][1].signal.aborted).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('propagates generateStreaming cancellation to the real legacy stream request', async () => {
    const service = new LlmClientService(config);
    const parent = new AbortController();
    const create = jest.fn(async (..._args: any[]) => ({
      async *[Symbol.asyncIterator]() {
        await new Promise(() => {});
      },
    }));
    (service as any).client = { chat: { completions: { create } } };
    (service as any).resolveReady();
    const pending = service.generateStreaming('late', undefined, { signal: parent.signal });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    expect(create.mock.calls[0][1].signal).toBe(parent.signal);
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('cancels retry backoff immediately', async () => {
    const parent = new AbortController();
    const fn = jest.fn().mockRejectedValue(new Error('503'));
    const strategy = new RetryStrategy({
      maxAttempts: 3,
      baseDelayMs: 1000,
      maxDelayMs: 1000,
      backoffMultiplier: 1,
    });
    const pending = strategy.execute(fn, 'cancel-backoff', parent.signal);
    await Promise.resolve();
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('blocks nonstreaming tools when the model returns after cancellation', async () => {
    const { executor, llm, registry } = executorFixture();
    const parent = new AbortController();
    llm.chatCompletion.mockImplementation(async () => {
      parent.abort();
      return toolCall();
    });
    await expect(
      executor.runLoop('sys', [], [toolDef], 2, agentContext(parent.signal)),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(llm.chatCompletion.mock.calls[0][5].signal).toBe(parent.signal);
    expect(registry.execute).not.toHaveBeenCalled();
  });

  it('checks again after an asynchronous guard in the nonstreaming loop', async () => {
    const { executor, llm, registry } = executorFixture();
    const parent = new AbortController();
    llm.chatCompletion.mockResolvedValue(toolCall());
    await expect(
      executor.runLoop(
        'sys',
        [],
        [toolDef],
        2,
        agentContext(parent.signal),
        undefined,
        undefined,
        undefined,
        async () => {
          parent.abort();
          return null;
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(registry.execute).not.toHaveBeenCalled();
  });

  it('blocks streaming tool rounds after cancellation and passes the signal to tools', async () => {
    const { executor, llm, registry } = executorFixture();
    const parent = new AbortController();
    llm.chatCompletion.mockImplementation(async () => {
      parent.abort();
      return toolCall();
    });
    const collect = async () => {
      for await (const _event of executor.runLoopStream(
        'sys',
        [],
        [toolDef],
        2,
        agentContext(parent.signal),
      )) {
        // consume
      }
    };
    await expect(collect()).rejects.toMatchObject({ name: 'AbortError' });
    expect(llm.chatCompletion.mock.calls[0][5].signal).toBe(parent.signal);
    expect(registry.execute).not.toHaveBeenCalled();
  });

  it('passes parent signal through streaming final responses and tool context', async () => {
    const { executor, llm, registry } = executorFixture();
    const parent = new AbortController();
    llm.chatCompletion.mockResolvedValueOnce(toolCall()).mockResolvedValueOnce({ content: 'done' });
    llm.chatCompletionStream.mockImplementation(
      async function* (_messages, _tools, _model, _idle, _max, options) {
        expect(options.signal).toBe(parent.signal);
        yield 'done';
      },
    );
    for await (const _event of executor.runLoopStream(
      'sys',
      [],
      [toolDef],
      2,
      agentContext(parent.signal),
    )) {
      // consume
    }
    expect(registry.execute.mock.calls[0][2].abortSignal).toBe(parent.signal);
  });

  it('stops retry backoff and refuses pre-aborted registry execution', async () => {
    const parent = new AbortController();
    parent.abort();
    const registry = new ToolRegistryService({ getProviders: () => [] } as any, {} as any);
    const execute = jest.fn();
    registry.register({ metadata: { name: 'fake' }, execute } as any);
    await expect(
      registry.execute(
        'fake',
        {},
        { ageGroup: '5-6', conversationId: 'c', extra: {}, abortSignal: parent.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('writeFile rejects before write when cancellation happens during directory creation', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-write-cancel-'));
    const savedRoots = process.env.AI_HOST_TOOLS_ROOTS;
    process.env.AI_HOST_TOOLS_ROOTS = JSON.stringify([dir]);
    const file = path.join(dir, 'nested', 'lesson.tsx');
    const parent = new AbortController();
    jest.spyOn(fs, 'mkdir').mockImplementationOnce(async () => {
      parent.abort();
      return undefined;
    });
    try {
      await expect(
        new WriteFileTool().execute(
          { path: file, content: 'late' },
          { ageGroup: '5-6', conversationId: 'c', extra: {}, abortSignal: parent.signal },
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      await expect(fs.access(file)).rejects.toThrow();
    } finally {
      if (savedRoots === undefined) delete process.env.AI_HOST_TOOLS_ROOTS;
      else process.env.AI_HOST_TOOLS_ROOTS = savedRoots;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('renderStills terminates the child, awaits close, and removes incomplete output', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-stills-cancel-'));
    const taskDir = path.join(root, '.generated', 'remotion-tasks', 'task');
    const remotionDir = path.join(root, 'remotion');
    const cli = path.join(remotionDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    await fs.mkdir(path.dirname(cli), { recursive: true });
    await fs.mkdir(path.join(taskDir, 'stills'), { recursive: true });
    await fs.writeFile(cli, '');
    await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'export {};');
    await fs.writeFile(path.join(taskDir, 'props.json'), '{}');
    (validateAuthorTaskDir as jest.Mock).mockResolvedValue({ ok: true, errors: [] });
    jest.spyOn(RenderStillsTool.prototype as any, 'findRemotionRoot').mockReturnValue(remotionDir);
    const child = new EventEmitter() as any;
    child.stderr = new EventEmitter();
    child.kill = jest.fn();
    (spawn as jest.Mock).mockReturnValue(child);
    jest.useFakeTimers();
    const realRm = fs.rm.bind(fs);
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined);
    const parent = new AbortController();
    const tool = new RenderStillsTool();
    try {
      const pending = tool.execute(
        { taskDir, compositionId: 'Lesson', frames: [0] },
        { ageGroup: '5-6', conversationId: 'c', extra: {}, abortSignal: parent.signal },
      );
      for (let i = 0; i < 50 && !(spawn as jest.Mock).mock.calls.length; i += 1) {
        await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'));
      }
      expect(validateAuthorTaskDir).toHaveBeenCalled();
      expect(spawn).toHaveBeenCalled();
      expect((spawn as jest.Mock).mock.calls[0][2].signal.aborted).toBe(false);
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      parent.abort();
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      jest.advanceTimersByTime(2000);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
      child.emit('close', null);
      await assertion;
      jest.useRealTimers();
      expect(fs.rm).toHaveBeenCalledWith(path.dirname((spawn as jest.Mock).mock.calls[0][1][4]), {
        force: true,
        recursive: true,
      });
      await expect((tool as any).readUsedStillsRounds(taskDir)).resolves.toBe(0);
    } finally {
      await realRm(root, { recursive: true, force: true });
    }
  });

  it('clamps a stills round to authorDeadlineAt', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-stills-deadline-'));
    const taskDir = path.join(root, '.generated', 'remotion-tasks', 'task');
    const remotionDir = path.join(root, 'remotion');
    const cli = path.join(remotionDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    await fs.mkdir(path.dirname(cli), { recursive: true });
    await fs.mkdir(path.join(taskDir, 'stills'), { recursive: true });
    await fs.writeFile(cli, '');
    await fs.writeFile(path.join(taskDir, 'GeneratedLesson.tsx'), 'export {};');
    await fs.writeFile(path.join(taskDir, 'props.json'), '{}');
    (validateAuthorTaskDir as jest.Mock).mockResolvedValue({ ok: true, errors: [] });
    jest.spyOn(RenderStillsTool.prototype as any, 'findRemotionRoot').mockReturnValue(remotionDir);
    const child = new EventEmitter() as any;
    child.stderr = new EventEmitter();
    child.kill = jest.fn();
    (spawn as jest.Mock).mockReturnValue(child);
    jest.useFakeTimers();
    const realRm = fs.rm.bind(fs);
    jest.spyOn(fs, 'rm').mockResolvedValue(undefined);
    try {
      const pending = new RenderStillsTool().execute(
        { taskDir, compositionId: 'Lesson', frames: [0] },
        {
          ageGroup: '5-6',
          conversationId: 'c',
          abortSignal: new AbortController().signal,
          extra: { authorDeadlineAt: Date.now() + 50 },
        },
      );
      for (let i = 0; i < 50 && !(spawn as jest.Mock).mock.calls.length; i += 1) {
        await fs.readFile(path.join(taskDir, 'GeneratedLesson.tsx'));
      }
      const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      jest.advanceTimersByTime(50);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      child.emit('close', null);
      await assertion;
    } finally {
      await realRm(root, { recursive: true, force: true });
    }
  });

  it('QA passes the signal to the provider and never persists an aborted verdict', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingxi-qa-cancel-'));
    const frame = path.join(dir, 'frame.png');
    await fs.writeFile(frame, 'image');
    const parent = new AbortController();
    const chatCompletion = jest.fn(async (_messages, _tools, _max, _force, _model, options) => {
      expect(options.signal).toBe(parent.signal);
      parent.abort();
      return { content: '{"score":100,"issues":[]}' };
    });
    try {
      const service = new VisualQaService({ visionModel: 'vision', chatCompletion } as any);
      await expect(
        service.reviewVideo({
          topic: 'cancel',
          scenes: [{ sceneId: 's1', narration: 'late', frames: [frame] }],
          persistDir: dir,
          signal: parent.signal,
        }),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(chatCompletion).toHaveBeenCalledTimes(1);
      await expect(fs.access(path.join(dir, 'verdict.json'))).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('visualQa tool forwards context.abortSignal', async () => {
    const parent = new AbortController();
    const reviewVideo = jest
      .fn()
      .mockResolvedValue({ score: 100, passed: true, framesReviewed: 1, perScene: [], issues: [] });
    const tool = new VisualQaTool({} as any);
    (tool as any).qa = { reviewVideo };
    await tool.execute(
      { topic: 'x', scenes: [{ sceneId: 's', narration: 'n', frames: ['f'] }] },
      { ageGroup: '5-6', conversationId: 'c', extra: {}, abortSignal: parent.signal },
    );
    expect(reviewVideo.mock.calls[0][0].signal).toBe(parent.signal);
  });
});
