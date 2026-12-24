import { EntityManager, EntityTarget, In, ObjectLiteral } from 'typeorm';
import { RefreshToken } from '../auth/entites/refresh_token.entity';
import { AnalysisCreationReceipt } from '../bi/analysis-creation-receipt.entity';
import { ExploreView } from '../bi/entities/explore-view.entity';
import { BiOrganizationMember } from '../bi/governance.entity';
import { SourceModelReceipt } from '../bi/source-model-receipt.entity';
import { StudioPublicationRequest } from '../dashboard-studio/entities/studio-publication.entity';
import { StudioRemixRequest } from '../dashboard-studio/entities/studio-remix.entity';
import { PersonalLibraryState } from '../dashboard/entities/personal-library-state.entity';
import { PersonalView } from '../dashboard/entities/personal-view.entity';
import { DocumentShare } from '../documents/document-share.entity';
import { EnterpriseClassificationRequest } from '../enterprise/entities/enterprise-classification.entity';
import { EnterpriseDashboardDelivery } from '../enterprise/entities/enterprise-dashboard-delivery.entity';
import { EnterpriseEnrollment } from '../enterprise/entities/enterprise-enrollment.entity';
import { EnterpriseGroupDelivery } from '../enterprise/entities/enterprise-group-delivery.entity';
import {
  EnterpriseGroupGrant,
  EnterpriseGroupMember,
  EnterpriseGroupRequest,
} from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import {
  McpOAuthCode,
  McpOAuthGrant,
  McpOAuthRefresh,
  McpOAuthToken,
} from '../mcp-oauth/mcp-oauth.entities';
import { ArtifactCommentReceipt } from '../reports/report-comment.entity';
import { UserQuota } from '../usage/entities/user-quota.entity';
import { User } from './entities/user.entity';

const rows = <T extends ObjectLiteral>(
  entity: EntityTarget<T> & (new () => T),
  ...columns: (keyof T & string)[]
) => ({ entity: entity as new () => ObjectLiteral, columns: columns as string[] });

/**
 * Rows that mean nothing without the account: what only that person sees, what they were allowed to
 * do, and answers kept to replay a repeated request. Any one of the columns naming the person removes
 * the row. Content other people use and audit records do not belong here.
 */
const ACCOUNT_ROWS = [
  rows(PersonalView, 'userId'),
  rows(ExploreView, 'userId'),
  rows(PersonalLibraryState, 'userId'),
  rows(UserQuota, 'userId'),

  rows(BiOrganizationMember, 'actorId'),
  rows(DocumentShare, 'ownerId', 'granteeId'),
  rows(EnterpriseEnrollment, 'userId'),
  rows(EnterpriseGroupMember, 'userId'),
  rows(EnterpriseGroupGrant, 'ownerId'),
  rows(EnterpriseGroupDelivery, 'ownerId'),
  rows(EnterpriseResourceGrant, 'ownerId', 'recipientId'),
  rows(EnterpriseDashboardDelivery, 'ownerId', 'recipientId'),

  rows(AnalysisCreationReceipt, 'actorId'),
  rows(ArtifactCommentReceipt, 'actorId'),
  rows(EnterpriseClassificationRequest, 'actorId'),
  rows(EnterpriseGroupRequest, 'actorId'),
  rows(SourceModelReceipt, 'actorId'),
  rows(StudioPublicationRequest, 'actorId'),
  rows(StudioRemixRequest, 'actorId'),
];

// In the order McpOAuthService.cleanupExpired deletes them, so the two cannot wait for each other.
const GRANT_ROWS = [McpOAuthToken, McpOAuthRefresh, McpOAuthCode];

/** What a DataSource has to know for deleteAccountRows to run. */
export const ACCOUNT_ROW_ENTITIES = [
  ...ACCOUNT_ROWS.map(row => row.entity),
  McpOAuthGrant,
  ...GRANT_ROWS,
  RefreshToken,
];

/**
 * MCP requests lock the grant and then the user. Call this before locking the user, or a deletion and an
 * AI client at work wait for each other. A grant approved after it is still removed by deleteAccountRows.
 */
export async function lockAccountGrants(manager: EntityManager, userId: string) {
  if (manager.connection.options.type === 'sqlite') return;
  const user = await manager.findOne(User, { where: { userId }, select: { id: true } });
  if (user)
    await manager.find(McpOAuthGrant, {
      where: { actorId: user.id },
      select: { id: true },
      order: { id: 'ASC' },
      lock: { mode: 'pessimistic_write' },
    });
}

/** Runs in the caller's transaction, with the user row locked so no new grant or row starts meanwhile. */
export async function deleteAccountRows(manager: EntityManager, user: User) {
  for (const { entity, columns } of ACCOUNT_ROWS)
    for (const column of columns) await manager.delete(entity, { [column]: user.id });

  const grants = await manager.find(McpOAuthGrant, {
    where: { actorId: user.id },
    select: { id: true },
  });
  // In batches: one statement takes a limited number of parameters.
  for (let start = 0; start < grants.length; start += 500) {
    const grantId = In(grants.slice(start, start + 500).map(row => row.id));
    for (const entity of GRANT_ROWS) await manager.delete(entity, { grantId });
  }
  await manager.delete(McpOAuthGrant, { actorId: user.id });
  if (user.jwtId) await manager.delete(RefreshToken, { id: user.jwtId });
}
