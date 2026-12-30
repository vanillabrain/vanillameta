import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { aiArtifactService } from '@/api/aiArtifactService';
import { commentFailure } from '@/components/comments/commentModel';

const askSchema = z.object({
  ask: z.number(),
  act: z.enum(['read', 'save', 'remove']),
  list: z.unknown(),
  value: z.unknown(),
  key: z.unknown(),
});
type Answer = { ask?: number; data?: unknown; error?: string };
type Message = { entry?: unknown; pressed?: unknown; sealed?: unknown };

const REASONS: Record<number, string> = {
  400: 'invalid',
  401: 'denied',
  403: 'denied',
  404: 'denied',
  409: 'full',
  429: 'busy',
};
const USES_ENTRIES = /vanillameta\s*\.\s*(?:save|entries)\b/;

/**
 * Answers what an html artifact asks through vanillameta.entries, save and remove. In step with ENTRY_CALL in the
 * backend, which tells an AI how to ask. The page is not trusted:
 * - It reads what others entered only where the browser keeps it from sending that on (`sealed`, `allowlisted`).
 * - It saves only right after a press inside it (`pressed`), or opening a page would leave a trace of who looked.
 * - It saves only after the screen has said who will see it.
 * - It saves nothing once it asked for a metric, or a number could reach people without access to it.
 *
 * `id` is missing where nothing can be kept: behind a public link, in a preview and in an earlier version.
 */
export function useArtifactEntries({
  id,
  html,
  signedIn,
  allowlisted,
}: {
  id?: string;
  html: string;
  signedIn: boolean;
  allowlisted: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [used, setUsed] = useState(() => USES_ENTRIES.test(html));
  const told = useRef(false);
  useEffect(() => {
    told.current = used;
  }, [used]);
  const header = useRef<Promise<boolean>>();
  // One after the other, so a read after a save holds what was saved.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const run = (artifact: string, { act, list, value, key }: z.infer<typeof askSchema>) => {
    const scope = personalLibrarySessionScope();
    const done = last.current.then((): Promise<unknown> => {
      // Requests carry whichever account is signed in now; this one belongs to the account that pressed.
      if (scope !== personalLibrarySessionScope()) return Promise.reject(new Error('The session changed.'));
      // A save still goes out: the person may leave right after the press.
      if (act === 'read' && closed.current) return Promise.reject(new Error('The page was closed.'));
      if (act === 'read') return aiArtifactService.entries(artifact, list);
      if (act === 'save') return aiArtifactService.saveEntry(artifact, { list, key, value });
      return aiArtifactService.removeEntry(artifact, { list, key });
    });
    last.current = done.catch(() => undefined);
    return done;
  };

  const answer = async (message: Message, askedMetric: boolean): Promise<Answer> => {
    const asking = askSchema.safeParse(message.entry);
    if (!asking.success) return {};
    const { ask, act } = asking.data;
    const refuse = (reason: string): Answer => ({ ask, error: t(`aiArtifact.entries.${reason}`) });
    const wasTold = told.current;
    setUsed(true);
    if (!signedIn) return refuse('public');
    if (!id) return refuse('preview');
    header.current ??= allowlisted();
    if (message.sealed !== true || !(await header.current)) return refuse('browser');
    if (act !== 'read') {
      if (askedMetric) return refuse('metric');
      if (message.pressed !== true) return refuse('press');
      if (!wasTold) return refuse('again');
    }
    try {
      return { ask, data: await run(id, asking.data) };
    } catch (cause) {
      return refuse(REASONS[commentFailure(cause).status ?? 0] ?? 'failed');
    }
  };
  return { answer, used: used && !!id };
}
