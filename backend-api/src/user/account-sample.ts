import * as path from 'path';
import { EntityManager, In, Not } from 'typeorm';
import { inspectDeletionSqlite, removeDeletionSqlite } from '../analysis/source-file-deletion';
import { ExploreView } from '../bi/entities/explore-view.entity';
import { DatasetType } from '../common/enum/dataset-type.enum';
import { deleteDashboardRevisions } from '../dashboard-studio/dashboard-revision-history';
import { StudioState } from '../dashboard-studio/entities/studio-state.entity';
import { DashboardWidget } from '../dashboard/dashboard-widget/entities/dashboard-widget.entity';
import { deleteDashboardComments } from '../dashboard/dashboard-comment-cleanup';
import { dashboardDependencyCounts } from '../dashboard/dashboard-deletion.service';
import { DashboardShare } from '../dashboard/entities/dashboard_share.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { PersonalView } from '../dashboard/entities/personal-view.entity';
import { Database } from '../database/entities/database.entity';
import { Dataset } from '../dataset/entities/dataset.entity';
import { EnterpriseGroupGrant } from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { Metric } from '../metric/entities/metric.entity';
import {
  SAMPLE_DASHBOARD_TITLE,
  SAMPLE_DATASET_TITLE,
  SAMPLE_DB_NAME,
  SAMPLE_WIDGET_TITLES,
} from '../sample/sample-names';
import { parseConnectionConfig } from '../utils/crypto.util';
import { Widget } from '../widget/entities/widget.entity';
import { TableQuery } from '../widget/tabel-query/entity/table-query.entity';
import { UserMapping } from './entities/user-mapping.entity';

export type AccountSample = {
  source: Database;
  filename: string;
  datasetIds: number[];
  widgetIds: number[];
  /** Null when the person deleted the dashboard, or it was never made. */
  dashboard: Dashboard | null;
};

/**
 * The sample every sign-up gets, as long as it is only that. The person did not make it, nobody else
 * uses it, and one who was never added to the organization has no screen to delete it on, so it goes
 * with the account. Null once anything was built on it, renamed or shared: then it is theirs to clear.
 * An edit that keeps the names does not count; the page says that the sample is deleted.
 */
export async function untouchedSample(
  manager: EntityManager,
  userId: number,
): Promise<AccountSample | null> {
  const sources = await manager.findBy(Database, { ownerId: userId, name: SAMPLE_DB_NAME });
  if (sources.length !== 1) return null;
  const [source] = sources;
  let filename: unknown;
  try {
    filename = parseConnectionConfig(source.connectionConfig)?.connection?.filename;
  } catch {
    return null;
  }
  if (typeof filename !== 'string' || !/^sample-[0-9a-f-]{36}\.db$/.test(path.basename(filename)))
    return null;

  const sourceId = source.id;
  const datasets = await manager.findBy(Dataset, { databaseId: sourceId });
  if (datasets.some(dataset => dataset.title !== SAMPLE_DATASET_TITLE)) return null;
  const datasetIds = datasets.map(dataset => dataset.id);
  const widgets = await manager.findBy(Widget, {
    datasetType: DatasetType.DATASET,
    datasetId: In(datasetIds),
  });
  if (widgets.some(widget => !SAMPLE_WIDGET_TITLES.includes(widget.title))) return null;
  const widgetIds = widgets.map(widget => widget.id);
  const builtOnIt =
    (await manager.countBy(TableQuery, { databaseId: sourceId })) +
    (await manager.countBy(Metric, { databaseId: sourceId })) +
    (await manager.countBy(ExploreView, { sourceId })) +
    (await manager.countBy(PersonalView, { sourceId })) +
    (await manager.countBy(EnterpriseResourceGrant, {
      resourceKind: 'source',
      resourceId: sourceId,
    })) +
    (await manager.countBy(EnterpriseGroupGrant, { resourceKind: 'source', resourceId: sourceId }));
  if (builtOnIt) return null;

  const uses = await manager.findBy(DashboardWidget, { widgetId: In(widgetIds) });
  const dashboardIds = [...new Set(uses.map(use => use.dashboardId))];
  if (dashboardIds.length > 1) return null;
  const sample: AccountSample = { source, filename, datasetIds, widgetIds, dashboard: null };
  if (!dashboardIds.length) return sample;

  const [dashboardId] = dashboardIds;
  const dashboard = await manager.findOneBy(Dashboard, { id: dashboardId });
  const owners = await manager.findBy(UserMapping, { dashboardId });
  const own =
    dashboard?.title === SAMPLE_DASHBOARD_TITLE &&
    !dashboard.analysisDefinition &&
    !dashboard.structuredDefinition &&
    !dashboard.pivotDefinitions &&
    owners.length === 1 &&
    owners[0].userInfoId === userId;
  if (!own) return null;
  const more =
    (await manager.countBy(DashboardWidget, { dashboardId, widgetId: Not(In(widgetIds)) })) +
    (await manager.countBy(StudioState, { dashboardId })) +
    (await dashboardDependencyCounts(dashboard, manager)).reduce(
      (sum, { count }) => sum + count,
      0,
    );
  return more ? null : { ...sample, dashboard };
}

/** Runs in the caller's transaction. The file is removed after it, by removeSampleFile. */
export async function deleteSample(manager: EntityManager, sample: AccountSample) {
  const { source, dashboard, datasetIds, widgetIds } = sample;
  if (dashboard) {
    await deleteDashboardComments(manager, dashboard.id);
    await deleteDashboardRevisions(manager, dashboard.id);
    await manager.delete(DashboardWidget, { dashboardId: dashboard.id });
    await manager.delete(UserMapping, { dashboardId: dashboard.id });
    await manager.delete(Dashboard, dashboard.id);
    if (dashboard.shareId) await manager.delete(DashboardShare, dashboard.shareId);
  }
  if (widgetIds.length) await manager.delete(Widget, { id: In(widgetIds) });
  if (datasetIds.length) await manager.delete(Dataset, { id: In(datasetIds) });
  await manager.delete(Database, source.id);
}

export async function removeSampleFile({ source, filename }: AccountSample) {
  const root = path.resolve(process.env.FILE_UPLOAD_DIR || 'uploads');
  const proof = await inspectDeletionSqlite(root, filename, source.id);
  await removeDeletionSqlite(root, filename, source.id, proof);
}

export const ACCOUNT_SAMPLE_ENTITIES = [
  Database,
  Dataset,
  Widget,
  TableQuery,
  Metric,
  ExploreView,
  PersonalView,
  EnterpriseResourceGrant,
  EnterpriseGroupGrant,
  Dashboard,
  DashboardWidget,
  DashboardShare,
  UserMapping,
  StudioState,
];
