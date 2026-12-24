import { EntityManager } from 'typeorm';
import { User } from '../user/entities/user.entity';
import { RefreshToken } from './entities/refresh_token.entity';

/**
 * Removes the stored sign-in token of an account whose sessions end. Call it before `jwtId` is cleared:
 * the token row does not name the person, so nothing finds it afterwards.
 */
export async function removeSignInToken(manager: EntityManager, userId: number) {
  const user = await manager.findOne(User, {
    select: { id: true, jwtId: true },
    where: { id: userId },
    ...(manager.connection.options.type !== 'sqlite'
      ? { lock: { mode: 'pessimistic_write' as const } }
      : {}),
  });
  if (user?.jwtId) await manager.delete(RefreshToken, { id: user.jwtId });
}
