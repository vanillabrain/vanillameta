import { z } from 'zod';
import { get, post } from '@/helpers/apiHelper';
import type { TextAnchor } from '../Reports/reportAnchor';
import { authorSchema, commentSchema } from '@/components/comments/commentModel';

const uuid = z.string().uuid();
const revision = z.number().int().positive();
const offset = z.number().int().nonnegative();
const anchorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('whole') }),
  z.object({
    kind: z.literal('text'),
    start: offset,
    end: offset,
    quote: z.string(),
    prefix: z.string(),
    suffix: z.string(),
  }),
]);
const locationSchema = z.object({
  status: z.enum(['exact', 'moved', 'ambiguous', 'detached']),
  start: offset.optional(),
  end: offset.optional(),
});
const threadSchema = z
  .object({
    id: uuid,
    artifactRevision: revision,
    anchor: anchorSchema,
    location: locationSchema,
    status: z.enum(['open', 'resolved']),
    statusVersion: z.number().int().nonnegative().safe(),
    createdAt: z.string(),
    author: authorSchema,
    mine: z.boolean(),
    canManage: z.boolean(),
    resolvedAt: z.string().nullable(),
    resolvedBy: z.string().nullable(),
    comments: z.array(commentSchema),
  })
  .strict();
const listSchema = z.object({ revision, threads: z.array(threadSchema) }).strict();
const writeSchema = z
  .object({
    replayed: z.boolean(),
    operation: z.enum(['artifact.thread.create', 'artifact.comment.reply', 'artifact.thread.status']),
    resultId: uuid,
    thread: threadSchema,
  })
  .strict();
export type ArtifactThread = z.infer<typeof threadSchema>;
export type ArtifactCommentList = z.infer<typeof listSchema>;
export type ArtifactCommentWrite = z.infer<typeof writeSchema>;

const options = (signal?: AbortSignal) => ({ signal, headers: { 'Cache-Control': 'no-cache' } });
const write = async (url: string, body: Record<string, unknown>) =>
  writeSchema.parse((await post(url, body, options())).data);
const base = (id: string) => `/ai-artifacts/${uuid.parse(id)}/comments`;
export const artifactCommentApi = {
  async list(id: string, signal?: AbortSignal) {
    return listSchema.parse((await get(base(id), undefined, options(signal))).data);
  },
  createThread(id: string, input: { requestId: string; revision: number; body: string; anchor?: TextAnchor }) {
    return write(base(id), input);
  },
  reply(id: string, threadId: string, input: { requestId: string; body: string }) {
    return write(`${base(id)}/${threadId}/replies`, input);
  },
  setStatus(
    id: string,
    threadId: string,
    input: { requestId: string; status: 'open' | 'resolved'; expectedStatusVersion: number },
  ) {
    return write(`${base(id)}/${threadId}/status`, input);
  },
};
