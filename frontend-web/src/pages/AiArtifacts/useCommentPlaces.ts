import { useMemo, useRef } from 'react';
import type { TextAnchor } from '../Reports/reportAnchor';
import type { ArtifactCommentList } from './artifactCommentApi';
import { carryAnchors, placeAsWritten } from './carriedAnchors';

/** Where the comments on words of a document stand in a text of it, by thread. Null when the words are not there. */
export type CommentPlaces = Map<string, TextAnchor | null>;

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
      if (revision < Math.min(list?.revision ?? saved.revision, saved.revision)) texts.delete(revision);
    });
  }
  const of = list && texts.get(list.revision);
  return useMemo(() => {
    if (!list || markdown === null) return null;
    const places: CommentPlaces = new Map();
    const there: { id: string; anchor: TextAnchor }[] = [];
    list.threads.forEach(({ id, anchor, location }) => {
      if (!anchor) return;
      places.set(id, null);
      if (location.status !== 'detached') there.push({ id, anchor: anchor as TextAnchor });
    });
    const anchors = there.map(({ anchor }) => anchor);
    // Someone else saved a revision that this screen has not read.
    const now =
      of === undefined ? anchors.map(anchor => placeAsWritten(anchor, markdown)) : carryAnchors(anchors, of, markdown);
    there.forEach(({ id }, index) => places.set(id, now[index]));
    return places;
  }, [list, of, markdown]);
}
