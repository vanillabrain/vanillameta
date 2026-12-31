import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiArtifactDetail } from '@/api/aiArtifactService';
import { aiArtifactService } from '@/api/aiArtifactService';
import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { commentFailure } from '@/components/comments/commentModel';
import { AttachedImage, imageBytes, MAX_SENT_BYTES } from './files/attachedImage';
import type { Draft } from './artifactDraft';
import { dropDraft, keepDraft } from './keptDrafts';

/** `text`: the content as one text, so that two of them can be told apart. */
export type Written = { title: string; text: string };
/** How a kind of artifact is written as one text, and read from it. */
export type Form = {
  textOf: (content: Record<string, unknown>) => string;
  contentOf: (text: string) => Record<string, unknown>;
  draftOf: (text: string) => Draft;
  limit: number;
};
export const SLIDES: Form = {
  textOf: content => String(content.html),
  contentOf: html => ({ html }),
  draftOf: text => ({ kind: 'slides', text }),
  limit: 200_000,
};
export const DESIGN: Form = { ...SLIDES, draftOf: text => ({ kind: 'design', text }) };
/** `images`: those that the server did not have before. */
export type Saved = { title: string; content: Record<string, unknown>; revision: number; images: AttachedImage[] };
export type SaveState =
  | 'saved'
  | 'waiting'
  | 'saving'
  /** Tried again on its own. */
  | 'offline'
  /** Someone else saved meanwhile: the person decides which one stays. */
  | 'conflict'
  | 'refused'
  | 'noTitle'
  | 'tooLong'
  | 'imagesTooLarge'
  | 'rejected';

/** What the person has to do something about. The other states pass on their own. */
export const STUCK: SaveState[] = ['conflict', 'refused', 'noTitle', 'tooLong', 'imagesTooLarge', 'rejected'];

/** Long enough for a word, short enough to lose nothing. */
const PAUSE_MS = 1500;
const RETRY_MS = 10_000;
/** The versions keep a step of a long piece of work this often; saves in between go on with the last one. */
const VERSION_MS = 10 * 60_000;
/** The first is the likely one to have arrived, just before the connection was lost: it is never dropped. */
const MAX_UNANSWERED = 20;

type Options = {
  form: Form;
  artifact: Pick<AiArtifactDetail, 'id' | 'title' | 'content' | 'revision'>;
  keepAs: string;
  /** Unsaved text from an earlier visit, and the revision it was written over. */
  kept?: { written: Written; base: number; images: AttachedImage[] };
  /** Also called after the editor closed. */
  onSaved?: (saved: Saved) => void;
};

/** What an editor that opens over the same text has to know of the one before it. */
type Saver = {
  saved: Written;
  base: number;
  /** Sent without an answer, or none yet: the server may have any of these. */
  unanswered: Written[];
  running: Promise<void> | null;
};
/** The one editor that saves each text: the last that opened. An earlier one only ends the save it is in. */
const savers = new Map<string, Saver>();

/**
 * Saves what is written a moment after the last change, one save at a time. Until the server has it, it is also kept
 * in the page, so that leaving the editor loses nothing and leaving the page asks first.
 */
