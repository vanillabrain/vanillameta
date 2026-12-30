import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { z } from 'zod';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { ReportActor, reportId } from '../reports/report-contract';
import { User } from '../user/entities/user.entity';
import { ArtifactParticipant, artifactParticipations } from './ai-artifact-access';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifact } from './ai-artifact.entity';

export const ENTRY_LIMITS = { value: 4_000, perPerson: 200, perArtifact: 2_000, text: 1_000_000 };

const name = z.string().regex(/^[\p{L}\p{M}\p{N} _.-]{1,60}$/u);
const listRequest = z.object({ list: name }).strict();
const placeRequest = z.object({ list: name, key: name.or(z.literal('')).default('') }).strict();
const saveRequest = placeRequest.extend({
  value: z.unknown().transform((value, context) => {
    const text = JSON.stringify(value);
    if (text !== undefined && text.length <= ENTRY_LIMITS.value) return text;
    context.addIssue({ code: 'custom', message: 'value' });
    return z.NEVER;
  }),
});

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('저장할 내용의 이름과 크기를 확인해 주세요.');
  return parsed.data;
}

/**
 * What people save through an html artifact. Whoever can open the artifact reads everything in it and writes
 * their own entries; the owner can clear it.
 */
@Injectable()
export class AiArtifactEntryService {
  constructor(private readonly db: DataSource) {}

  async list(rawId: string, input: unknown, actor: ReportActor) {
    const { list } = parse(listRequest, input);
    const id = parse(reportId, rawId);
    return sourceWriteTransaction(this.db, async manager => {
      await this.open(manager, actor, id);
      const rows = await manager.find(AiArtifactEntry, {
        where: { artifactId: id, list },
        order: { createdAt: 'ASC', authorId: 'ASC', entryKey: 'ASC' },
      });
      const authors = [...new Set(rows.map(row => row.authorId))];
      const names = new Map(
        (
          await manager.find(User, {
            where: { id: In(authors) },
            select: { id: true, userId: true },
          })
        ).map(user => [user.id, user.userId]),
      );
      return rows.map(row => ({
        key: row.entryKey,
        value: JSON.parse(row.value) as unknown,
        by: names.get(row.authorId) ?? null,
        mine: row.authorId === actor.id,
        at: row.updatedAt,
      }));
    });
  }

  async save(rawId: string, input: unknown, actor: ReportActor): Promise<{ saved: true }> {
    const { list, key, value } = parse(saveRequest, input);
    return this.write(rawId, actor, async (manager, { id }) => {
      const place = { artifactId: id, list, authorId: actor.id, entryKey: key };
      const kept = await manager.findOneBy(AiArtifactEntry, place);
      await this.assertRoom(manager, id, actor.id, value.length - (kept?.value.length ?? 0), !kept);
      const now = new Date().toISOString();
      if (kept) await manager.update(AiArtifactEntry, place, { value, updatedAt: now });
      else
        await manager.insert(AiArtifactEntry, { ...place, value, createdAt: now, updatedAt: now });
      return { saved: true };
    });
  }

  async remove(rawId: string, input: unknown, actor: ReportActor): Promise<{ removed: boolean }> {
    const { list, key } = parse(placeRequest, input);
    return this.write(rawId, actor, async (manager, { id }) => {
      const place = { artifactId: id, list, authorId: actor.id, entryKey: key };
      const removed = !!(await manager.findOneBy(AiArtifactEntry, place));
      await manager.delete(AiArtifactEntry, place);
      return { removed };
    });
  }

  async clear(rawId: string, actor: ReportActor): Promise<{ cleared: true }> {
    return this.write(rawId, actor, async (manager, { id, role }) => {
      if (role !== 'owner')
        throw new ForbiddenException('아티팩트를 만든 사람만 저장된 내용을 모두 지울 수 있습니다.');
      await manager.delete(AiArtifactEntry, { artifactId: id });
      return { cleared: true };
    });
  }

  /** Not shared, deleted, missing and another organization all answer the same 404. */
  private async open(manager: EntityManager, actor: ReportActor, id: string) {
    const artifact = (await artifactParticipations(manager, actor, [id])).get(id);
    if (!artifact) throw new NotFoundException('아티팩트를 찾을 수 없습니다.');
    return artifact;
  }

  /**
   * The artifact row is locked first, as sharing, revoking and deleting do: a write that waited for one of them
   * sees its result, and two writes cannot pass the limits together.
   */
  private write<T>(
    rawId: string,
    actor: ReportActor,
    run: (manager: EntityManager, artifact: ArtifactParticipant) => Promise<T>,
  ): Promise<T> {
    const id = parse(reportId, rawId);
    return sourceWriteTransaction(this.db, async manager => {
      if (manager.connection.options.type !== 'sqlite')
        await manager.findOne(AiArtifact, {
          select: { id: true },
          where: { id },
          lock: { mode: 'pessimistic_write' },
        });
      return run(manager, await this.open(manager, actor, id));
    });
  }

  private async assertRoom(
    manager: EntityManager,
    artifactId: string,
    authorId: number,
    longer: number,
    isNew: boolean,
  ) {
    const used = await manager
      .createQueryBuilder(AiArtifactEntry, 'e')
      .select('COUNT(*)', 'entries')
      .addSelect('SUM(CASE WHEN e.authorId = :authorId THEN 1 ELSE 0 END)', 'own')
      .addSelect('SUM(LENGTH(e.value))', 'text')
      .where('e.artifactId = :artifactId')
      .setParameters({ artifactId, authorId })
      .getRawOne();
    const added = isNew ? 1 : 0;
    if (
      Number(used.entries) + added > ENTRY_LIMITS.perArtifact ||
      Number(used.own) + added > ENTRY_LIMITS.perPerson ||
      (longer > 0 && Number(used.text) + longer > ENTRY_LIMITS.text)
    )
      throw new ConflictException('이 아티팩트에 저장할 수 있는 양을 넘었습니다.');
  }
}
