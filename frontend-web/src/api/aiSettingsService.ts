// The AI settings boundary. The server wraps every answer as { status, data }. Nothing here ever holds a
// key the server did not just take from the administrator: the server never returns one.
import { del, get, post, put } from '@/helpers/apiHelper';

export type AiSettingsProvider = 'anthropic' | 'openai' | 'openai-compatible';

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
  /** The environment configures AI wrongly, so AI is off and this screen cannot fix it. */
  environmentInvalid: boolean;
  configured: boolean;
  effective: {
    provider: string | null;
    model: string | null;
    baseUrl: string | null;
    monthlyTokenLimit: number | null;
  };
  saved: AiSettingsSaved;
};

/** What the screen sends. `apiKey` is left out to keep the saved key. */
export type AiSettingsDraft = {
  provider: AiSettingsProvider;
  model: string;
  baseUrl: string | null;
  monthlyTokenLimit: number;
  apiKey?: string;
};

export type AiTestResult = { ok: true } | { ok: false; category: AiTestCategory };

/** A refusal from the server: its fixed code and reason, and the HTTP status. Never the typed value. */
export type AiSettingsRefusal = { status: number | null; code: string | null; reason: string | null };

export function aiSettingsRefusal(error: unknown): AiSettingsRefusal {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  // The server wraps a refusal as { success, code: <status>, data: { error | code, reason } }.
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

/** Longer than the server's own 10 s limit, so its answer arrives instead of a client timeout. */
const TEST_TIMEOUT_MS = 20_000;

export const testAiSettings = (draft: AiSettingsDraft): Promise<AiTestResult> =>
  post('/ai/settings/test', draft, { timeout: TEST_TIMEOUT_MS }).then(response => unwrap<AiTestResult>(response));