export function useAutosave({ form, artifact, keepAs, kept, onSaved }: Options) {
  const { id } = artifact;
  const [state, setState] = useState<SaveState>(kept ? 'waiting' : 'saved');
  const { current: me } = useRef<Saver>({
    saved: { title: artifact.title, text: form.textOf(artifact.content) },
    base: kept?.base ?? artifact.revision,
    unanswered: [],
    running: null,
  });
  const before = useRef<Saver>();
  /** Someone else may sign in from another tab, and must not send this text as their own. */
  const [scope] = useState(personalLibrarySessionScope);
  const latest = useRef<Written>(kept?.written ?? me.saved);
  const images = useRef<AttachedImage[]>(kept?.images ?? []);
  /** When the version of this piece of work was made; null until its first save. */
  const since = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const stopped = useRef<SaveState | null>(null);
  /** Not while an answer is missing: the server may then have something else than the last save it confirmed. */
  const isSaved = () =>
    !me.unanswered.length && latest.current.title === me.saved.title && latest.current.text === me.saved.text;
  const isMine = () => savers.get(keepAs) === me;

  const start = useRef<{ of: Written; draft: { title: string; draft: Draft } }>();
  const keep = () => {
    if (!isMine()) return;
    if (isSaved()) {
      dropDraft(keepAs);
      return;
    }
    const draft = ({ title, text }: Written) => ({ title, draft: form.draftOf(text) });
    // Reading a full sheet takes a quarter of a second, and this one stays the same until the next save.
    if (start.current?.of !== me.saved) start.current = { of: me.saved, draft: draft(me.saved) };
    keepDraft(keepAs, {
      ...draft(latest.current),
      start: start.current.draft,
      base: me.base,
      images: images.current,
    });
  };

  const send = async (written: Written): Promise<SaveState> => {
    if (personalLibrarySessionScope() !== scope) return 'refused';
    if (!written.title.trim()) return 'noTitle';
    if (written.text.length > form.limit) return 'tooLong';
    const added = images.current.filter(image => written.text.includes(`vm-image:${image.id}`));
    if (added.reduce((total, image) => total + imageBytes(image), 0) > MAX_SENT_BYTES) return 'imagesTooLarge';
    const continues = since.current !== null && Date.now() - since.current < VERSION_MS;
    const earlier = me.unanswered;
    if (!earlier.includes(written)) me.unanswered = [...earlier.slice(0, MAX_UNANSWERED - 1), written];
    try {
      me.base = await aiArtifactService.update(
        id,
        me.base,
        written.title.trim(),
        form.contentOf(written.text),
        added,
        continues,
      );
    } catch (error) {
      const { status } = commentFailure(error);
      if (status === null || status >= 500) return 'offline';
      if (status !== 409) {
        // Refused this time, but an earlier try of the same text may have arrived.
        me.unanswered = earlier;
        return [401, 403, 404].includes(status) ? 'refused' : 'rejected';
      }
      const there = await aiArtifactService.detail(id).catch(() => null);
      if (!there) return 'offline';
      const isThere = ({ title, text }: Written) => form.textOf(there.content) === text && there.title === title.trim();
      if (!isThere(written)) {
        // The answer to an earlier save may have been lost on the way: then this goes on from it.
        const arrived = me.unanswered.find(isThere);
        me.unanswered = [];
        if (!arrived) return 'conflict';
        me.base = there.revision;
        me.saved = arrived;
        return send(written);
      }
      me.base = there.revision;
    }
    if (!continues) since.current = Date.now();
    images.current = images.current.filter(image => !added.includes(image));
    me.saved = written;
    me.unanswered = [];
    onSaved?.({ title: written.title.trim(), content: form.contentOf(written.text), revision: me.base, images: added });
    return 'saved';
  };

  const run = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    if (me.running) {
      await me.running;
      return run();
    }
    if (!isMine() || stopped.current || isSaved()) return undefined;
    me.running = (async () => {
      setState('saving');
      if (before.current) {
        await before.current.running;
        me.unanswered = before.current.unanswered;
        if (before.current.base > me.base) {
          // What the editor before this one still got through is no change by someone else.
          me.base = before.current.base;
          me.saved = before.current.saved;
        }
        before.current = undefined;
        if (isSaved()) {
          keep();
          setState('saved');
          return;
        }
      }
      const outcome = await send(latest.current);
      if (outcome === 'offline') timer.current = setTimeout(() => void run(), RETRY_MS);
      // Trying again changes nothing here: the person has to do something first.
      else if (outcome === 'conflict' || outcome === 'refused') stopped.current = outcome;
      keep();
      const more = outcome === 'saved' && !isSaved();
      if (more) timer.current = setTimeout(() => void run(), PAUSE_MS);
      setState(more ? 'waiting' : outcome);
    })();
    await me.running;
    me.running = null;
    return undefined;
  }, []);

  const write = useCallback((written: Written, added: AttachedImage[] = []) => {
    latest.current = written;
    images.current = [...images.current.filter(({ id: known }) => !added.some(image => image.id === known)), ...added];
    keep();
    if (stopped.current) return;
    setState(isSaved() ? 'saved' : 'waiting');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void run(), PAUSE_MS);
  }, []);

  useEffect(() => {
    before.current = savers.get(keepAs);
    if (before.current === me) before.current = undefined;
    savers.set(keepAs, me);
    // Known from the start: a text undone to what is on screen is then not taken for saved.
    if (before.current) me.unanswered = before.current.unanswered;
    if (kept) void run();
    return () => {
      // Leaving the editor saves at once. What does not get through is still kept in the page.
      clearTimeout(timer.current);
      void run().then(() => isMine() && isSaved() && savers.delete(keepAs));
    };
  }, []);

  return {
    state,
    write,
    /** Saves now, and says whether everything is saved. */
    flush: async () => {
      await run();
      return isSaved();
    },
    /** After a conflict: this text goes over the newer one, which stays in the versions. */
    overwrite: async () => {
      const there = await aiArtifactService.detail(id).catch(() => null);
      if (!there) return;
      me.base = there.revision;
      since.current = null;
      stopped.current = null;
      await run();
    },
    /** Lets go of what is not saved. */
    discard: () => {
      latest.current = me.saved;
      me.unanswered = [];
      clearTimeout(timer.current);
      dropDraft(keepAs);
    },
  };
}
