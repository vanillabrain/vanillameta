import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull, LessThan } from 'typeorm';
import { z } from 'zod';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { artifactParticipations } from '../ai-artifacts/ai-artifact-access';
import { User } from '../user/entities/user.entity';
import { AI_ARTIFACT_COMMENT_KIND } from './artifact-comment-cleanup';
import {
  ArtifactNotificationEvent,
  canSeeThread,
  COPY_NOTIFICATION_EVENT,
  SHARE_NOTIFICATION_EVENT,
  ThreadNotificationEvent,
} from './comment-notification';
import { ArtifactCommentNotification, ArtifactCommentThread } from './report-comment.entity';
import { ReportActor } from './report-contract';
import { ReportSharingService } from './report-sharing.service';

export const NOTIFICATION_PAGE = 20;
export const NOTIFICATION_RETENTION = { days: 90, rows: 500 };

type NotificationBase = {
  id: string;
  artifactId: string;
  role: 'owner' | 'recipient';
  /** The title in the version this user reads (report recipients: their pinned version). */
  title: string;
  actor: { kind: 'user' | 'ai'; userId: string | null; clientName: string | null };
  createdAt: string;
  read: boolean;
};
export type ThreadNotificationView = NotificationBase & {
  artifactKind: 'report' | typeof AI_ARTIFACT_COMMENT_KIND;
  threadId: string;
  event: ThreadNotificationEvent;
};
/** An AI artifact was shared with the reader, or somebody copied the reader's own. It names no thread. */
export type ArtifactNotificationView = NotificationBase & {
  artifactKind: typeof AI_ARTIFACT_COMMENT_KIND;
  threadId: null;
  event: ArtifactNotificationEvent;
};
export type NotificationView = ThreadNotificationView | ArtifactNotificationView;

const markReadRequest = z.union([
  z.object({ all: z.literal(true) }).strict(),
  z.object({ ids: z.array(z.string().uuid()).min(1).max(100) }).strict(),
]);
const denied = () => new ForbiddenException('현재 알림을 확인할 수 없습니다.');
const aboutArtifact = (event: string): event is ArtifactNotificationEvent =>
  event === SHARE_NOTIFICATION_EVENT || event === COPY_NOTIFICATION_EVENT;
/** A share or copy notice has no thread and belongs to an AI artifact; every other event names a thread. */
const wellFormed = (row: ArtifactCommentNotification) =>
  aboutArtifact(row.event)
    ? row.artifactKind === AI_ARTIFACT_COMMENT_KIND && row.threadId === null
    : row.threadId !== null;
/** What a visible row may show about its report or AI artifact. */
type Seen = { role: 'owner' | 'recipient'; title: string };
type Readable = Awaited<ReturnType<ReportSharingService['readableHead']>>;

/**
 * Reads a user's comment notifications. A row only says something happened; every read re-runs
 * the access check and hides rows the user can no longer see: lost access, a newer share than the one
 * the row was written under, or a thread that is no longer visible to them.
 */
@Injectable()
export class CommentNotificationService {
  constructor(private readonly db: DataSource, private readonly sharing: ReportSharingService) {}

  private transaction<T>(actor: ReportActor, run: (manager: EntityManager) => Promise<T>) {
    if (!actor || !Number.isSafeInteger(actor.authVersion) || actor.authVersion < 0) throw denied();
    return sourceWriteTransaction(this.db, run);
  }

  /** Newest first, after the notification id `after`. Trims the user's own old rows first. */
  async list(actor: ReportActor, after?: string) {
    return this.transaction(actor, async manager => {
      await this.trim(manager, actor.id);
      let older: { createdAt: string; id: string } | null = null;
      if (after) {
        const cursor = await manager.findOneBy(ArtifactCommentNotification, {
          id: after,
          recipientId: actor.id,
        });
        if (!cursor) throw new BadRequestException('알림 목록 위치를 확인할 수 없습니다.');
        older = cursor;
      }
      const rows = (
        await manager.find(ArtifactCommentNotification, {
          where: { recipientId: actor.id },
          order: { createdAt: 'DESC', id: 'DESC' },
        })
      ).filter(
        row =>
          !older ||
          row.createdAt < older.createdAt ||
          (row.createdAt === older.createdAt && row.id < older.id),
      );
      const report = this.visibility(manager, actor, id => this.sharing.access(manager, id, actor));
      const artifact = await this.artifactVisibility(manager, actor, rows);
      const items: Array<{ row: ArtifactCommentNotification; seen: Seen }> = [];
      let index = 0;
      for (; index < rows.length && items.length < NOTIFICATION_PAGE; index++) {
        const row = rows[index];
        const access = await report(row);
        const seen = access ? { role: access.role, title: access.report.title } : artifact(row);
        if (seen) items.push({ row, seen });
      }
      const users = await this.userIds(
        manager,
        items.filter(item => item.row.actorKind === 'user').map(item => item.row.actorId),
      );
      return {
        items: items.map(({ row, seen }) => this.view(row, seen, users)),
        nextCursor: index < rows.length && items.length ? items[items.length - 1].row.id : null,
      };
    });
  }

