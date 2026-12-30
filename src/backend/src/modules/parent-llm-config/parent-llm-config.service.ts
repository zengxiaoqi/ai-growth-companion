import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Repository } from 'typeorm';
import { ParentLlmConfig } from '../../database/entities/parent-llm-config.entity';
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
  sanitizeLlmError,
  validateExternalHttpsUrl,
} from '../../common/llm-config';
import { resolveJwtSecret } from '../../common/jwt-secret';
import type { LlmProviderOverride } from '../../agent-framework/core';

export interface ParentLlmConfigView {
  configured: boolean;
  enabled: boolean;
  /** True when this family's AI calls currently use the custom endpoint. */
  active: boolean;
  baseUrl: string | null;
  model: string | null;
  casualModel: string | null;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
}

export interface SaveParentLlmConfigInput {
  baseUrl?: unknown;
  model?: unknown;
  casualModel?: unknown;
  apiKey?: unknown;
  enabled?: unknown;
  parentId?: unknown;
}

export interface TestParentLlmConfigInput {
  baseUrl?: unknown;
  model?: unknown;
  apiKey?: unknown;
  parentId?: unknown;
}

export interface TestConnectionResult {
  success: boolean;
  message: string;
  latencyMs: number;
  model?: string;
}

const TEST_TIMEOUT_MS = 15_000;

@Injectable()
export class ParentLlmConfigService {
  private readonly logger = new Logger(ParentLlmConfigService.name);

  constructor(
    @InjectRepository(ParentLlmConfig)
    private readonly configRepository: Repository<ParentLlmConfig>,
    private readonly configService: ConfigService,
  ) {}

  // ─────────────────────────────────────────────────────────────
  // Encryption key resolution
  // ─────────────────────────────────────────────────────────────

  /**
   * Prefer a dedicated LLM_CONFIG_ENCRYPTION_KEY; fall back to JWT_SECRET
   * (documented). resolveJwtSecret supplies the dev-only ephemeral secret when
   * both are unset outside production.
   */
  private encryptionSecret(): string {
    const dedicated = this.configService.get<string>('LLM_CONFIG_ENCRYPTION_KEY')?.trim();
    if (dedicated) return dedicated;
    const jwt = this.configService.get<string>('JWT_SECRET')?.trim();
    if (jwt) return jwt;
    return resolveJwtSecret(this.configService);
  }

  private decryptStoredKey(entity: ParentLlmConfig): string | null {
    if (!entity.apiKeyCipher) return null;
    try {
      return decryptApiKey(entity.apiKeyCipher, this.encryptionSecret());
    } catch (error: any) {
      this.logger.warn(
        `Failed to decrypt LLM API key for parent ${entity.parentId}: ${sanitizeLlmError(error)}`,
      );
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // CRUD
  // ─────────────────────────────────────────────────────────────

  private toView(entity: ParentLlmConfig | null): ParentLlmConfigView {
    if (!entity) {
      return {
        configured: false,
        enabled: false,
        active: false,
        baseUrl: null,
        model: null,
        casualModel: null,
        hasApiKey: false,
        apiKeyMasked: null,
        updatedAt: null,
      };
    }
    const plainKey = this.decryptStoredKey(entity);
    const hasApiKey = Boolean(entity.apiKeyCipher);
    const enabled = Boolean(entity.enabled);
    return {
      configured: true,
      enabled,
      active: enabled,
      baseUrl: entity.baseUrl,
      model: entity.model,
      casualModel: entity.casualModel ?? null,
      hasApiKey,
      apiKeyMasked: plainKey ? maskApiKey(plainKey) : null,
      updatedAt: entity.updatedAt ? new Date(entity.updatedAt).toISOString() : null,
    };
  }

  async getView(parentId: number): Promise<ParentLlmConfigView> {
    const entity = await this.configRepository.findOne({ where: { parentId } });
    return this.toView(entity);
  }

  async save(parentId: number, input: SaveParentLlmConfigInput): Promise<ParentLlmConfigView> {
    const existing = await this.configRepository.findOne({ where: { parentId } });

    if (typeof input?.baseUrl !== 'string' || !input.baseUrl.trim()) {
      throw new BadRequestException('接口地址不能为空');
    }
    let baseUrl: string;
    try {
      baseUrl = await validateExternalHttpsUrl(input.baseUrl);
    } catch (error: any) {
      throw new BadRequestException(error?.message || '接口地址无效');
    }

    if (typeof input?.model !== 'string' || !input.model.trim()) {
      throw new BadRequestException('模型名称不能为空');
    }
    const model = input.model.trim();
    if (model.length > 200) {
      throw new BadRequestException('模型名称过长');
    }

    let casualModel: string | null | undefined;
    if (input.casualModel === undefined) {
      casualModel = existing?.casualModel ?? null;
    } else if (input.casualModel === null) {
      casualModel = null;
    } else if (typeof input.casualModel !== 'string') {
      throw new BadRequestException('闲聊模型名称无效');
    } else {
      const trimmed = input.casualModel.trim();
      if (trimmed.length > 200) {
        throw new BadRequestException('闲聊模型名称过长');
      }
      casualModel = trimmed || null;
    }

    let enabled = existing?.enabled ?? true;
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') {
        throw new BadRequestException('enabled 必须为布尔值');
      }
      enabled = input.enabled;
    }

    let apiKeyCipher = existing?.apiKeyCipher ?? null;
    if (input.apiKey !== undefined && input.apiKey !== null) {
      if (typeof input.apiKey !== 'string') {
        throw new BadRequestException('API Key 格式无效');
      }
      const key = input.apiKey.trim();
      if (key) {
        if (key.length > 4096) {
          throw new BadRequestException('API Key 过长');
        }
        apiKeyCipher = encryptApiKey(key, this.encryptionSecret());
      }
      // Empty string means "leave the stored key unchanged".
    }

    const entity = existing ?? this.configRepository.create({ parentId });
    entity.parentId = parentId;
    entity.baseUrl = baseUrl;
    entity.model = model;
    entity.casualModel = casualModel;
    entity.enabled = enabled;
    entity.apiKeyCipher = apiKeyCipher;

    const saved = await this.configRepository.save(entity);
    return this.toView(saved);
  }

