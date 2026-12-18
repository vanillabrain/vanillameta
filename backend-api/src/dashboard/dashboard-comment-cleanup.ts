import { EntityManager } from 'typeorm';
import {
  DASHBOARD_COMMENT_KIND,
  deleteArtifactComments,
} from '../reports/artifact-comment-cleanup';

export { DASHBOARD_COMMENT_KIND };

/** Removes the comments of one dashboard, in the transaction that deletes it or hands it over. */
export const deleteDashboardComments = (manager: EntityManager, dashboardId: number) =>
  deleteArtifactComments(manager, DASHBOARD_COMMENT_KIND, [String(dashboardId)]);
