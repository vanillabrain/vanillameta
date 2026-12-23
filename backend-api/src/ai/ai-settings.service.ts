import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { APICallError, generateText } from 'ai';
import { Repository } from 'typeorm';
import { decryptConnectionConfig, encryptConnectionConfig } from '../utils/crypto.util';
import { AiSettings } from './entities/ai-settings.entity';
import { AiProviderConfig } from './providers/ai-config';
import {
  AiSettingsError,
  SavedAiFields,
  configFromSaved,
  parseAiSettingsInput,
} from './providers/ai-settings-config';
import {
  SavedAi,
  environmentOwnsAi,
  rememberSavedAi,
  reloadSavedAi,
  resolveAi,
  setSavedAiLoader,
} from './providers/ai-resolve';
import { resolveLanguageModel } from './providers/provider-registry';

/** The one row this server keeps. */
const SINGLETON_ID = 1;
const TEST_TIMEOUT_MS = 10_000;
const ENCRYPTED_PREFIX = 'enc:v1:';

/** The fixed categories a connection test reports. Never the provider's text. */
export type AiTestCategory =
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'redirect'
  | 'rejected'
  | 'provider_error'
  | 'timeout'
  | 'network';

export interface AiSettingsView {
  /** Where the AI in effect comes from. `none` when AI is not configured at all. */
  source: 'env' | 'settings' | 'none';
  /** True when the environment configures AI: the admin screen then changes nothing. */
  readOnly: boolean;
  configured: boolean;
  effective: {
    provider: string | null;
    model: string | null;
    baseUrl: string | null;
    monthlyTokenLimit: number | null;
  };
  /** The row as saved, without the key. `usable` is false when the row cannot be used as it is. */
  saved: {
    provider: string;
    model: string;
    baseUrl: string | null;
    monthlyTokenLimit: number;
    apiKeySaved: boolean;
    usable: boolean;
    updatedAt: string;
    updatedBy: string;
  } | null;
}

/** Turns a provider failure into a fixed category. The provider's body and message are dropped. */
export function classifyAiFailure(error: unknown): AiTestCategory {
  if (APICallError.isInstance(error)) {
    const status = error.statusCode ?? 0;
    if (status === 401 || status === 403) return 'auth';
    if (status === 404) return 'not_found';
    if (status === 429) return 'rate_limited';
    if (status >= 300 && status < 400) return 'redirect';
    if (status === 400 || status === 422) return 'rejected';
    if (status >= 500) return 'provider_error';
    return 'provider_error';
  }
  const name = (error as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout';
  return 'network';
}

const decryptKey = (stored: string | null): string => {
  if (!stored || !stored.startsWith(ENCRYPTED_PREFIX))
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'api_key_required');
  return decryptConnectionConfig(stored);
};

@Injectable()
export class AiSettingsService implements OnModuleInit {
  private readonly logger = new Logger(AiSettingsService.name);

  constructor(@InjectRepository(AiSettings) private readonly repo: Repository<AiSettings>) {}

  async onModuleInit(): Promise<void> {
    setSavedAiLoader(() => this.loadSaved());
    await reloadSavedAi();
  }

