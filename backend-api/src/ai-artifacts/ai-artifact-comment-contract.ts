import { z } from 'zod';
import {
  AnchorLocation,
  AuthorView,
  CommentView,
  commentReplyRequest,
  ReportTextAnchor,
  textAnchor,
  ThreadStatus,
} from '../reports/report-comment-contract';
import { reportId } from '../reports/report-contract';

/**
 * For an AI that cannot count UTF-16 units: the server finds the one place the quote is in, with its
 * context when the quote repeats, and stores that place as a text anchor.
 */
export const quoteAnchor = z
  .object({
    kind: z.literal('quote'),
    quote: textAnchor.shape.quote,
    prefix: textAnchor.shape.prefix.optional(),
    suffix: textAnchor.shape.suffix.optional(),
  })
  .strict();

export const artifactThreadRequest = z
  .object({
    requestId: reportId,
    /** The revision the author read. */
    revision: z.number().int().positive().max(2_147_483_647),
    body: commentReplyRequest.shape.body,
    /** Omitted: a comment on the whole artifact. A text anchor is for documents only. */
    anchor: z.discriminatedUnion('kind', [textAnchor, quoteAnchor]).optional(),
  })
  .strict();

export type ArtifactThreadView = {
  id: string;
  /** The artifact revision the thread was started on. */
  artifactRevision: number;
  status: ThreadStatus;
  statusVersion: number;
  createdAt: string;
  author: AuthorView;
  mine: boolean;
  /** The viewer is the owner or the author: may resolve and reopen. */
  canManage: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
  /** 'whole', or the anchor as stored: offsets into the Markdown source at the time it was placed. */
  anchor: 'whole' | ReportTextAnchor;
  /** Where the anchor is in the current text, computed on read and never stored. */
  location: AnchorLocation;
  comments: CommentView[];
};
export type ArtifactCommentList = { revision: number; threads: ArtifactThreadView[] };
export type ArtifactCommentWrite = {
  /** The revision that the place of the thread is about. */
  revision: number;
  replayed: boolean;
  operation: string;
  resultId: string;
  thread: ArtifactThreadView;
};

export type ArtifactAnchorRequest = z.infer<typeof quoteAnchor> | ReportTextAnchor;
