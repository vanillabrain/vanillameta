import { PostgresBaseline1793500000000 } from './1793500000000-postgres-baseline';
import { AddDocumentSummary1793520000000 } from './1793520000000-add-document-summary';
import { AddDocumentProvider1793530000000 } from './1793530000000-add-document-provider';
import { AddDocumentShare1793540000000 } from './1793540000000-add-document-share';
import { AddAiArtifact1793550000000 } from './1793550000000-add-ai-artifact';
import { AddArtifactComments1793560000000 } from './1793560000000-add-artifact-comments';
import { AddMcpOAuthRefresh1793570000000 } from './1793570000000-add-mcp-oauth-refresh';
import { AddDashboardCommentAnchor1793580000000 } from './1793580000000-add-dashboard-comment-anchor';
import { AddArtifactCommentNotification1793590000000 } from './1793590000000-add-artifact-comment-notification';
import { AddCommentThreadVisibility1793600000000 } from './1793600000000-add-comment-thread-visibility';
import { AddDashboardRevision1793610000000 } from './1793610000000-add-dashboard-revision';
import { AddAiArtifactShare1793620000000 } from './1793620000000-add-ai-artifact-share';
import { AddAiArtifactVersion1793630000000 } from './1793630000000-add-ai-artifact-version';
import { AddAiSettings1793640000000 } from './1793640000000-add-ai-settings';
import { AddAiArtifactLink1793650000000 } from './1793650000000-add-ai-artifact-link';
import { AddFileLinkEpoch1793660000000 } from './1793660000000-add-file-link-epoch';
import { AllowArtifactShareNotice1793670000000 } from './1793670000000-allow-artifact-share-notice';
import { AddAiArtifactEditShare1793680000000 } from './1793680000000-add-ai-artifact-edit-share';
import { AddAiModel1793690000000 } from './1793690000000-add-ai-model';
import { AddAiArtifactTurn1793700000000 } from './1793700000000-add-ai-artifact-turn';
import { AddAiArtifactTurnFiles1793710000000 } from './1793710000000-add-ai-artifact-turn-files';
import { AddAiArtifactTurnSelected1793720000000 } from './1793720000000-add-ai-artifact-turn-selected';
import { AddAiArtifactLinkPublished1793730000000 } from './1793730000000-add-ai-artifact-link-published';
import { AddAiArtifactWeek1793740000000 } from './1793740000000-add-ai-artifact-week';
import { AddAiArtifactEntry1793750000000 } from './1793750000000-add-ai-artifact-entry';
import { AddAiArtifactImage1793760000000 } from './1793760000000-add-ai-artifact-image';
import { AddAiArtifactCopy1793770000000 } from './1793770000000-add-ai-artifact-copy';
import { AddAiArtifactFailedRevision1793780000000 } from './1793780000000-add-ai-artifact-failed-revision';
import { AddFileRefreshDropVersion1793790000000 } from './1793790000000-add-file-refresh-drop-version';
import { AddCompanySettings1793800000000 } from './1793800000000-add-company-settings';
import { AddMetricCalculationChangedAt1793810000000 } from './1793810000000-add-metric-calculation-changed-at';
import { AddAiArtifactWeekReport1793820000000 } from './1793820000000-add-ai-artifact-week-report';
import { AddAiArtifactTurnMetric1793830000000 } from './1793830000000-add-ai-artifact-turn-metric';
import { AddAiArtifactTurnBoards1793840000000 } from './1793840000000-add-ai-artifact-turn-boards';

/** Every PostgreSQL migration, oldest first. The app runs this list; the rerun spec replays it. */
export const POSTGRES_MIGRATIONS = [
  PostgresBaseline1793500000000,
  AddDocumentSummary1793520000000,
  AddDocumentProvider1793530000000,
  AddDocumentShare1793540000000,
  AddAiArtifact1793550000000,
  AddArtifactComments1793560000000,
  AddMcpOAuthRefresh1793570000000,
  AddDashboardCommentAnchor1793580000000,
  AddArtifactCommentNotification1793590000000,
  AddCommentThreadVisibility1793600000000,
  AddDashboardRevision1793610000000,
  AddAiArtifactShare1793620000000,
  AddAiArtifactVersion1793630000000,
  AddAiSettings1793640000000,
  AddAiArtifactLink1793650000000,
  AddFileLinkEpoch1793660000000,
  AllowArtifactShareNotice1793670000000,
  AddAiArtifactEditShare1793680000000,
  AddAiModel1793690000000,
  AddAiArtifactTurn1793700000000,
  AddAiArtifactTurnFiles1793710000000,
  AddAiArtifactTurnSelected1793720000000,
  AddAiArtifactLinkPublished1793730000000,
  AddAiArtifactWeek1793740000000,
  AddAiArtifactEntry1793750000000,
  AddAiArtifactImage1793760000000,
  AddAiArtifactCopy1793770000000,
  AddAiArtifactFailedRevision1793780000000,
  AddFileRefreshDropVersion1793790000000,
  AddCompanySettings1793800000000,
  AddMetricCalculationChangedAt1793810000000,
  AddAiArtifactWeekReport1793820000000,
  AddAiArtifactTurnMetric1793830000000,
  AddAiArtifactTurnBoards1793840000000,
];
