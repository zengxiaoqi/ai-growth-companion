import { BadRequestException } from '@nestjs/common';
import * as llmConfigModule from '../../src/common/llm-config';
import { validateExternalHttpsUrl } from '../../src/common/llm-config/ssrf';
import {
  ParentLlmConfigService,
  type SaveParentLlmConfigInput,
} from '../../src/modules/parent-llm-config/parent-llm-config.service';
import { ParentLlmConfig } from '../../src/database/entities/parent-llm-config.entity';

jest.mock('../../src/common/llm-config/ssrf', () => {
  const actual = jest.requireActual('../../src/common/llm-config/ssrf');
  return { ...actual, validateExternalHttpsUrl: jest.fn() };
});

const validateMock = validateExternalHttpsUrl as unknown as jest.Mock;

const ENCRYPTION_KEY = 'test-parent-llm-encryption-key';
const API_KEY = 'sk-parent-secret-1234567890';

function createMemoryRepo() {
  let nextId = 1;
  const rows = new Map<number, ParentLlmConfig>();
  const repo: any = {
    findOne: jest.fn(async ({ where }: any) => {
      for (const row of rows.values()) {
        if (where.parentId !== undefined && row.parentId === where.parentId) return row;
      }
      return null;
    }),
    create: jest.fn((data: Partial<ParentLlmConfig>) => ({ ...data })),
    save: jest.fn(async (entity: any) => {
      if (!entity.id) entity.id = nextId++;
      entity.createdAt = entity.createdAt ?? new Date();
      entity.updatedAt = new Date();
      rows.set(entity.id, entity);
      return entity;
    }),
    delete: jest.fn(async ({ parentId }: any) => {
      let affected = 0;
      for (const [id, row] of rows.entries()) {
        if (row.parentId === parentId) {
          rows.delete(id);
          affected++;
        }
      }
      return { affected };
    }),
  };
  return { repo, rows };
}

function createService(config: Record<string, string | undefined> = {}) {
  const { repo } = createMemoryRepo();
  const configService = {
    get: jest.fn((key: string) => config[key]),
  };
  const service = new ParentLlmConfigService(repo, configService as any);
  return { service, repo, configService };
}

