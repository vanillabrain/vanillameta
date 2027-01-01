# VanillaMeta feature map

| Feature | File | Prerequisite |
| --- | --- | --- |
| Authentication and session | [auth.md](auth.md) | none |
| Artifact hub | [artifacts-hub.md](artifacts-hub.md) | login |
| Studio dashboards | [studio.md](studio.md) | server DuckDB source; an organization only when `BOOTSTRAP_ADMIN_USER_ID` is set |
| Private reports | [reports.md](reports.md) | organization; a dashboard saved in Studio |
| Document connections | [documents.md](documents.md) | organization; Google/Microsoft/Sheets OAuth for live connect |
| Remote MCP collaboration | [mcp-collaboration.md](mcp-collaboration.md) | organization; a saved report; loopback MCP OAuth client configured |
| Public customer guide | [customer-guide.md](customer-guide.md) | published guide and matching checkout |

Not mapped yet, so a pass over this map says nothing about them: making and editing artifacts at `/ai-artifacts` by hand
or by the in-app AI, slides presentation, design boards and the file downloads (`frontend-web/src/pages/AiArtifacts/`),
file analysis, and the admin settings. The MCP side of artifacts is in `verify-vanillameta-mcp`.
