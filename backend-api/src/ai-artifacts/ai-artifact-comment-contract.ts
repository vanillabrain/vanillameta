import { z } from 'zod';
import {
  AuthorView,
  CommentView,
  commentReplyRequest,
  ThreadStatus,
} from '../reports/report-comment-contract';
import { reportId } from '../reports/report-contract';

export const artifactThreadRequest = z
  .object({
    requestId: reportId,
    /** The revision the author read. */
    revision: z.number().int().positive().max(2_147_483_647),
    body: commentReplyRequest.shape.body,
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
  comments: CommentView[];
};
export type ArtifactCommentList = { revision: number; threads: ArtifactThreadView[] };
export type ArtifactCommentWrite = {
  replayed: boolean;
  operation: string;
  resultId: string;
  thread: ArtifactThreadView;
};
