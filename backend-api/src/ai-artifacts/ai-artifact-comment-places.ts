import { EntityManager } from 'typeorm';
import { AI_ARTIFACT_COMMENT_KIND } from '../reports/artifact-comment-cleanup';
import type { ReportTextAnchor } from '../reports/report-comment-contract';
import { ArtifactCommentThread } from '../reports/report-comment.entity';
import { carryAnchors, placeAsWritten } from './carried-anchors';

/** PostgreSQL refuses this character in a text, and with it the save of the document. */
const withoutNul = (text: string) => text.split('\0').join('');

/** The columns of a thread on words of a document. */
export const storedPlace = (anchor: ReportTextAnchor) => ({
  anchorStart: anchor.start,
  anchorEnd: anchor.end,
  anchorQuote: anchor.quote,
  anchorPrefix: withoutNul(anchor.prefix),
  anchorSuffix: withoutNul(anchor.suffix),
});

/** What a thread is about: its place in the head, or its last words when they are no longer there. */
export const threadAnchor = (thread: ArtifactCommentThread): ReportTextAnchor => ({
  kind: 'text',
  start: thread.anchorStart ?? 0,
  end: thread.anchorEnd ?? 0,
  quote: thread.anchorQuote ?? '',
  prefix: thread.anchorPrefix ?? '',
  suffix: thread.anchorSuffix ?? '',
});

/**
 * Takes the comments of a document along when it is saved. The caller holds the artifact lock. A comment whose words
 * are gone keeps them without a place, and gets its place back when they return with all that was around them.
 */
export async function carryComments(
  manager: EntityManager,
  artifactId: string,
  oldText: string,
  nowText: string,
) {
  if (oldText === nowText) return;
  const threads = await manager.findBy(ArtifactCommentThread, {
    artifactKind: AI_ARTIFACT_COMMENT_KIND,
    artifactId,
    anchorKind: 'text',
  });
  const placed = threads.filter(({ anchorStart }) => anchorStart !== null);
  const carried = carryAnchors(placed.map(threadAnchor), oldText, nowText);
  for (const [index, { id }] of placed.entries())
    await manager.update(
      ArtifactCommentThread,
      { id },
      carried[index] ? storedPlace(carried[index]) : { anchorStart: null, anchorEnd: null },
    );
  for (const thread of threads.filter(({ anchorStart }) => anchorStart === null)) {
    const anchor = threadAnchor(thread);
    const isBack = !oldText.includes(anchor.prefix + anchor.quote + anchor.suffix);
    const place = isBack && placeAsWritten(anchor, nowText);
    if (place) await manager.update(ArtifactCommentThread, { id: thread.id }, storedPlace(place));
  }
}
