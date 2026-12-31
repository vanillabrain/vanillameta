import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { APICallError, generateText } from 'ai';
import { randomUUID } from 'crypto';
import { Repository } from 'typeorm';
import { decryptConnectionConfig, encryptConnectionConfig } from '../utils/crypto.util';
import { AiModel } from './entities/ai-model.entity';
import { AiSettings } from './entities/ai-settings.entity';
import { AiProviderConfig, LONGEST_ANSWER_TOKENS, outputLimit } from './providers/ai-config';
import {
  AiSettingsError,
  SavedAiFields,
  configFromSaved,
  parseAiSettingsInput,
} from './providers/ai-settings-config';
import {
  AI_SETTINGS_TTL_MS,
  OtherAi,
  SavedAi,
  environmentOwnsAi,
  rememberSavedAi,
  reloadSavedAi,
  resolveAi,
  setSavedAiLoader,
} from './providers/ai-resolve';
import { ModelListError, ModelOption, listModels } from './providers/model-list';
import { resolveLanguageModel } from './providers/provider-registry';

const SINGLETON_ID = 1;
const TEST_TIMEOUT_MS = 15_000;
const ENCRYPTED_PREFIX = 'enc:v1:';
const MAX_MODELS = 10;
const MAX_NAME_LENGTH = 80;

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
  source: 'env' | 'settings' | 'none';
  readOnly: boolean;
  environmentInvalid: boolean;
  configured: boolean;
  effective: {
    provider: string | null;
    model: string | null;
    baseUrl: string | null;
    monthlyTokenLimit: number | null;
  };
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
  /** The AIs people may pick besides the default. */
  models: {
    id: string;
    name: string;
    provider: string;
    model: string;
    baseUrl: string | null;
    usable: boolean;
    updatedAt: string;
    updatedBy: string;
  }[];
}

