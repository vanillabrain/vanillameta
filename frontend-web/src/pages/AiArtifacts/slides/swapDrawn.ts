import { flushSync } from 'react-dom';

/** Longer than this nobody waits for a font: the words then come when they come. */
export const LONGEST_WAIT_MS = 600;

const undrawn = new Set<Promise<unknown>>();

/** Counts a frame as undrawn until `drawn` settles. */
export function countUndrawn(drawn: Promise<unknown>) {
  undrawn.add(drawn);
  const forget = () => void undrawn.delete(drawn);
  drawn.then(forget, forget);
}

export const waitAtMost = (work: Promise<unknown>) =>
  Promise.race([work.catch(() => undefined), new Promise(resolve => setTimeout(resolve, LONGEST_WAIT_MS))]);

type Transitions = Document & { startViewTransition?: (update: () => Promise<unknown>) => { ready: Promise<void> } };

/**
 * Puts one view in the place of another. What was there stays in sight until every frame of the new one is drawn, so
 * that no white frames flash in between. A browser that cannot hold the old view changes at once.
 */
export function swapDrawn(update: () => void) {
  const page = document as Transitions;
  if (!page.startViewTransition) {
    update();
    return;
  }
  page
    .startViewTransition(() => {
      flushSync(update);
      return waitAtMost(Promise.all(Array.from(undrawn)));
    })
    // The browser skips the hold for a hidden or resized window, and has changed the view all the same.
    .ready.catch(() => undefined);
}
