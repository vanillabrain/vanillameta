import { EntityManager, In } from 'typeorm';
import type { CommentOperation } from './report-comment-contract';
import {
  ArtifactComment,
  ArtifactCommentNotification,
  ArtifactCommentReceipt,
  ArtifactCommentThread,
  ArtifactSuggestion,
} from './report-comment.entity';

export const REPORT_COMMENT_KIND = 'report';
export const DASHBOARD_COMMENT_KIND = 'dashboard';
export const AI_ARTIFACT_COMMENT_KIND = 'ai_artifact';
/** Receipt operations by kind; report receipts use unprefixed names in the same table. */
export const DASHBOARD_OPERATIONS = [
  'dashboard.thread.create',
  'dashboard.comment.reply',
  'dashboard.thread.status',
] as const;
export const AI_ARTIFACT_OPERATIONS = [
  'artifact.thread.create',
  'artifact.comment.reply',
  'artifact.thread.status',
] as const;
/** A record, so a new report operation does not compile until it is listed. */
const REPORT_OPERATIONS: Record<CommentOperation, true> = {
  'thread.create': true,
  'comment.reply': true,
  'thread.status': true,
  'thread.visibility': true,
  'suggestion.create': true,
  'suggestion.dismiss': true,
};
const OPERATIONS = {
  [REPORT_COMMENT_KIND]: Object.keys(REPORT_OPERATIONS),
  [DASHBOARD_COMMENT_KIND]: DASHBOARD_OPERATIONS,
  [AI_ARTIFACT_COMMENT_KIND]: AI_ARTIFACT_OPERATIONS,
};

/**
 * Removes every comment, thread, write receipt and notification of these artifacts (at most a few
 * hundred ids). Callers delete or hand over the artifact first, in the same transaction, so a comment
 * write already holding its row finishes before this looks. Receipts have no FK and are found through
 * their result ids, so they go first while threads and comments still exist.
 */
export async function deleteArtifactComments(
  manager: EntityManager,
  kind: keyof typeof OPERATIONS,
  artifactIds: string[],
) {
  if (!artifactIds.length) return;
  const parameters = { kind, artifactIds };
  const threadIds = manager
    .createQueryBuilder(ArtifactCommentThread, 't')
    .select('"t"."id"')
    .where('"t"."artifactKind" = :kind AND "t"."artifactId" IN (:...artifactIds)');
  const commentIds = manager
    .createQueryBuilder(ArtifactComment, 'c')
    .select('"c"."id"')
    .innerJoin(ArtifactCommentThread, 't', '"t"."id" = "c"."threadId"')
    .where('"t"."artifactKind" = :kind AND "t"."artifactId" IN (:...artifactIds)');
  if (kind === REPORT_COMMENT_KIND) {
    // Only reports have suggested edits. Their receipts name the suggestion.
    const suggestions = await manager.find(ArtifactSuggestion, {
      where: { artifactId: In(artifactIds) },
      select: { id: true },
    });
    for (let start = 0; start < suggestions.length; start += 500) {
      const ids = In(suggestions.slice(start, start + 500).map(row => row.id));
      await manager.delete(ArtifactCommentReceipt, { resultId: ids });
      await manager.delete(ArtifactSuggestion, { id: ids });
    }
  }
  // PostgreSQL folds unquoted camelCase identifiers to lower case, so every column is quoted.
  await manager
    .createQueryBuilder()
    .delete()
    .from(ArtifactCommentReceipt)
    .where('"operation" IN (:...operations)')
    .andWhere(
      `("resultId" IN (${threadIds.getQuery()}) OR "resultId" IN (${commentIds.getQuery()}))`,
    )
    .setParameters({ ...parameters, operations: [...OPERATIONS[kind]] })
    .execute();
  await manager
    .createQueryBuilder()
    .delete()
    .from(ArtifactComment)
    .where(`"threadId" IN (${threadIds.getQuery()})`)
    .setParameters(parameters)
    .execute();
  const scope = { artifactKind: kind, artifactId: In(artifactIds) };
  await manager.delete(ArtifactCommentThread, scope);
  await manager.delete(ArtifactCommentNotification, scope);
}
