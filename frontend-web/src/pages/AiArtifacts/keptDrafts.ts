import { personalLibrarySessionScope } from '@/api/personalLibraryService';
import { Draft } from './artifactDraft';
import { AttachedImage } from './files/attachedImage';

/** `images`: pictures put into the text and not saved yet. */
export type KeptDraft = {
  title: string;
  draft: Draft;
  images?: AttachedImage[];
  start: { title: string; draft: Draft };
  base?: number;
};

/**
 * Unsaved text by session and artifact. It outlives the editor, so a menu, the back button or a look at the list
 * loses nothing. Unloading the page loses it and asks first. Signing in again starts a new session, which does not
 * see it, whoever signs in.
 */
const kept = new Map<string, KeptDraft>();

export const draftKey = (scope: string | null, what: string) => `${scope}|${what}`;
export const keptDraft = (key: string) => kept.get(key);

const warn = (event: BeforeUnloadEvent) => {
  const scope = personalLibrarySessionScope();
  const mine = draftKey(scope, '');
  // An expired session has no scope while it is sent to the login page.
  if (scope === null || Array.from(kept.keys()).some(key => key.startsWith(mine))) event.preventDefault();
};

export function keepDraft(key: string, draft: KeptDraft) {
  kept.set(key, draft);
  window.addEventListener('beforeunload', warn);
}

/**
 * The last save of each kept text, running or failed. An editor opened later follows it: a second save would make a
 * second artifact, and a failure that nobody was there to see still has to be told.
 */
const saves = new Map<string, Promise<string>>();

export const lastSave = (key: string) => saves.get(key);

export function startSave(key: string, save: Promise<string>) {
  const run = save.then(id => {
    dropDraft(key);
    return id;
  });
  saves.set(key, run);
  return run;
}

export function dropDraft(key: string) {
  kept.delete(key);
  saves.delete(key);
  if (!kept.size) window.removeEventListener('beforeunload', warn);
}
