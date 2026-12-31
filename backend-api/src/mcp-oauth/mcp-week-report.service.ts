import { ForbiddenException, HttpException, Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  AiArtifactWeekReportService,
  parseWeek,
  ReportedMetric,
} from '../ai-artifacts/ai-artifact-week-report.service';
import { externalAiMayReadReportedNumbers } from '../enterprise/company-time';
import { assertGradeAllows } from './grade';
import { McpOAuthPrincipal, McpOAuthService } from './mcp-oauth.service';
import { MCP_SCOPE_POLICY } from './scope-policy';

/** No admin has let external AIs read the reported numbers. */
export class ReportedNumbersOffException extends ForbiddenException {}

const WRITE = 'week-reports:write';
/** No metric is started after this, so that the answer arrives before a proxy gives up on the call (300 s). */
const START_WITHIN_MS = 120_000;

/** Weekly numbers for an MCP connection, through the service the screen uses. */
@Injectable()
export class McpWeekReportService {
  private readonly logger = new Logger(McpWeekReportService.name);

  constructor(
    private readonly db: DataSource,
    private readonly reports: AiArtifactWeekReportService,
    private readonly auth: McpOAuthService,
  ) {}

  /** One metric after another, each with its own outcome. No value is returned: reading has its own scope. */
  async report(
    principal: McpOAuthPrincipal,
    input: { id: string; week?: string; metrics: ReportedMetric[] },
  ) {
    await this.auth.runAuthorized(principal, manager =>
      assertGradeAllows(manager, principal, MCP_SCOPE_POLICY[WRITE].capability),
    );
    const week =
      input.week === undefined ? (await this.reports.weeks()).previous : parseWeek(input.week);
    const metrics: Awaited<ReturnType<typeof this.reportOne>>[] = [];
    const startUntil = Date.now() + START_WITHIN_MS;
    for (const metric of input.metrics) {
      if (Date.now() > startUntil) {
        metrics.push({
          ...metric,
          outcome: 'failed',
          reason: 'Not tried: the metrics before it took too long. Call again with only this one.',
        });
        continue;
      }
      // Once a number is kept, a refusal of the whole call would say that nothing changed.
      const isFirst = metrics.every(({ outcome }) => outcome === 'failed');
      metrics.push(await this.reportOne(principal, input.id, week, metric, isFirst));
    }
    return { id: input.id, week, metrics };
  }

  private async reportOne(
    principal: McpOAuthPrincipal,
    id: string,
    week: string,
    metric: ReportedMetric,
    refusesAll: boolean,
  ) {
    try {
      const { report, kept } = await this.reports.report(id, week, metric, this.actor(principal), {
        expectedOrganizationId: principal.organizationId,
        beforeAccess: async manager => {
          await this.auth.assertGrant(manager, principal, WRITE);
        },
      });
      return {
        ...metric,
        label: report.label,
        inProgress: report.inProgress,
        outcome: kept === 'this' ? 'reported' : 'newer_kept',
      };
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      // The connection or the artifact is gone, for every metric.
      if (refusesAll && (status === 401 || status === 404)) throw error;
      if (!(error instanceof HttpException))
        this.logger.error('week report failed', error instanceof Error ? error.stack : error);
      return {
        ...metric,
        outcome: 'failed',
        reason:
          error instanceof HttpException
            ? error.message
            : 'The number could not be read or saved right now.',
      };
    }
  }

  async read(principal: McpOAuthPrincipal, { id, week }: { id: string; week?: string }) {
    if (!(await externalAiMayReadReportedNumbers(this.db.manager)))
      throw new ReportedNumbersOffException();
    const { currentWeek, timeZone, timeZoneSet, reports, hidden } = await this.reports.list(
      id,
      this.actor(principal),
      { week, expectedOrganizationId: principal.organizationId },
    );
    return { id, currentWeek, timeZone, timeZoneSet, reports, hidden };
  }

  private actor({ actorId, authVersion }: McpOAuthPrincipal) {
    return { id: actorId, authVersion };
  }
}
