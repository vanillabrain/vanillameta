import { EntityManager, EntityTarget, In, ObjectLiteral } from 'typeorm';
import { RefreshToken } from '../auth/entites/refresh_token.entity';
import { AnalysisCreationReceipt } from '../bi/analysis-creation-receipt.entity';
import { AnalyticsEvent } from '../analytics/entities/analytics-event.entity';
import { BackgroundJob } from '../background-job/entities/background-job.entity';
import { JobResult } from '../background-job/entities/job-result.entity';
import { BatchChunk } from '../batch/entities/batch-chunk.entity';
import { BatchJob } from '../batch/entities/batch-job.entity';
import { ConditionReport, ConditionReportOccurrence } from '../bi/condition-report.entity';
import { ExploreView } from '../bi/entities/explore-view.entity';
import { ExportJob, ExportPart } from '../bi/entities/export-job.entity';
import { BiOrganizationMember } from '../bi/governance.entity';
import { SourceModelReceipt } from '../bi/source-model-receipt.entity';
import { CommerceRun } from '../commerce/entities/commerce-run.entity';
import { CommerceSource } from '../commerce/entities/commerce-source.entity';
import { StudioExecution } from '../dashboard-studio/entities/studio-execution.entity';
import { StudioPublicationRequest } from '../dashboard-studio/entities/studio-publication.entity';
import { StudioRemixRequest } from '../dashboard-studio/entities/studio-remix.entity';
import { StudioRun } from '../dashboard-studio/entities/studio-run.entity';
import { PersonalLibraryState } from '../dashboard/entities/personal-library-state.entity';
import { PersonalView } from '../dashboard/entities/personal-view.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import {
  DOCUMENT_ENTITIES,
  DocumentAuthorization,
  DocumentChunk,
  DocumentConnection,
  DocumentRefresh,
  DocumentVersion,
} from '../documents/document.entity';
import { DocumentShare } from '../documents/document-share.entity';
import { DocumentSummary } from '../documents/document-summary.entity';
import { EnterpriseClassificationRequest } from '../enterprise/entities/enterprise-classification.entity';
import {
  EnterpriseDashboardDelivery,
  EnterpriseDeliveryReceipt,
} from '../enterprise/entities/enterprise-dashboard-delivery.entity';
import { EnterpriseEnrollment } from '../enterprise/entities/enterprise-enrollment.entity';
import { EnterpriseGroupDelivery } from '../enterprise/entities/enterprise-group-delivery.entity';
import {
  EnterpriseGroupGrant,
  EnterpriseGroupMember,
  EnterpriseGroupRequest,
} from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseNotificationState } from '../enterprise/entities/enterprise-notification-state.entity';
import { EnterpriseOrganization } from '../enterprise/entities/enterprise-organization.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import {
  McpOAuthCode,
  McpOAuthGrant,
  McpOAuthRefresh,
  McpOAuthToken,
} from '../mcp-oauth/mcp-oauth.entities';
import { ArtifactCommentReceipt } from '../reports/report-comment.entity';
import { PrivateReport, PrivateReportRevision } from '../reports/report.entity';
import { ReportDelivery } from '../reports/report-sharing.entity';
import { UserQuota } from '../usage/entities/user-quota.entity';
import { Widget } from '../widget/entities/widget.entity';
import { UserMapping } from './entities/user-mapping.entity';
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
  rows(EnterpriseNotificationState, 'recipientId'),
  rows(CommerceRun, 'ownerId'),
  // What is left once assertNoHoldings passed: entries for dashboards that no longer exist, and sales
  // projects that never got their files.
  rows(UserMapping, 'userInfoId'),
  rows(CommerceSource, 'ownerId'),

  rows(BiOrganizationMember, 'actorId'),
  rows(DocumentShare, 'ownerId', 'granteeId'),
  rows(EnterpriseEnrollment, 'userId'),
  rows(EnterpriseGroupMember, 'userId'),
  rows(EnterpriseGroupGrant, 'ownerId'),
  rows(EnterpriseGroupDelivery, 'ownerId'),
  rows(EnterpriseResourceGrant, 'ownerId', 'recipientId'),
  rows(EnterpriseDashboardDelivery, 'ownerId', 'recipientId'),
  rows(ReportDelivery, 'recipientId'),

  rows(AnalysisCreationReceipt, 'actorId'),
  rows(ArtifactCommentReceipt, 'actorId'),
  rows(EnterpriseClassificationRequest, 'actorId'),
  rows(EnterpriseDeliveryReceipt, 'ownerId'),
  rows(EnterpriseGroupRequest, 'actorId'),
  rows(SourceModelReceipt, 'actorId'),
  rows(StudioPublicationRequest, 'actorId'),
  rows(StudioRemixRequest, 'actorId'),
  rows(StudioRun, 'actorId'),
  rows(StudioExecution, 'actorId'),
];

