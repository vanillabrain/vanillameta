import { ANTHROPIC_BASE_URL, AiProviderConfig, OPENAI_BASE_URL } from './ai-config';

export interface ModelOption {
  id: string;
  name: string;
}

const MAX_MODELS = 500;
const MAX_LIST_BYTES = 2_000_000;
const MAX_ID_LENGTH = 200;
/** OpenAI lists every kind of model together; these do not answer a chat request. */
const NOT_CHAT =
  /embedding|tts|whisper|dall-e|image|audio|realtime|transcribe|moderation|sora|babbage|davinci|instruct/i;

export class ModelListError extends Error {
  constructor(readonly status: number | undefined) {
    super('MODEL_LIST_FAILED');
    this.name = 'ModelListError';
  }
}

async function readCapped(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_LIST_BYTES) {
      await reader.cancel();
      throw new ModelListError(response.status);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The models this key may call, newest first where the provider says when each was made. */
export async function listModels(
  { provider, apiKey = '', baseUrl }: Omit<AiProviderConfig, 'model'>,
  signal: AbortSignal,
): Promise<ModelOption[]> {
  const claude = provider === 'anthropic';
  const base = baseUrl ?? (claude ? ANTHROPIC_BASE_URL : OPENAI_BASE_URL);
  const response = await fetch(`${base}/models${claude ? '?limit=1000' : ''}`, {
    headers: claude
      ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
      : { authorization: `Bearer ${apiKey}` },
    // The key is for this address only.
    redirect: 'manual',
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ModelListError(response.status);
  }
  let rows: unknown;
  try {
    rows = JSON.parse(await readCapped(response))?.data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new ModelListError(response.status);
    throw error;
  }
  if (!Array.isArray(rows)) throw new ModelListError(response.status);
  const seen = new Set<string>();
  return rows
    .flatMap(row => {
      const id = row?.id;
      if (typeof id !== 'string' || !id.trim() || id.length > MAX_ID_LENGTH || seen.has(id))
        return [];
      if (provider === 'openai' && NOT_CHAT.test(id)) return [];
      seen.add(id);
      const name = typeof row.display_name === 'string' ? row.display_name.trim() : '';
      const made =
        typeof row.created === 'number' ? row.created : Date.parse(row.created_at) / 1000;
      return [{ id, name: name.slice(0, MAX_ID_LENGTH) || id, made: made || 0 }];
    })
    .sort((a, b) => b.made - a.made)
    .slice(0, MAX_MODELS)
    .map(({ id, name }) => ({ id, name }));
}