export function classifyAiFailure(error: unknown): AiTestCategory {
  const answered = APICallError.isInstance(error)
    ? { status: error.statusCode }
    : error instanceof ModelListError
    ? { status: error.status }
    : null;
  if (answered) {
    const { status } = answered;
    // The SDK wraps a refused connection or an unknown host too, with no status.
    if (status === undefined) return 'network';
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
  private readonly unusableModels = new Set<string>();

  constructor(
    @InjectRepository(AiSettings) private readonly repo: Repository<AiSettings>,
    @InjectRepository(AiModel) private readonly models: Repository<AiModel>,
  ) {}

  async onModuleInit(): Promise<void> {
    setSavedAiLoader(() => this.loadSaved());
    await reloadSavedAi();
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
    const saved = row ? this.usable(row) : null;
    if (!saved) return null;
    // The default keeps working when the list of the others cannot be read.
    const others = await this.usableModels().catch(() => []);
    return { ...saved, others };
  }

  private modelRows(): Promise<AiModel[]> {
    return this.models.find({ order: { updatedAt: 'ASC', id: 'ASC' } });
  }

  /** A row whose key cannot be read is left out, so the rest keep working. */
  private async usableModels(): Promise<OtherAi[]> {
    return (await this.modelRows()).flatMap(row => {
      try {
        const config = configFromSaved(
          { provider: row.provider, model: row.model, baseUrl: row.baseUrl, monthlyTokenLimit: 1 },
          decryptKey(row.apiKeyEncrypted),
        );
        this.unusableModels.delete(row.id);
        return [{ id: row.id, name: row.name, config }];
      } catch {
        if (!this.unusableModels.has(row.id))
          this.logger.warn(`the added AI ${row.id} is not used; remove it and add it again`);
        this.unusableModels.add(row.id);
        return [];
      }
    });
  }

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
      models: (await this.modelRows()).map(other => ({
        id: other.id,
        name: other.name,
        provider: other.provider,
        model: other.model,
        baseUrl: other.baseUrl,
        usable: Boolean(resolved?.others.some(({ id }) => id === other.id)),
        updatedAt: other.updatedAt,
        updatedBy: other.updatedBy,
      })),
    };
  }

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
        throw new AiSettingsError('AI_KEY_STORAGE_UNAVAILABLE');
      }
    }
    // An added AI that took the default's key follows its replacement; the same ciphertext marks the copy.
    const sameAddress =
      existing?.provider === input.provider && (existing.baseUrl ?? null) === input.baseUrl;
    if (sameAddress && existing.apiKeyEncrypted && apiKeyEncrypted !== existing.apiKeyEncrypted)
      await this.models.update({ apiKeyEncrypted: existing.apiKeyEncrypted }, { apiKeyEncrypted });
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
    rememberSavedAi(await this.loadSaved());
    return this.view();
  }

  /**
   * Adds an AI people may pick. The default comes first: it holds the monthly limit for all of them. A key
   * left empty is the default's, and only for the same provider and address.
   */
  async addModel(body: unknown, actor: string): Promise<AiSettingsView> {
    if (environmentOwnsAi()) throw new AiSettingsError('AI_ENV_CONFIGURED');
    const main = await this.repo.findOne({ where: { id: SINGLETON_ID } });
    if (!main) throw new AiSettingsError('AI_SETTINGS_INVALID', 'default_required');
    const fields =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const name = typeof fields.name === 'string' ? fields.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH)
      throw new AiSettingsError('AI_SETTINGS_INVALID', 'name');
    const input = parseAiSettingsInput(
      { ...fields, monthlyTokenLimit: main.monthlyTokenLimit },
      { provider: main.provider, baseUrl: main.baseUrl, keySaved: Boolean(main.apiKeyEncrypted) },
    );
    const others = await this.modelRows();
    if (others.length >= MAX_MODELS) throw new AiSettingsError('AI_SETTINGS_INVALID', 'too_many');
    if (others.some(other => other.name.toLowerCase() === name.toLowerCase()))
      throw new AiSettingsError('AI_SETTINGS_INVALID', 'name_taken');
    let apiKeyEncrypted = main.apiKeyEncrypted;
    if (input.apiKey === undefined) decryptKey(apiKeyEncrypted);
    else
      try {
        apiKeyEncrypted = encryptConnectionConfig(input.apiKey);
      } catch {
        throw new AiSettingsError('AI_KEY_STORAGE_UNAVAILABLE');
      }
    try {
      await this.models.insert({
        id: randomUUID(),
        name,
        provider: input.provider,
        model: input.model,
        baseUrl: input.baseUrl,
        apiKeyEncrypted,
        updatedBy: actor,
        updatedAt: new Date().toISOString(),
      });
    } catch (error) {
      // Somebody else added the same name meanwhile.
      if (await this.models.findOneBy({ name }))
        throw new AiSettingsError('AI_SETTINGS_INVALID', 'name_taken');
      throw error;
    }
    rememberSavedAi(await this.loadSaved());
    return this.view();
  }

  async removeModel(id: string): Promise<AiSettingsView> {
    if (environmentOwnsAi()) throw new AiSettingsError('AI_ENV_CONFIGURED');
    await this.models.delete({ id });
    rememberSavedAi(await this.loadSaved());
    return this.view();
  }

  async clear(): Promise<AiSettingsView> {
    if (environmentOwnsAi()) throw new AiSettingsError('AI_ENV_CONFIGURED');
    // Their keys would stay behind, saved and out of use.
    if (await this.models.count())
      throw new AiSettingsError('AI_SETTINGS_INVALID', 'others_remain');
    await this.repo.delete({ id: SINGLETON_ID });
    rememberSavedAi(null);
    return this.view();
  }

  /** What a draft would call, with the saved key only for the address it was saved for. */
  private async draftConfig(body: unknown): Promise<AiProviderConfig> {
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
    return {
      provider: input.provider,
      model: input.model,
      apiKey: input.apiKey ?? decryptKey(existing?.apiKeyEncrypted ?? null),
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      noRedirects: true,
    };
  }

  /** The models a provider and key can call, for the screen to choose from before anything is saved. */
  async modelOptions(
    body: unknown,
  ): Promise<{ ok: true; models: ModelOption[] } | { ok: false; category: AiTestCategory }> {
    const fields = typeof body === 'object' && body !== null ? body : {};
    // Neither is chosen yet, and the list does not depend on them.
    const config = await this.draftConfig({ ...fields, model: 'any', monthlyTokenLimit: 1 });
    try {
      return { ok: true, models: await listModels(config, AbortSignal.timeout(TEST_TIMEOUT_MS)) };
    } catch (error) {
      return { ok: false, category: classifyAiFailure(error) };
    }
  }

  async test(body: unknown): Promise<{ ok: true } | { ok: false; category: AiTestCategory }> {
    const config = await this.draftConfig(body);
    try {
      await generateText({
        model: resolveLanguageModel(config),
        prompt: 'Reply with OK.',
        temperature: 0,
        // As long as a real artifact request, so a model that refuses that limit fails here, not later.
        maxOutputTokens: outputLimit(config, LONGEST_ANSWER_TOKENS),
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, category: classifyAiFailure(error) };
    }
  }
}