// In the order McpOAuthService.cleanupExpired deletes them, so the two cannot wait for each other.
const GRANT_ROWS = [McpOAuthToken, McpOAuthRefresh, McpOAuthCode];

/** Personal rows with others hanging below them by id. The children go first: some have a foreign key. */
const PARENTS = [
  {
    entity: ExportJob,
    owned: (user: User) => ({ ownerId: user.id }),
    children: [{ entity: ExportPart, column: 'jobId' }],
  },
  {
    entity: ConditionReport,
    owned: (user: User) => ({ actorId: user.id }),
    children: [{ entity: ConditionReportOccurrence, column: 'reportId' }],
  },
  // These two name the login name: the next person who takes that name would otherwise meet the rows.
  {
    entity: BatchJob,
    owned: (user: User) => ({ createdBy: user.userId }),
    children: [{ entity: BatchChunk, column: 'batchJobId' }],
  },
  {
    entity: BackgroundJob,
    owned: (user: User) => ({ userId: user.userId }),
    children: [{ entity: JobResult, column: 'backgroundJobId' }],
  },
  {
    // Holds the person's Google or Microsoft credentials. Its shares are gone, so nobody else reads it.
    entity: DocumentConnection,
    owned: (user: User) => ({ ownerId: user.id }),
    children: [
      { entity: DocumentChunk, column: 'documentId' },
      { entity: DocumentVersion, column: 'documentId' },
      { entity: DocumentRefresh, column: 'documentId' },
      { entity: DocumentSummary, column: 'documentId' },
      { entity: DocumentAuthorization, column: 'documentId' },
    ],
  },
] as {
  entity: new () => ObjectLiteral & { id: string | number };
  owned: (user: User) => ObjectLiteral;
  children: { entity: new () => ObjectLiteral; column: string }[];
}[];

/** What a DataSource has to know for deleteAccountRows to run. */
export const ACCOUNT_ROW_ENTITIES = [
  ...ACCOUNT_ROWS.map(row => row.entity),
  McpOAuthGrant,
  ...GRANT_ROWS,
  RefreshToken,
  ...PARENTS.flatMap(({ entity, children }) => [entity, ...children.map(child => child.entity)]),
  DocumentAuthorization,
  AnalyticsEvent,
  // Named by a relation of the ones above.
  ...DOCUMENT_ENTITIES,
  EnterpriseOrganization,
  Dataset,
  Widget,
  PrivateReport,
  PrivateReportRevision,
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

  // By login name, which the next person may take: their activity page would show these.
  await manager.delete(AnalyticsEvent, { userId: user.userId });
  await manager.delete(DocumentAuthorization, { ownerId: user.id });
  await manager.delete(DocumentSummary, { ownerId: user.id });
  for (const { entity, owned, children } of PARENTS) {
    // Locked first, so a worker holding one cannot add a child after the children are gone.
    const parents = await manager.find(entity, {
      where: owned(user),
      select: { id: true },
      order: { id: 'ASC' },
      ...(manager.connection.options.type !== 'sqlite'
        ? { lock: { mode: 'pessimistic_write' as const } }
        : {}),
    });
    for (let start = 0; start < parents.length; start += 500) {
      const ids = In(parents.slice(start, start + 500).map(row => row.id));
      for (const child of children) await manager.delete(child.entity, { [child.column]: ids });
    }
    await manager.delete(entity, owned(user));
  }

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
