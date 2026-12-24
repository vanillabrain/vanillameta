import { EntityManager } from 'typeorm';
import { deleteArtifactComments, REPORT_COMMENT_KIND } from './artifact-comment-cleanup';
import {
  PrivateReport,
  PrivateReportChunk,
  PrivateReportRequest,
  PrivateReportRevision,
} from './report.entity';
import { ReportDelivery, ReportDeliveryReceipt } from './report-sharing.entity';

/** Removes one report with its versions, shares and comments. The caller holds the report row locked. */
export async function deleteReport(manager: EntityManager, reportId: string) {
  await deleteArtifactComments(manager, REPORT_COMMENT_KIND, [reportId]);
  // Children first: every foreign key here refuses to drop its parent.
  for (const entity of [
    ReportDelivery,
    ReportDeliveryReceipt,
    PrivateReportRequest,
    PrivateReportChunk,
    PrivateReportRevision,
  ])
    await manager.delete(entity, { reportId });
  await manager.delete(PrivateReport, { id: reportId });
}