  /** The saved row as a usable configuration, or null. Anything unusable is logged by kind only. */
  private async loadSaved(): Promise<SavedAi | null> {
    const row = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    if (!row) return null;
    try {
      const fields: SavedAiFields = {
        provider: row.provider,
        model: row.model,
        baseUrl: row.baseUrl,
        monthlyTokenLimit: row.monthlyTokenLimit,
      };
      const config = configFromSaved(fields, decryptKey(row.apiKeyEncrypted));
      return { fields, config, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
    } catch (error) {
      const reason = error instanceof AiSettingsError ? error.reason ?? error.code : 'unreadable';
      this.logger.warn(
        `saved AI settings are not used (${reason}); save them again on the AI settings screen`,
      );
      return null;
    }
  }

  /** What the admin screen shows. Reloads first so the screen never shows a stale row. */
  async view(): Promise<AiSettingsView> {
    await reloadSavedAi();
    const row = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    const resolved = resolveAi();
    const source = resolved?.source ?? 'none';
    return {
      source,
      readOnly: source === 'env',
      configured: resolved !== null,
      effective: resolved
        ? {
            provider: resolved.config.provider,
            model: resolved.config.model,
            baseUrl: resolved.config.baseUrl ?? null,
            monthlyTokenLimit: resolved.monthlyTokenLimit,
          }
        : { provider: null, model: null, baseUrl: null, monthlyTokenLimit: null },
      saved: row
        ? {
            provider: row.provider,
            model: row.model,
            baseUrl: row.baseUrl,
            monthlyTokenLimit: row.monthlyTokenLimit,
            apiKeySaved: Boolean(row.apiKeyEncrypted),
            usable: source === 'settings',
            updatedAt: row.updatedAt,
            updatedBy: row.updatedBy,
          }
        : null,
    };
  }

  /**
   * Saves the one configuration. Refused while the environment configures AI, when no key can be
   * encrypted, or when the submission is incomplete. The key is written encrypted and never returned.
   */
  async save(body: unknown, actor: string): Promise<AiSettingsView> {
    if (environmentOwnsAi()) throw new AiSettingsError('AI_ENV_CONFIGURED');
    const existing = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    const input = parseAiSettingsInput(
      body,
      existing
        ? {
            provider: existing.provider,
            baseUrl: existing.baseUrl,
            keySaved: Boolean(existing.apiKeyEncrypted),
          }
        : null,
    );
    let apiKeyEncrypted = existing?.apiKeyEncrypted ?? null;
    if (input.apiKey !== undefined) {
      try {
        apiKeyEncrypted = encryptConnectionConfig(input.apiKey);
      } catch {
        // No cipher secret is configured. Refusing is the only option: a plain-text key is never stored.
        throw new AiSettingsError('AI_KEY_STORAGE_UNAVAILABLE');
      }
    }
    await this.repo.save(
      this.repo.create({
        id: SINGLETON_ID,
        provider: input.provider,
        model: input.model,
        baseUrl: input.baseUrl,
        apiKeyEncrypted,
        monthlyTokenLimit: input.monthlyTokenLimit,
        updatedBy: actor,
        updatedAt: new Date().toISOString(),
      }),
    );
    rememberSavedAi(await this.loadSaved());
    return this.view();
  }

  /** Removes the saved configuration. Refused while the environment configures AI. */
  async clear(): Promise<AiSettingsView> {
    if (environmentOwnsAi()) throw new AiSettingsError('AI_ENV_CONFIGURED');
    await this.repo.delete({ id: SINGLETON_ID });
    rememberSavedAi(null);
    return this.view();
  }

  /**
   * One small request to the provider the draft names, with the same transport as a saved
   * configuration (no redirects followed). Returns success or a fixed category. Not written to the
   * usage ledger and not counted against any quota: it is an administrator's check.
   */
  async test(body: unknown): Promise<{ ok: true } | { ok: false; category: AiTestCategory }> {
    const existing = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    const input = parseAiSettingsInput(
      body,
      existing
        ? {
            provider: existing.provider,
            baseUrl: existing.baseUrl,
            keySaved: Boolean(existing.apiKeyEncrypted),
          }
        : null,
    );
    const apiKey = input.apiKey ?? decryptKey(existing?.apiKeyEncrypted ?? null);
    const config: AiProviderConfig = {
      provider: input.provider,
      model: input.model,
      apiKey,
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      noRedirects: true,
    };
    try {
      await generateText({
        model: resolveLanguageModel(config),
        prompt: 'Reply with OK.',
        temperature: 0,
        maxOutputTokens: 16,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, category: classifyAiFailure(error) };
    }
  }
}
