import { commentFailure } from '@/components/comments/commentModel';
import { aiRefusalMessage } from '@/pages/Dashboard/Studio/studioAiMessages';

/**
 * What a failed AI request means for the artifact. `failed`: nothing was saved, so the text can be sent
 * again (`message` is the server's own sentence when it has one). `conflict`: the artifact moved on, so the
 * screen reads it again. `unknown`: the request may have been saved (no answer, a timeout, a server error,
 * or the person gave up), so the screen reads the artifact or the list and says so.
 */
export type AskFailure = { kind: 'failed' | 'conflict' | 'unknown'; message?: string };

/** The server's sentence for a failure whose code says nothing was saved. */
const NOTHING_SAVED = ['AI_ANSWER_INVALID'];

export function askFailure(error: unknown, cancelled: boolean): AskFailure {
  if (cancelled) return { kind: 'unknown' };
  const { status } = commentFailure(error);
  if (status === null) return { kind: 'unknown' };
  const refusal = aiRefusalMessage(error);
  if (refusal) return { kind: 'failed', message: refusal };
  const body = (error as { response?: { data?: { error?: unknown; message?: unknown } } })?.response?.data;
  if (typeof body?.error === 'string' && NOTHING_SAVED.includes(body.error) && typeof body.message === 'string')
    return { kind: 'failed', message: body.message };
  if (status === 409) return { kind: 'conflict' };
  if (status >= 500) return { kind: 'unknown' };
  return { kind: 'failed' };
}