  async remove(parentId: number): Promise<{ deleted: boolean }> {
    const result = await this.configRepository.delete({ parentId });
    return { deleted: Boolean(result?.affected) };
  }

  // ─────────────────────────────────────────────────────────────
  // Runtime resolution for AI calls
  // ─────────────────────────────────────────────────────────────

  /**
   * Resolve the effective per-call override for a family. Returns null when
   * no config exists, it is disabled, or the stored key cannot be decrypted —
   * callers then use the system default.
   */
  async resolveOverride(
    parentId: number | null | undefined,
    options: { casual?: boolean } = {},
  ): Promise<LlmProviderOverride | null> {
    if (parentId == null) return null;
    try {
      const entity = await this.configRepository.findOne({ where: { parentId } });
      if (!entity || !Boolean(entity.enabled)) return null;
      const apiKey = entity.apiKeyCipher ? this.decryptStoredKey(entity) : null;
      if (entity.apiKeyCipher && !apiKey) return null;
      const model = options.casual && entity.casualModel ? entity.casualModel : entity.model;
      return {
        baseUrl: entity.baseUrl,
        model,
        apiKey: apiKey ?? undefined,
      };
    } catch (error: any) {
      this.logger.warn(
        `Failed to resolve parent LLM config for parent ${parentId}: ${sanitizeLlmError(error)}`,
      );
      return null;
    }
  }

  // ─────────────────────────────────────────────────────────────
  // Connectivity test
  // ─────────────────────────────────────────────────────────────

  async testConnection(
    parentId: number,
    input: TestParentLlmConfigInput = {},
  ): Promise<TestConnectionResult> {
    const saved = await this.configRepository.findOne({ where: { parentId } });

    const rawBaseUrl =
      typeof input.baseUrl === 'string' && input.baseUrl.trim()
        ? input.baseUrl
        : saved?.baseUrl;
    if (!rawBaseUrl) {
      throw new BadRequestException('请先填写接口地址');
    }
    let baseUrl: string;
    try {
      baseUrl = await validateExternalHttpsUrl(rawBaseUrl);
    } catch (error: any) {
      throw new BadRequestException(error?.message || '接口地址无效');
    }

    const model =
      typeof input.model === 'string' && input.model.trim()
        ? input.model.trim()
        : saved?.model;
    if (!model) {
      throw new BadRequestException('请先填写模型名称');
    }

    let apiKey: string | null;
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      apiKey = input.apiKey.trim();
    } else {
      apiKey = saved ? this.decryptStoredKey(saved) : null;
    }

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 8,
          stream: false,
        }),
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startedAt;
      const rawBody = await response.text().catch(() => '');

      if (!response.ok) {
        let detail = '';
        try {
          const parsed = JSON.parse(rawBody);
          detail = parsed?.error?.message || parsed?.message || '';
        } catch {
          detail = rawBody.slice(0, 200);
        }
        const message = sanitizeLlmError(detail || `HTTP ${response.status}`, [apiKey]);
        return {
          success: false,
          message: `接口返回 HTTP ${response.status}${message ? `：${message}` : ''}`,
          latencyMs,
        };
      }

      try {
        const parsed = JSON.parse(rawBody);
        if (!Array.isArray(parsed?.choices)) {
          return {
            success: false,
            message: '接口响应不是有效的 OpenAI 兼容格式（缺少 choices）',
            latencyMs,
          };
        }
      } catch {
        return {
          success: false,
          message: '接口响应不是有效的 JSON',
          latencyMs,
        };
      }

      return {
        success: true,
        message: '连接成功',
        latencyMs,
        model,
      };
    } catch (error: any) {
      const latencyMs = Date.now() - startedAt;
      const aborted =
        controller.signal.aborted ||
        error?.name === 'AbortError' ||
        error?.name === 'TimeoutError';
      return {
        success: false,
        message: aborted
          ? '连接超时（15 秒）'
          : `连接失败：${sanitizeLlmError(error, [apiKey])}`,
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
