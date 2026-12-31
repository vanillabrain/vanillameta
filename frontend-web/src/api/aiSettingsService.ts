import { del, get, post, put } from '@/helpers/apiHelper';

export const AI_PROVIDERS = ['anthropic', 'openai', 'openai-compatible'] as const;
export type AiSettingsProvider = (typeof AI_PROVIDERS)[number];

export type AiTestCategory =
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'redirect'
  | 'rejected'
  | 'provider_error'
  | 'timeout'
  | 'network';

export type AiSettingsSaved = {
  provider: string;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
  apiKeySaved: boolean;
  usable: boolean;
  updatedAt: string;
  updatedBy: string;
} | null;

export type AiSettingsView = {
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
  saved: AiSettingsSaved;
  /** The AIs people may pick besides the default. */
  models: {
    id: string;
    name: string;
    provider: string;
    model: string;
    baseUrl: string | null;
    usable: boolean;
  }[];
};

export type AiSettingsDraft = {
  provider: AiSettingsProvider;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
  apiKey?: string;
};

export type AiTestResult = { ok: true } | { ok: false; category: AiTestCategory };

export type AiSettingsRefusal = { status: number | null; code: string | null; reason: string | null };

export function aiSettingsRefusal(error: unknown): AiSettingsRefusal {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  const envelope = response?.data as { data?: unknown } | null | undefined;
  const body = (envelope?.data ?? {}) as { code?: unknown; error?: unknown; reason?: unknown };
  const text = (value: unknown) => (typeof value === 'string' && value.length <= 80 ? value : null);
  return {
    status: typeof response?.status === 'number' ? response.status : null,
    code: text(body.code) ?? text(body.error),
    reason: text(body.reason),
  };
}

const unwrap = <T>(response: { data?: { data?: unknown } }): T => response.data?.data as T;

export const fetchAiSettings = (): Promise<AiSettingsView> =>
  get('/ai/settings').then(response => unwrap<AiSettingsView>(response));

export const saveAiSettings = (draft: AiSettingsDraft): Promise<AiSettingsView> =>
  put('/ai/settings', draft).then(response => unwrap<AiSettingsView>(response));

export const clearAiSettings = (): Promise<AiSettingsView> =>
  del('/ai/settings').then(response => unwrap<AiSettingsView>(response));

export const addAiModel = (draft: AiSettingsDraft & { name: string }): Promise<AiSettingsView> =>
  post('/ai/settings/models', draft).then(response => unwrap<AiSettingsView>(response));

export const removeAiModel = (id: string): Promise<AiSettingsView> =>
  del(`/ai/settings/models/${encodeURIComponent(id)}`).then(response => unwrap<AiSettingsView>(response));

export type AiModelOption = { id: string; name: string };
export type AiModelOptions = { ok: true; models: AiModelOption[] } | { ok: false; category: AiTestCategory };

const LONGER_THAN_SERVER_TEST_TIMEOUT_MS = 20_000;

export const testAiSettings = (draft: AiSettingsDraft): Promise<AiTestResult> =>
  post('/ai/settings/test', draft, { timeout: LONGER_THAN_SERVER_TEST_TIMEOUT_MS }).then(response =>
    unwrap<AiTestResult>(response),
  );

export const fetchAiModelOptions = (
  draft: Pick<AiSettingsDraft, 'provider' | 'baseUrl' | 'apiKey'>,
): Promise<AiModelOptions> =>
  post('/ai/settings/model-options', draft, { timeout: LONGER_THAN_SERVER_TEST_TIMEOUT_MS }).then(response =>
    unwrap<AiModelOptions>(response),
  );
