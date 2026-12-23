import { AiProviderConfig, AiStatus, aiProviderConfig, globalMonthlyTokens } from './ai-config';
import { SavedAiFields } from './ai-settings-config';

/**
 * The one place that decides which AI configuration is in effect, for every reader and every model
 * call. The environment comes first: when it configures AI, the saved row is not consulted at all and
 * the admin screen is read-only. A malformed environment configuration counts as not configured, so
 * it never falls back to the saved row.
 *
 * The saved row reaches the synchronous readers through a process-wide cache. A save in this process
 * updates it at once. Every other process reloads the row each `AI_SETTINGS_TTL_MS` in the background, so
 * no AI call ever waits for the database. A read that finds an older cache starts a reload too, for a
 * process whose timers were paused. While the database cannot be read, the last value stays in use.
 */

export const AI_SETTINGS_TTL_MS = 5_000;
/** A reload that has not answered by then is abandoned, so one hung read cannot stop every later reload. */
export const AI_SETTINGS_RELOAD_TIMEOUT_MS = 10_000;
/** An abandoned read keeps its database connection until it settles, so only this many may be open. */
const MAX_OPEN_READS = 2;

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
let openReads = 0;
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

function boundedLoad(load: SavedLoader, timeoutMs: number): Promise<SavedAi | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('saved AI read timed out')), timeoutMs);
    timer.unref?.();
  });
  openReads += 1;
  const read = load().finally(() => {
    openReads -= 1;
  });
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

/** Reloads the saved row. A failed or slow read keeps the last value and retries after the TTL. */
export function reloadSavedAi(timeoutMs = AI_SETTINGS_RELOAD_TIMEOUT_MS): Promise<void> {
  if (!loader) return Promise.resolve();
  if (!reloading && openReads >= MAX_OPEN_READS) return Promise.resolve();
  const started = generation;
  reloading ??= boundedLoad(loader, timeoutMs)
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

/** Test-only: forget the cached saved row and the loader. */
export function resetSavedAiForTests(): void {
  loader = undefined;
  cached = undefined;
  reloading = undefined;
  openReads = 0;
  generation = 0;
}
