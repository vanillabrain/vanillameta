import { commentFailure } from '@/components/comments/commentModel';
import { aiRefusalMessage } from '@/pages/Dashboard/Studio/studioAiMessages';

/**
 * What a failed AI request means for the artifact. `failed`: nothing was saved, so the text can be sent
 * again (`message` is the server's own sentence when it has one). `conflict`: the artifact moved on, so the
 * screen reads it again. `stopped` (the person gave up) and `unknown` (no answer, a timeout, a server error):
 * the request may have been saved, so the screen reads the artifact or the list and says so.
 */
export type AskFailure = { kind: 'failed' | 'conflict' | 'stopped' | 'unknown'; message?: string };

/** The server's sentence for a failure whose code says nothing was saved. */
const NOTHING_SAVED = [
  'AI_ANSWER_INVALID',
  'AI_MODEL_UNAVAILABLE',
  'AI_IMAGES_REFUSED',
  'AI_ARTIFACT_IMAGE_INVALID',
  'AI_ARTIFACT_IMAGES_FULL',
];

export function askFailure(error: unknown, cancelled: boolean): AskFailure {
  if (cancelled) return { kind: 'stopped' };
  const { status } = commentFailure(error);
  // Below 400 the server did it, and only the answer could not be read.
  if (status === null || status < 400) return { kind: 'unknown' };
  const refusal = aiRefusalMessage(error);
  if (refusal) return { kind: 'failed', message: refusal };
  const detail = (error as { response?: { data?: { data?: { error?: unknown; message?: unknown } } } })?.response?.data
    ?.data;
  if (typeof detail?.error === 'string' && NOTHING_SAVED.includes(detail.error) && typeof detail.message === 'string')
    return { kind: 'failed', message: detail.message };
  if (status === 409) return { kind: 'conflict' };
  if (status >= 500) return { kind: 'unknown' };
  return { kind: 'failed' };
}
