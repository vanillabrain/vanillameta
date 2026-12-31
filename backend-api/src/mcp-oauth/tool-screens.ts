/**
 * The A2UI screen decision for every MCP tool. A tool either draws a screen (in the result's _meta for a
 * client that declares A2UI, and through its ui:// resource for an MCP Apps host) or says why it does
 * not. A spec checks that this map names exactly the tools the server lists.
 */
type ToolScreen =
  | { screen: 'artifact' | 'artifactList' }
  | { none: 'write' | 'later' | 'text'; why: string };

const WRITE = {
  none: 'write',
  why: 'A write returns a confirmation; screens are view only until A2UI actions are decided.',
} as const;
const DASHBOARD = {
  none: 'later',
  why: 'Dashboard reads are text for now; a dashboard screen is a later slice.',
} as const;
const REPORT = {
  none: 'later',
  why: 'Report reads are text for now; a report screen is a later slice.',
} as const;
const TEAM_ARTIFACT = {
  none: 'later',
  why: "A teammate's content is returned as text with its browser link; drawing it in the host is a later slice.",
} as const;
const WEEK_REPORT = {
  none: 'text',
  why: 'The reported numbers are for the AI to write about; a person sees them with the artifact in the browser.',
} as const;
const SOURCE = {
  none: 'text',
  why: 'Source metadata is for the AI to choose a query; a person gains nothing from a screen.',
} as const;
const DOCUMENT = {
  none: 'later',
  why: 'Stored documents are read in bounded text pages for the AI; a reader screen is a later slice.',
} as const;

export const TOOL_SCREENS: Record<string, ToolScreen> = {
  vm_get_artifact: { screen: 'artifact' },
  vm_list_artifacts: { screen: 'artifactList' },
  vm_create_artifact: WRITE,
  vm_update_artifact: WRITE,
  vm_delete_artifact: WRITE,
  vm_restore_artifact: WRITE,
  vm_add_artifact_image: WRITE,
  vm_copy_artifact: WRITE,
  vm_list_shared_artifacts: TEAM_ARTIFACT,
  vm_get_shared_artifact: TEAM_ARTIFACT,
  vm_list_artifact_shares: TEAM_ARTIFACT,
  vm_share_artifact: WRITE,
  vm_list_artifact_comments: TEAM_ARTIFACT,
  vm_add_artifact_comment: WRITE,
  vm_resolve_artifact_comment: WRITE,
  vm_reply_artifact_comment: WRITE,
  vm_report_week: WRITE,
  vm_read_week_reports: WEEK_REPORT,

  vm_list_sources: SOURCE,
  vm_describe_source: SOURCE,
  vm_propose_metric: {
    none: 'text',
    why: 'The answer is a link to the form in the app, where a person checks and makes the metric.',
  },
  vm_list_documents: DOCUMENT,
  vm_read_document: DOCUMENT,

  vm_list_reports: REPORT,
  vm_read_report: REPORT,
  vm_list_comments: REPORT,
  vm_list_report_shares: REPORT,
  vm_add_comment: WRITE,
  vm_reply_comment: WRITE,
  vm_propose_report_edit: WRITE,
  vm_share_report: WRITE,

  vm_list_dashboards: DASHBOARD,
  vm_read_dashboard: DASHBOARD,
  vm_list_commentable_dashboards: DASHBOARD,
  vm_read_dashboard_outline: DASHBOARD,
  vm_list_dashboard_comments: DASHBOARD,
  vm_list_metrics: DASHBOARD,
  vm_preview_dashboard: DASHBOARD,
  vm_get_dashboard_removal: DASHBOARD,
  vm_add_dashboard_comment: WRITE,
  vm_reply_dashboard_comment: WRITE,
  vm_create_dashboard: WRITE,
  vm_update_dashboard: WRITE,
  vm_remove_dashboard: WRITE,
  vm_restore_dashboard: WRITE,
};
