import { z } from 'zod';
import { get, post } from '@/helpers/apiHelper';
import { authorSchema } from './commentModel';

const THREAD_EVENTS = [
  'thread.created',
  'thread.shared',
  'comment.replied',
  'suggestion.created',
  'suggestion.applied',
  'suggestion.dismissed',
  'thread.resolved',
  'thread.reopened',
] as const;
export const NOTIFICATION_EVENTS = [...THREAD_EVENTS, 'artifact.shared'] as const;

const notificationBase = z.object({
  id: z.string().uuid(),
  artifactId: z.string().uuid(),
  role: z.enum(['owner', 'recipient']),
  title: z.string(),
  actor: authorSchema,
  createdAt: z.string(),
  read: z.boolean(),
});
const threadNotificationSchema = notificationBase
  .extend({
    artifactKind: z.enum(['report', 'ai_artifact']),
    threadId: z.string().uuid(),
    event: z.enum(THREAD_EVENTS),
  })
  .strict();
/** An AI artifact was shared with the reader; it names no thread. */
const shareNotificationSchema = notificationBase
  .extend({
    artifactKind: z.literal('ai_artifact'),
    threadId: z.null(),
    event: z.literal('artifact.shared'),
  })
  .strict();
const notificationSchema = z.union([threadNotificationSchema, shareNotificationSchema]);
const pageSchema = z.object({ items: z.array(notificationSchema), nextCursor: z.string().uuid().nullable() }).strict();
const countSchema = z.object({ count: z.number().int().nonnegative() }).strict();
export type CommentNotification = z.infer<typeof notificationSchema>;
export type NotificationEvent = CommentNotification['event'];

const options = (signal?: AbortSignal) => ({ signal, headers: { 'Cache-Control': 'no-cache' } });
const base = '/comment-notifications';
export const commentNotificationApi = {
  async list(after?: string, signal?: AbortSignal) {
    return pageSchema.parse((await get(base, after ? { after } : undefined, options(signal))).data);
  },
  async unreadCount(signal?: AbortSignal) {
    return countSchema.parse((await get(`${base}/unread-count`, undefined, options(signal))).data).count;
  },
  async markRead(input: { ids: string[] } | { all: true }) {
    await post(`${base}/read`, input, options());
  },
};
