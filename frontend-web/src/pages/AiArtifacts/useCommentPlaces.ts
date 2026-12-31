import { useMemo, useRef } from 'react';
import type { TextAnchor } from '../Reports/reportAnchor';
import type { ArtifactCommentList } from './artifactCommentApi';
import { carryAnchors, placeAsWritten } from './carriedAnchors';

/** Where the comments on words of a document stand in a text of it, by thread. Null when the words are not there. */
export type CommentPlaces = Map<string, TextAnchor | null>;

/** An answer that was on its way during a save is still about the text from before it. */
const KEPT_TEXTS = 20;

type Place = TextAnchor | null;
function carryOver(places: Place[], oldText: string, nowText: string): Place[] {
  const there = places.filter((place): place is TextAnchor => !!place);
  const carried = carryAnchors(there, oldText, nowText);
  return places.map(place => place && carried[there.indexOf(place)]);
}

/**
 * The server says where the comments stand in the revision it answered about. The text on the page may be further:
 * saved since then, or not saved yet. The server takes the places along in the same way when it is saved.
 */
export function useCommentPlaces(
  list: ArtifactCommentList | undefined,
  saved: { revision: number; markdown: string } | null,
  markdown: string | null,
): CommentPlaces | null {
  const texts = useRef(new Map<number, string>()).current;
  if (saved && !texts.has(saved.revision)) {
    texts.set(saved.revision, saved.markdown);
    texts.forEach((_, revision) => {
      if (list && revision < Math.min(list.revision, saved.revision)) texts.delete(revision);
    });
  }
  // Reading on from here at the next save, not from the start: an open document is saved again and again.
  const known = useRef<{ list: ArtifactCommentList; revision: number; ids: string[]; places: Place[] } | null>(null);
  const lastSaved = saved?.revision;
  return useMemo(() => {
    if (!list || markdown === null) return null;
    const all: CommentPlaces = new Map();
    list.threads.forEach(({ id, anchor }) => anchor && all.set(id, null));
    if (known.current?.list !== list) {
      const there = list.threads.filter(({ anchor, location }) => anchor && location.status !== 'detached');
      const places = there.map(({ anchor }) => anchor as TextAnchor);
      known.current = { list, revision: list.revision, ids: there.map(({ id }) => id), places };
    }
    const now = known.current;
    // The server takes the places along at each save, and one step at a time tells more than all at once.
    Array.from(texts.keys())
      .filter(revision => revision > now.revision && texts.has(now.revision))
      .sort((one, other) => one - other)
      .forEach(revision => {
        now.places = carryOver(now.places, texts.get(now.revision) as string, texts.get(revision) as string);
        now.revision = revision;
      });
    texts.forEach((_, revision) => {
      if (revision < now.revision - KEPT_TEXTS) texts.delete(revision);
    });
    const text = texts.get(now.revision);
    // Without it, someone else saved a revision that this screen has not read.
    const places =
      text === undefined
        ? now.places.map(place => place && placeAsWritten(place, markdown))
        : carryOver(now.places, text, markdown);
    now.ids.forEach((id, index) => all.set(id, places[index]));
    return all;
  }, [list, lastSaved, markdown]);
}
