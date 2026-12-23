import { AiProviderConfig, AiProviderName, validBaseUrl } from './ai-config';

/**
 * The providers an administrator can choose on the admin screen. `codex` is the local development
 * provider and is environment-only; a saved configuration never selects it.
 */
export const SAVED_AI_PROVIDERS = ['anthropic', 'openai', 'openai-compatible'] as const;
export type SavedAiProvider = (typeof SAVED_AI_PROVIDERS)[number];

/** The monthly ceiling must fit a PostgreSQL `integer` column. */
export const MAX_MONTHLY_TOKEN_LIMIT = 2_000_000_000;
const MAX_MODEL_LENGTH = 200;
const MAX_BASE_URL_LENGTH = 500;
const MAX_API_KEY_LENGTH = 500;

/**
 * Why a saved configuration was refused. Only these fixed reasons leave the server; a value the
 * administrator typed is never echoed back, so a key cannot appear in an error.
 */
export type AiSettingsReason =
  | 'provider'
  | 'model'
  | 'base_url'
  | 'base_url_not_allowed'
  | 'monthly_limit'
  | 'api_key'
  | 'api_key_required';

export class AiSettingsError extends Error {
  constructor(
    readonly code:
      | 'AI_SETTINGS_INVALID'
      | 'AI_ENV_CONFIGURED'
      | 'AI_KEY_STORAGE_UNAVAILABLE'
      | 'AI_SETTINGS_NOT_FOUND',
    readonly reason?: AiSettingsReason,
  ) {
    super(code);
    this.name = 'AiSettingsError';
  }
}

/** What the screen sends. `apiKey` undefined means "keep the saved key". */
export interface AiSettingsInput {
  provider: SavedAiProvider;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
  apiKey: string | undefined;
  /** True when the provider or the address differs from the saved one. */
  addressChanged: boolean;
}

/** The saved configuration as read from the row, before the key is decrypted. */
export interface SavedAiFields {
  provider: string;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The address a saved provider uses; only the OpenAI-compatible provider takes one from the screen. */
export const normalizeSavedBaseUrl = (provider: SavedAiProvider, raw: unknown): string | null => {
  if (provider !== 'openai-compatible') return null;
  if (typeof raw !== 'string') throw new AiSettingsError('AI_SETTINGS_INVALID', 'base_url');
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_BASE_URL_LENGTH)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'base_url');
  try {
    return validBaseUrl(trimmed, 'baseUrl');
  } catch {
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'base_url');
  }
};

/**
 * Checks what the administrator submitted. `existing` is the saved configuration, if any: a change of
 * provider or address needs the key again, so the saved key is never sent to a new address.
 */
export function parseAiSettingsInput(
  body: unknown,
  existing: { provider: string; baseUrl: string | null; keySaved: boolean } | null,
): AiSettingsInput {
  if (!isObject(body)) throw new AiSettingsError('AI_SETTINGS_INVALID', 'provider');
  const provider = body.provider;
  if (!(SAVED_AI_PROVIDERS as readonly unknown[]).includes(provider))
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'provider');
  const savedProvider = provider as SavedAiProvider;

  const model = typeof body.model === 'string' ? body.model.trim() : '';
  if (!model || model.length > MAX_MODEL_LENGTH)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'model');

  const rawBaseUrl = body.baseUrl;
  const hasBaseUrl = typeof rawBaseUrl === 'string' && rawBaseUrl.trim() !== '';
  if (savedProvider !== 'openai-compatible' && hasBaseUrl)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'base_url_not_allowed');
  const baseUrl = normalizeSavedBaseUrl(savedProvider, rawBaseUrl);

  const limit = body.monthlyTokenLimit;
  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_MONTHLY_TOKEN_LIMIT
  )
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'monthly_limit');

  let apiKey: string | undefined;
  if (body.apiKey !== undefined && body.apiKey !== null && body.apiKey !== '') {
    if (typeof body.apiKey !== 'string' || body.apiKey.trim().length > MAX_API_KEY_LENGTH)
      throw new AiSettingsError('AI_SETTINGS_INVALID', 'api_key');
    apiKey = body.apiKey.trim() || undefined;
  }

  const addressChanged =
    !existing || existing.provider !== savedProvider || (existing.baseUrl ?? null) !== baseUrl;
  if ((addressChanged || !existing?.keySaved) && apiKey === undefined)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'api_key_required');

  return {
    provider: savedProvider,
    model,
    baseUrl,
    monthlyTokenLimit: limit,
    apiKey,
    addressChanged,
  };
}

/**
 * The configuration a saved row means, with its decrypted key. A row that does not pass the same
 * checks as a submission is not used at all: there is never a silent substitute model or provider.
 */
export function configFromSaved(saved: SavedAiFields, apiKey: string): AiProviderConfig {
  const provider = saved.provider as AiProviderName;
  if (!(SAVED_AI_PROVIDERS as readonly string[]).includes(saved.provider))
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'provider');
  const savedProvider = saved.provider as SavedAiProvider;
  if (!saved.model.trim() || saved.model.length > MAX_MODEL_LENGTH)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'model');
  const baseUrl = normalizeSavedBaseUrl(savedProvider, saved.baseUrl ?? '');
  if (savedProvider !== 'openai-compatible' && saved.baseUrl)
    throw new AiSettingsError('AI_SETTINGS_INVALID', 'base_url_not_allowed');
  if (!apiKey) throw new AiSettingsError('AI_SETTINGS_INVALID', 'api_key_required');
  return {
    provider,
    model: saved.model.trim(),
    apiKey,
    ...(baseUrl ? { baseUrl } : {}),
    noRedirects: true,
  };
}
