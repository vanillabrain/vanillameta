import { All, Controller, Get, Header, Logger, Module, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { McpOAuthService } from './mcp-oauth.service';
import { advertisedScopes, mcpAuthorizationMetadata, readMcpConfig } from './config';
import { McpReadService } from './mcp-read.service';
import { McpReportService } from './mcp-report.service';
import { McpArtifactService } from './mcp-artifact.service';
import { McpWeekReportService } from './mcp-week-report.service';
import { McpArtifactImageController } from './mcp-artifact-image.controller';
import { McpArtifactImageService } from './mcp-artifact-image.service';
import { McpDashboardService } from './mcp-dashboard.service';
import { buildMcpServer } from './mcp-server';
import { McpOAuthModule } from './mcp-oauth.module';
import { BiModule } from '../bi/bi.module';
import { DocumentsModule } from '../documents/documents.module';
import { ReportsModule } from '../reports/reports.module';
import { StudioModule } from '../dashboard-studio/studio.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { AiArtifactsModule } from '../ai-artifacts/ai-artifacts.module';
import { AiArtifactsService } from '../ai-artifacts/ai-artifacts.service';

export function authorizationMetadata() {
  const c = readMcpConfig();
  return c ? mcpAuthorizationMetadata(c) : null;
}
@Controller('.well-known')
export class McpMetadataController {
  @Get('oauth-authorization-server/v1/mcp-oauth')
  @Header('Cache-Control', 'no-store')
  authorization(@Res() res: Response) {
    const value = authorizationMetadata();
    return res.status(value ? 200 : 503).json(value ?? { error: 'temporarily_unavailable' });
  }
  @Get('oauth-protected-resource/v1/mcp') @Header('Cache-Control', 'no-store') resource(
    @Res() res: Response,
  ) {
    const c = readMcpConfig();
    return res.status(c ? 200 : 503).json(
      c
        ? {
            resource: c.resource,
            authorization_servers: [c.issuer],
            scopes_supported: advertisedScopes(c),
            bearer_methods_supported: ['header'],
          }
        : { error: 'temporarily_unavailable' },
    );
  }
}

/** The page `mcp-view` builds. Read from the working directory the server is started in. */
export function loadArtifactView(path = resolve(process.cwd(), 'dist/mcp-view/artifact.html')) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    new Logger('McpController').warn(`No MCP Apps page at ${path}; tools offer none.`);
    return undefined;
  }
}

@Controller('mcp')
export class McpController {
  private readonly artifactView = loadArtifactView();
  constructor(
    private readonly auth: McpOAuthService,
    private readonly read: McpReadService,
    private readonly reports: McpReportService,
    private readonly dashboards: McpDashboardService,
    private readonly artifacts: AiArtifactsService,
    private readonly teamArtifacts: McpArtifactService,
    private readonly artifactImages: McpArtifactImageService,
    private readonly weekReports: McpWeekReportService,
  ) {}
  @All() async handle(@Req() req: Request, @Res() res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const c = readMcpConfig();
    if (!c) return res.status(503).json({ error: 'temporarily_unavailable' });
    if (
      req.headers.host !== new URL(c.apiBase).host ||
      (req.headers.origin && req.headers.origin !== new URL(c.webBase).origin)
    )
      return res.status(403).json({ error: 'access_denied' });
    let principal: Awaited<ReturnType<McpOAuthService['authenticateBearer']>>;
    try {
      principal = await this.auth.authenticateBearer(req.headers.authorization ?? '');
    } catch {
      res.setHeader(
        'WWW-Authenticate',
        `Bearer resource_metadata="${
          new URL(c.apiBase).origin
        }/.well-known/oauth-protected-resource/v1/mcp"`,
      );
      return res.status(401).json({ error: 'invalid_token' });
    }
    const server = buildMcpServer(principal, {
      auth: this.auth,
      read: this.read,
      reports: this.reports,
      dashboards: this.dashboards,
      artifacts: this.artifacts,
      teamArtifacts: this.teamArtifacts,
      artifactImages: this.artifactImages,
      weekReports: this.weekReports,
      webBase: c.webBase,
      artifactView: this.artifactView,
    });
    const transport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } finally {
      await server.close();
    }
  }
}

/**
 * Report services come from ReportsModule, whose ReportsService holds the server AI provider. No MCP
 * tool reaches it: McpReportService uses only ReportSharingService and ReportCommentService, which
 * never call ReportsService.suggest (mcp-server.spec checks the provider is never called). The
 * dashboard tools use StudioService, StudioCreationService (only its spec-based methods, never the
 * model-based ones) and DashboardDeletionService; the dashboard comment tools use DashboardCommentService and read stored
 * structure without running widget SQL. The artifact tools use AiArtifactsService, which writes only the
 * caller's own AI artifacts, and McpArtifactService for what teammates share. These are the instances people's saves use, so a
 * connection and a person queue behind the same write queue; do not provide them again here.
 */
@Module({
  imports: [
    McpOAuthModule,
    BiModule,
    DocumentsModule,
    ReportsModule,
    StudioModule,
    DashboardModule,
    AiArtifactsModule,
  ],
  controllers: [McpArtifactImageController, McpController, McpMetadataController],
  providers: [
    McpReadService,
    McpReportService,
    McpDashboardService,
    McpArtifactService,
    McpArtifactImageService,
    McpWeekReportService,
  ],
})
export class McpRemoteModule {}
