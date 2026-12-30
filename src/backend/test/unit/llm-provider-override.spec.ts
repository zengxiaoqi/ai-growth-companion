import OpenAI from 'openai/index';
import { LlmClientService } from '../../src/agent-framework/llm/llm-client.service';
import type { LlmProviderOverride } from '../../src/agent-framework/core';

jest.mock('openai/index', () => ({
  __esModule: true,
  default: jest.fn(),
}));

const OpenAIMock = OpenAI as unknown as jest.Mock;

function makeConfigMap() {
  return {
    get: (key: string, def?: string) => def,
  };
}

describe('LlmClientService — per-call provider override', () => {
  const override: LlmProviderOverride = {
    baseUrl: 'https://parent.example.com/v1',
    model: 'parent-model',
    apiKey: 'sk-parent-key',
  };
  let defaultCreate: jest.Mock;
  let overrideCreate: jest.Mock;
  let svc: LlmClientService;

  beforeEach(() => {
    defaultCreate = jest.fn();
    overrideCreate = jest.fn();
    OpenAIMock.mockImplementation((opts: any) => {
      const isOverride = opts?.baseURL === override.baseUrl;
      return {
        chat: { completions: { create: isOverride ? overrideCreate : defaultCreate } },
      };
    });
    svc = new LlmClientService(makeConfigMap() as any);
    (svc as any).client = { chat: { completions: { create: defaultCreate } } };
    (svc as any).resolveReady();
  });

  it('uses the override endpoint and model without touching the default client', async () => {
    overrideCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'from parent model' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });

    const result = await svc.chatCompletion(
      [{ role: 'user', content: 'hi' }],
      undefined,
      undefined,
      undefined,
      'system-model-alias',
      { providerOverride: override },
    );

    expect(result.content).toBe('from parent model');
    expect(defaultCreate).not.toHaveBeenCalled();
    expect(OpenAIMock).toHaveBeenCalledWith({
      baseURL: override.baseUrl,
      apiKey: override.apiKey,
    });
    expect(overrideCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: override.model }),
      expect.any(Object),
    );
  });

  it('falls back to the system default when the override fails', async () => {
    const warnSpy = jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    overrideCreate.mockRejectedValueOnce(new Error('parent endpoint 401 sk-parent-key'));
    defaultCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'from system default' }, finish_reason: 'stop' }],
    });

    const result = await svc.chatCompletion([{ role: 'user', content: 'hi' }], undefined, undefined, undefined, undefined, {
      providerOverride: override,
    });

    expect(result.content).toBe('from system default');
    expect(defaultCreate).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('falling back to system default'));
    const logged = warnSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).not.toContain('sk-parent-key');
  });

  it('does not fall back when the caller aborted', async () => {
    const controller = new AbortController();
    const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
    overrideCreate.mockRejectedValueOnce(abortError);

    await expect(
      svc.chatCompletion(
        [{ role: 'user', content: 'hi' }],
        undefined,
        undefined,
        undefined,
        undefined,
        { providerOverride: override, signal: controller.signal },
      ),
    ).rejects.toBe(abortError);
    expect(defaultCreate).not.toHaveBeenCalled();
  });
});