describe('ParentLlmConfigService', () => {
  beforeEach(() => {
    validateMock.mockReset();
    validateMock.mockImplementation(async (raw: string) => raw.trim().replace(/\/+$/, ''));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const baseInput: SaveParentLlmConfigInput = {
    baseUrl: 'https://api.example.com/v1',
    model: 'gpt-4o-mini',
    apiKey: API_KEY,
    enabled: true,
  };

  it('encrypts the API key at rest and exposes only hasApiKey + masked tail', async () => {
    const { service, repo } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });

    const view = await service.save(1, baseInput);

    const stored = repo.save.mock.calls[0][0] as ParentLlmConfig;
    expect(stored.apiKeyCipher).toMatch(/^v1:/);
    expect(stored.apiKeyCipher).not.toContain(API_KEY);
    expect(llmConfigModule.decryptApiKey(stored.apiKeyCipher!, ENCRYPTION_KEY)).toBe(API_KEY);

    expect(view).toMatchObject({
      configured: true,
      enabled: true,
      active: true,
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      casualModel: null,
      hasApiKey: true,
      apiKeyMasked: '****7890',
    });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(API_KEY);
    expect(serialized).not.toContain('apiKeyCipher');
  });

  it('falls back to deriving the encryption key from JWT_SECRET', async () => {
    const { service, repo } = createService({ JWT_SECRET: 'jwt-secret-for-tests-1234567890' });
    await service.save(1, baseInput);
    const stored = repo.save.mock.calls[0][0] as ParentLlmConfig;
    expect(llmConfigModule.decryptApiKey(stored.apiKeyCipher!, 'jwt-secret-for-tests-1234567890')).toBe(
      API_KEY,
    );
  });

  it('keeps the stored key when apiKey is omitted or empty', async () => {
    const { service, repo } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await service.save(1, baseInput);
    const firstCipher = (repo.save.mock.calls[0][0] as ParentLlmConfig).apiKeyCipher;

    const view = await service.save(1, {
      baseUrl: 'https://api.example.com/v2',
      model: 'gpt-4o',
      apiKey: '',
      enabled: true,
    });

    const stored = repo.save.mock.calls[1][0] as ParentLlmConfig;
    expect(stored.apiKeyCipher).toBe(firstCipher);
    expect(stored.baseUrl).toBe('https://api.example.com/v2');
    expect(view.hasApiKey).toBe(true);
    expect(view.apiKeyMasked).toBe('****7890');
  });

  it('replaces the key when a new apiKey is supplied', async () => {
    const { service, repo } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await service.save(1, baseInput);
    await service.save(1, { ...baseInput, apiKey: 'sk-new-key-9999' });
    const stored = repo.save.mock.calls[1][0] as ParentLlmConfig;
    expect(llmConfigModule.decryptApiKey(stored.apiKeyCipher!, ENCRYPTION_KEY)).toBe(
      'sk-new-key-9999',
    );
  });

  it('validates baseUrl and model', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    validateMock.mockRejectedValueOnce(new Error('接口地址必须使用 https://'));

    await expect(service.save(1, { ...baseInput, baseUrl: 'http://x.com' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.save(1, { ...baseInput, model: '  ' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('resolves overrides for enabled config, including casual model selection', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await service.save(1, {
      ...baseInput,
      casualModel: 'gpt-4o-mini-casual',
    });

    await expect(service.resolveOverride(1)).resolves.toEqual({
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: API_KEY,
    });
    await expect(service.resolveOverride(1, { casual: true })).resolves.toEqual({
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini-casual',
      apiKey: API_KEY,
    });
    // No casualModel → casual falls back to main model
    await service.save(1, { ...baseInput, casualModel: null });
    await expect(service.resolveOverride(1, { casual: true })).resolves.toMatchObject({
      model: 'gpt-4o-mini',
    });
  });

  it('returns null override when missing or disabled', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await expect(service.resolveOverride(1)).resolves.toBeNull();
    await service.save(1, { ...baseInput, enabled: false });
    await expect(service.resolveOverride(1)).resolves.toBeNull();
    const view = await service.getView(1);
    expect(view).toMatchObject({ configured: true, enabled: false, active: false });
  });

  it('removes the config', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await service.save(1, baseInput);
    await expect(service.remove(1)).resolves.toEqual({ deleted: true });
    await expect(service.remove(1)).resolves.toEqual({ deleted: false });
  });

  it('tests connectivity and sanitizes provider errors', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    const fetchMock = jest.spyOn(global as any, 'fetch');

    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [{ message: { content: 'pong' } }] }),
    } as any);
    await expect(
      service.testConnection(1, {
        baseUrl: 'https://api.example.com/v1',
        model: 'gpt-4o-mini',
        apiKey: API_KEY,
      }),
    ).resolves.toMatchObject({ success: true, model: 'gpt-4o-mini' });

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: `bad key ${API_KEY}` } }),
    } as any);
    const failed = await service.testConnection(1, {
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: API_KEY,
    });
    expect(failed.success).toBe(false);
    expect(failed.message).not.toContain(API_KEY);
    expect(failed.message).toContain('401');
  });

  it('tests using the saved config when body fields are omitted', async () => {
    const { service } = createService({ LLM_CONFIG_ENCRYPTION_KEY: ENCRYPTION_KEY });
    await service.save(1, baseInput);
    const fetchMock = jest.spyOn(global as any, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ choices: [] }),
    } as any);

    const result = await service.testConnection(1, {});
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.example.com/v1/chat/completions',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Bearer ${API_KEY}` }),
      }),
    );
  });
});
