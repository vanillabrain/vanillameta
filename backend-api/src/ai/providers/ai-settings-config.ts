import { AiProviderConfig, AiProviderName, validBaseUrl } from './ai-config';

export const SAVED_AI_PROVIDERS = ['anthropic', 'openai', 'openai-compatible'] as const;
export type SavedAiProvider = (typeof SAVED_AI_PROVIDERS)[number];

export const MAX_MONTHLY_TOKEN_LIMIT = 2_000_000_000;
const MAX_MODEL_LENGTH = 200;
const MAX_BASE_URL_LENGTH = 500;
const MAX_API_KEY_LENGTH = 500;

export type AiSettingsReason =
  | 'provider'
  | 'model'
  | 'base_url'
  | 'base_url_not_allowed'
  | 'monthly_limit'
  | 'api_key'
  | 'api_key_required'
  | 'name'
  | 'name_taken'
  | 'too_many'
  | 'default_required'
  | 'others_remain';

export class AiSettingsError extends Error {
  constructor(
    readonly code: 'AI_SETTINGS_INVALID' | 'AI_ENV_CONFIGURED' | 'AI_KEY_STORAGE_UNAVAILABLE',
    readonly reason?: AiSettingsReason,
  ) {
    super(code);
    this.name = 'AiSettingsError';
  }
}

export interface AiSettingsInput {
  provider: SavedAiProvider;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
  apiKey: string | undefined;
}

export interface SavedAiFields {
  provider: string;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
  };
}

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
