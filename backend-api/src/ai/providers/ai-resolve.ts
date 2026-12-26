import { createHash } from 'node:crypto';
import {
  AiProviderConfig,
  AiProviderName,
  AiStatus,
  aiProviderConfig,
  globalMonthlyTokens,
} from './ai-config';
import { SavedAiFields } from './ai-settings-config';

export const AI_SETTINGS_TTL_MS = 5_000;
export const AI_SETTINGS_RELOAD_TIMEOUT_MS = 10_000;
const MAX_OPEN_DB_READS = 2;

/** An AI people may pick besides the default. */
export interface OtherAi {
  id: string;
  name: string;
  config: AiProviderConfig;
}

export interface SavedAi {
  fields: SavedAiFields;
  config: AiProviderConfig;
  updatedAt: string;
  updatedBy: string;
  others?: OtherAi[];
}

export interface ResolvedAi {
  /** Changes whenever the default changes, so a screen that still names the earlier one is refused. */
  id: string;
  source: 'env' | 'settings';
  config: AiProviderConfig;
  monthlyTokenLimit: number | null;
  others: OtherAi[];
}

type SavedLoader = () => Promise<SavedAi | null>;

let loader: SavedLoader | undefined;
let cached: { value: SavedAi | null; at: number } | undefined;
let reloading: Promise<void> | undefined;
let openDbReads = 0;
let localWrites = 0;

export function setSavedAiLoader(load: SavedLoader | undefined): void {
  loader = load;
}

export function rememberSavedAi(value: SavedAi | null, now = Date.now()): void {
  localWrites += 1;
  cached = { value, at: now };
}

const isStale = (now: number) => !cached || now - cached.at > AI_SETTINGS_TTL_MS;

function boundedLoad(load: SavedLoader, timeoutMs: number): Promise<SavedAi | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('saved AI read timed out')), timeoutMs);
    timer.unref?.();
  });
  openDbReads += 1;
  const read = load().finally(() => {
    openDbReads -= 1;
  });
  return Promise.race([read, timeout]).finally(() => clearTimeout(timer));
}

export function reloadSavedAi(timeoutMs = AI_SETTINGS_RELOAD_TIMEOUT_MS): Promise<void> {
  if (!loader) return Promise.resolve();
  if (!reloading && openDbReads >= MAX_OPEN_DB_READS) return Promise.resolve();
  const writesAtStart = localWrites;
  reloading ??= boundedLoad(loader, timeoutMs)
    .then(value => {
      if (writesAtStart === localWrites) cached = { value, at: Date.now() };
    })
    .catch(() => {
      if (writesAtStart === localWrites) cached = { value: cached?.value ?? null, at: Date.now() };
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

export function environmentOwnsAi(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return aiProviderConfig(env) !== null;
  } catch {
    return true;
  }
}

/** A digest, because people receive the id and the address is not theirs to see. */
const environmentId = ({ provider, model, baseUrl }: AiProviderConfig): string =>
  `default-${createHash('sha256')
    .update(JSON.stringify([provider, model, baseUrl ?? null]))
    .digest('hex')
    .slice(0, 16)}`;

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
    return {
      id: environmentId(fromEnv),
      source: 'env',
      config: fromEnv,
      monthlyTokenLimit: limit,
      others: [],
    };
  }
  const value = saved();
  if (!value) return null;
  return {
    id: `default-${value.updatedAt}`,
    source: 'settings',
    config: value.config,
    monthlyTokenLimit: value.fields.monthlyTokenLimit,
    others: value.others ?? [],
  };
}

export const aiEnabled = (): boolean => resolveAi() !== null;

export function aiStatusNow(): AiStatus {
  const resolved = resolveAi();
  return resolved
    ? { configured: true, provider: resolved.config.provider, model: resolved.config.model }
    : { configured: false, provider: null, model: null };
}

export interface AiChoice {
  id: string;
  /** The name an administrator gave it; the default has none. */
  name: string | null;
  provider: AiProviderName;
  model: string;
}

/** The AIs a person may pick, the default first. Empty when AI is not configured. */
export function aiChoicesNow(): AiChoice[] {
  const resolved = resolveAi();
  if (!resolved) return [];
  const choice = (id: string, name: string | null, config: AiProviderConfig): AiChoice => ({
    id,
    name,
    provider: config.provider,
    model: config.model,
  });
  return [
    choice(resolved.id, null, resolved.config),
    ...resolved.others.map(other => choice(other.id, other.name, other.config)),
  ];
}

export function resetSavedAiForTests(): void {
  loader = undefined;
  cached = undefined;
  reloading = undefined;
  openDbReads = 0;
  localWrites = 0;
}