  async unreadCount(actor: ReportActor) {
    return this.transaction(actor, async manager => {
      // Polled every minute and never trims, so it reads at most what retention keeps.
      const rows = await manager.find(ArtifactCommentNotification, {
        where: { recipientId: actor.id, readAt: IsNull() },
        order: { createdAt: 'DESC', id: 'DESC' },
        take: NOTIFICATION_RETENTION.rows,
      });
      // Permission only: the count never needs the stored report, so it skips loading it. It also
      // skips the revision check, so a report failing integrity can stay counted while list() hides it.
      const report = this.visibility(manager, actor, id =>
        this.sharing.readableHead(manager, id, actor),
      );
      const artifact = await this.artifactVisibility(manager, actor, rows);
      let count = 0;
      for (const row of rows) if ((await report(row)) || artifact(row)) count++;
      return { count };
    });
  }

  /** Marks the user's own rows read; ids of other users' rows match nothing. */
  async markRead(actor: ReportActor, input: unknown) {
    const parsed = markReadRequest.safeParse(input);
    if (!parsed.success) throw new BadRequestException('읽음 처리할 알림을 확인해 주세요.');
    return this.transaction(actor, async manager => {
      const result = await manager.update(
        ArtifactCommentNotification,
        {
          recipientId: actor.id,
          readAt: IsNull(),
          ...('ids' in parsed.data ? { id: In(parsed.data.ids) } : {}),
        },
        { readAt: new Date().toISOString() },
      );
      return { updated: result.affected ?? 0 };
    });
  }

  /**
   * One permission check per report, never per row (access() loads the stored version). A report
   * that fails its integrity check is hidden like a lost one, so the bell does not keep failing.
   */
  private visibility<T extends Readable>(
    manager: EntityManager,
    actor: ReportActor,
    check: (reportId: string) => Promise<T>,
  ) {
    const reports = new Map<string, Promise<T | null>>();
    const threads = new Map<string, Promise<ArtifactCommentThread | null>>();
    const accessOf = (reportId: string) => {
      if (!reports.has(reportId))
        reports.set(
          reportId,
          check(reportId).catch(error => {
            if (
              error instanceof ForbiddenException ||
              error instanceof NotFoundException ||
              error instanceof InternalServerErrorException
            )
              return null;
            throw error;
          }),
        );
      return reports.get(reportId)!;
    };
    const threadOf = (row: ArtifactCommentNotification, threadId: string) => {
      if (!threads.has(threadId))
        threads.set(
          threadId,
          manager.findOneBy(ArtifactCommentThread, {
            id: threadId,
            artifactKind: row.artifactKind,
            artifactId: row.artifactId,
          }),
        );
      return threads.get(threadId)!;
    };
    return async (row: ArtifactCommentNotification): Promise<T | null> => {
      if (row.artifactKind !== 'report' || row.threadId === null || !wellFormed(row)) return null;
      const access = await accessOf(row.artifactId);
      if (
        !access ||
        access.head.organizationKey !== row.organizationKey ||
        !this.sameRelation(access, row.relationVersion)
      )
        return null;
      const thread = await threadOf(row, row.threadId);
      const viewer = {
        userId: actor.id,
        ownerId: access.head.ownerId,
        pinnedVersion: access.role === 'owner' ? null : access.version,
      };
      return thread && canSeeThread(thread, viewer) ? access : null;
    };
  }

