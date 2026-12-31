import { z } from 'zod';
import { del, get, post } from '@/helpers/apiHelper';

const readersSchema = z.object({
  people: z.array(
    z.object({
      recipientId: z.number().int().positive(),
      /** null for someone who is no longer in the organization. */
      userId: z.string().nullable(),
      active: z.boolean(),
      version: z.number().int().positive(),
      /** They may also edit or export, which an administrator gave them. */
      more: z.boolean(),
    }),
  ),
  groups: z.array(
    z.object({ groupId: z.number().int().positive(), name: z.string(), active: z.boolean(), members: z.array(z.string()) }),
  ),
});
export type SourceReaders = z.infer<typeof readersSchema>;

const path = (sourceId: number) => `/enterprise/resources/source/${sourceId}/readers`;
const once = { _retry: true };

/** Who may read a data source. Only its owner may ask or change it here. */
export const sourceReadersService = {
  async list(sourceId: number, signal?: AbortSignal): Promise<SourceReaders> {
    return readersSchema.parse((await get(path(sourceId), undefined, { signal })).data);
  },
  /** Refused with 409 when the right changed after `expectedVersion` was read. */
  async give(sourceId: number, recipientId: number, expectedVersion: number): Promise<void> {
    await post(path(sourceId), { recipientId, expectedVersion }, once);
  },
  async take(sourceId: number, recipientId: number, expectedVersion: number): Promise<void> {
    await del(path(sourceId), { ...once, data: { recipientId, expectedVersion } });
  },
};
