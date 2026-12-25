import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export const documentActorSchema = z.object({
  id: z.number().int().positive(),
  authVersion: z.number().int().nonnegative().default(0),
});
export type DocumentActor = z.infer<typeof documentActorSchema>;

/** The signed-in account of a request that passed JwtAuthGuard. */
export function documentActor(request: unknown): DocumentActor {
  if (!request || typeof request !== 'object' || !('user' in request))
    throw new BadRequestException();
  const user = request.user;
  if (!user || typeof user !== 'object' || !('accessKeyData' in user))
    throw new BadRequestException();
  const parsed = documentActorSchema.safeParse(user.accessKeyData);
  if (!parsed.success) throw new BadRequestException();
  return parsed.data;
}