  /**
   * The same for AI artifacts, in two queries whatever the number of rows: this is polled every
   * minute. A row written before the recipient's current share started stays hidden.
   */
  private async artifactVisibility(
    manager: EntityManager,
    actor: ReportActor,
    all: ArtifactCommentNotification[],
  ): Promise<(row: ArtifactCommentNotification) => Seen | null> {
    const rows = all.filter(
      row => row.artifactKind === AI_ARTIFACT_COMMENT_KIND && wellFormed(row),
    );
    if (!rows.length) return () => null;
    const artifacts = await artifactParticipations(manager, actor, [
      ...new Set(rows.map(row => row.artifactId)),
    ]);
    const threadIds = [...new Set(rows.flatMap(row => (row.threadId ? [row.threadId] : [])))];
    const threads = new Map(
      threadIds.length
        ? (
            await manager.find(ArtifactCommentThread, {
              where: { id: In(threadIds), artifactKind: AI_ARTIFACT_COMMENT_KIND },
            })
          ).map(thread => [thread.id, thread] as const)
        : [],
    );
    return row => {
      if (row.artifactKind !== AI_ARTIFACT_COMMENT_KIND || !wellFormed(row)) return null;
      const artifact = artifacts.get(row.artifactId);
      if (!artifact || artifact.organizationId !== row.organizationKey) return null;
      if (row.event === COPY_NOTIFICATION_EVENT)
        return artifact.role === 'owner' ? { role: artifact.role, title: artifact.title } : null;
      // A share notice is current only under the share it was written with.
      if (row.threadId === null)
        return artifact.role === 'recipient' && artifact.since === row.createdAt
          ? { role: artifact.role, title: artifact.title }
          : null;
      const thread = threads.get(row.threadId);
      if (
        (artifact.since !== null && row.createdAt < artifact.since) ||
        thread?.artifactId !== row.artifactId ||
        !canSeeThread(thread, {
          userId: actor.id,
          ownerId: artifact.ownerId,
          pinnedVersion: artifact.revision,
        })
      )
        return null;
      return { role: artifact.role, title: artifact.title };
    };
  }

  /**
   * Owner rows carry no relation. A recipient row stays visible across re-shares of new versions
   * while the relation stays readable, and hides once it was revoked or auth-reset and reopened.
   */
  private sameRelation(access: Readable, relationVersion: number | null) {
    if (access.role === 'owner') return relationVersion === null;
    return (
      relationVersion !== null &&
      relationVersion >= (access.activatedRelationVersion ?? 0) &&
      relationVersion <= (access.relationVersion ?? -1)
    );
  }

  private async trim(manager: EntityManager, recipientId: number) {
    const cutoff = new Date(
      Date.now() - NOTIFICATION_RETENTION.days * 24 * 60 * 60 * 1000,
    ).toISOString();
    await manager.delete(ArtifactCommentNotification, { recipientId, createdAt: LessThan(cutoff) });
    const overflow = await manager.find(ArtifactCommentNotification, {
      select: { id: true },
      where: { recipientId },
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: NOTIFICATION_RETENTION.rows,
    });
    if (overflow.length)
      await manager.delete(ArtifactCommentNotification, { id: In(overflow.map(row => row.id)) });
  }

  private async userIds(manager: EntityManager, ids: number[]) {
    if (!ids.length) return new Map<number, string>();
    const users = await manager.find(User, {
      select: { id: true, userId: true },
      where: { id: In([...new Set(ids)]) },
    });
    return new Map(users.map(user => [user.id, user.userId] as const));
  }

  private view(
    row: ArtifactCommentNotification,
    seen: Seen,
    users: Map<number, string>,
  ): NotificationView {
    const ai = row.actorKind === 'ai';
    const base = {
      id: row.id,
      artifactId: row.artifactId,
      role: seen.role,
      title: seen.title,
      actor: {
        kind: ai ? ('ai' as const) : ('user' as const),
        userId: users.get(row.actorId) ?? null,
        clientName: ai ? row.aiClientName : null,
      },
      createdAt: row.createdAt,
      read: row.readAt !== null,
    };
    if (row.threadId === null)
      return {
        ...base,
        artifactKind: AI_ARTIFACT_COMMENT_KIND,
        threadId: null,
        event: row.event as ArtifactNotificationEvent,
      };
    return {
      ...base,
      artifactKind: row.artifactKind as ThreadNotificationView['artifactKind'],
      threadId: row.threadId,
      event: row.event as ThreadNotificationEvent,
    };
  }
}
