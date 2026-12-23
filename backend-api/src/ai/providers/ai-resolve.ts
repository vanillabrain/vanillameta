import { AiProviderConfig, AiStatus, aiProviderConfig, globalMonthlyTokens } from './ai-config';
import { SavedAiFields } from './ai-settings-config';

/**
 * The one place that decides which AI configuration is in effect, for every reader and every model
 * call. The environment comes first: when it configures AI, the saved row is not consulted at all and
 * the admin screen is read-only. A malformed environment configuration counts as not configured, so
 * it never falls back to the saved row.
 *
 * The saved row reaches the synchronous readers through a process-wide cache. A save in this process
 * updates it at once. Another process picks a save up when its cache is older than
 * `AI_SETTINGS_TTL_MS`: the first read after that starts a reload, and an AI call awaits one first.
 */

export const AI_SETTINGS_TTL_MS = 5_000;

/** A saved configuration that passed every check, with its key decrypted. */
export interface SavedAi {
  fields: SavedAiFields;
  config: AiProviderConfig;
  updatedAt: string;
  updatedBy: string;
}

export interface ResolvedAi {
  source: 'env' | 'settings';
  config: AiProviderConfig;
  /** The server-wide monthly ceiling, or null when none applies. */
  monthlyTokenLimit: number | null;
}

type SavedLoader = () => Promise<SavedAi | null>;

let loader: SavedLoader | undefined;
let cached: { value: SavedAi | null; at: number } | undefined;
let reloading: Promise<void> | undefined;
/** Bumped by every write from this process, so a reload that began before it cannot overwrite it. */
let generation = 0;

/** Registered once by the settings service at boot. */
export function setSavedAiLoader(load: SavedLoader | undefined): void {
  loader = load;
}

/** Records a value this process just wrote, so its own next read sees it without waiting. */
export function rememberSavedAi(value: SavedAi | null, now = Date.now()): void {
  generation += 1;
  cached = { value, at: now };
}

const isStale = (now: number) => !cached || now - cached.at > AI_SETTINGS_TTL_MS;

/** Reloads the saved row. A failed read keeps the last value and retries after the TTL. */
export function reloadSavedAi(): Promise<void> {
  if (!loader) return Promise.resolve();
  const started = generation;
  reloading ??= loader()
    .then(value => {
      if (started === generation) cached = { value, at: Date.now() };
    })
    .catch(() => {
      // The error may carry database text; only the fact is kept, and the last value stays in use.
      if (started === generation) cached = { value: cached?.value ?? null, at: Date.now() };
    })
    .finally(() => {
      reloading = undefined;
    });
  return reloading;
}

/** For a caller that is about to spend money on a model call: the saved row must not be stale. */
export async function ensureSavedAiFresh(now = Date.now()): Promise<void> {
  if (isStale(now)) await reloadSavedAi();
}

function currentSaved(now = Date.now()): SavedAi | null {
  if (isStale(now) && loader) void reloadSavedAi();
  return cached?.value ?? null;
}

/**
 * True when the environment has an AI setting of its own, well formed or not. Such a server takes its
 * AI from the environment and the admin screen is read-only.
 */
export function environmentOwnsAi(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return aiProviderConfig(env) !== null;
  } catch {
    return true;
  }
}

/** The configuration in effect now, or null when AI is not configured. */
export function resolveAi(
  env: NodeJS.ProcessEnv = process.env,
  saved: () => SavedAi | null = currentSaved,
): ResolvedAi | null {
  let fromEnv: AiProviderConfig | null;
  try {
    fromEnv = aiProviderConfig(env);
  } catch {
    return null;
  }
  if (fromEnv) {
    let limit: number | null;
    try {
      limit = globalMonthlyTokens(env);
    } catch {
      return null;
    }
    return { source: 'env', config: fromEnv, monthlyTokenLimit: limit };
  }
  const value = saved();
  if (!value) return null;
  return {
    source: 'settings',
    config: value.config,
    monthlyTokenLimit: value.fields.monthlyTokenLimit,
  };
}

/** Whether a model call can be made now. */
export const aiEnabled = (): boolean => resolveAi() !== null;

/** What a screen may be told: whether AI works and which model it asks. Never a secret. */
export function aiStatusNow(): AiStatus {
  const resolved = resolveAi();
  return resolved
    ? { configured: true, provider: resolved.config.provider, model: resolved.config.model }
    : { configured: false, provider: null, model: null };
}

/** The monthly ceiling in effect now, or null when none applies. */
export const aiMonthlyLimitNow = (): number | null => resolveAi()?.monthlyTokenLimit ?? null;

/** Test-only: forget the cached saved row and the loader. */
export function resetSavedAiForTests(): void {
  loader = undefined;
  cached = undefined;
  reloading = undefined;
  generation = 0;
}
