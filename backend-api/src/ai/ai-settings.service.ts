import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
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
  AI_SETTINGS_TTL_MS,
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
  /** True when the environment configures AI wrongly: AI is off until the operator corrects it. */
  environmentInvalid: boolean;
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
    // The SDK wraps a refused connection or an unknown host too, with no status.
    if (error.statusCode === undefined) return 'network';
    const status = error.statusCode;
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
export class AiSettingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AiSettingsService.name);
  private reloadTimer: ReturnType<typeof setInterval> | undefined;
  private lastUnusable: string | undefined;

  constructor(@InjectRepository(AiSettings) private readonly repo: Repository<AiSettings>) {}

  async onModuleInit(): Promise<void> {
    setSavedAiLoader(() => this.loadSaved());
    await reloadSavedAi();
    // A server that gets no AI call for a while would otherwise use an old key or limit once more.
    this.reloadTimer = setInterval(() => {
      if (!environmentOwnsAi()) void reloadSavedAi();
    }, AI_SETTINGS_TTL_MS);
    this.reloadTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.reloadTimer);
  }

  private async loadSaved(): Promise<SavedAi | null> {
    const row = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    return row ? this.usable(row) : null;
  }

  /** The saved row as a usable configuration, or null. Anything unusable is logged once, by kind only. */
  private usable(row: AiSettings): SavedAi | null {
    try {
      const fields: SavedAiFields = {
        provider: row.provider,
        model: row.model,
        baseUrl: row.baseUrl,
        monthlyTokenLimit: row.monthlyTokenLimit,
      };
      const config = configFromSaved(fields, decryptKey(row.apiKeyEncrypted));
      this.lastUnusable = undefined;
      return { fields, config, updatedAt: row.updatedAt, updatedBy: row.updatedBy };
    } catch (error) {
      const reason = error instanceof AiSettingsError ? error.reason ?? error.code : 'unreadable';
      if (this.lastUnusable !== reason)
        this.logger.warn(
          `saved AI settings are not used (${reason}); save them again on the AI settings screen`,
        );
      this.lastUnusable = reason;
      return null;
    }
  }

  /** What the admin screen shows. Reloads first so the screen never shows a stale row. */
  async view(): Promise<AiSettingsView> {
    await reloadSavedAi();
    const row = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    const resolved = resolveAi();
    const source = resolved?.source ?? 'none';
    const readOnly = environmentOwnsAi();
    return {
      source,
      readOnly,
      environmentInvalid: readOnly && !resolved,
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
    const row = this.repo.create({
      id: SINGLETON_ID,
      provider: input.provider,
      model: input.model,
      baseUrl: input.baseUrl,
      apiKeyEncrypted,
      monthlyTokenLimit: input.monthlyTokenLimit,
      updatedBy: actor,
      updatedAt: new Date().toISOString(),
    });
    await this.repo.save(row);
    // The row just written, not a second read: a clear could finish while that read is pending.
    rememberSavedAi(this.usable(row));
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
