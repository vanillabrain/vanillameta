import { Body, Controller, Get, Header, Param, Put, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UserThrottle, UserThrottleGuard } from '../common/throttle/user-throttle.guard';
import { ReportActor } from '../reports/report-contract';
import { AiArtifactWeekReportService } from './ai-artifact-week-report.service';

type ArtifactRequest = { user: { accessKeyData: { id: number; authVersion?: number } } };

const actorOf = ({ user }: ArtifactRequest): ReportActor => ({
  id: user.accessKeyData.id,
  authVersion: user.accessKeyData.authVersion ?? 0,
});

/** One metric for each call, so that a slow company database fails one line of the report. */
@UseGuards(JwtAuthGuard, UserThrottleGuard)
@Controller('ai-artifacts/:id/week-reports')
export class AiArtifactWeekReportsController {
  constructor(private readonly reports: AiArtifactWeekReportService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Param('id') id: string, @Req() req: ArtifactRequest) {
    return this.reports.list(id, actorOf(req));
  }

  @Put(':week')
  @UserThrottle('entry')
  @Header('Cache-Control', 'no-store')
  report(
    @Param('id') id: string,
    @Param('week') week: string,
    @Body() body: unknown,
    @Req() req: ArtifactRequest,
  ) {
    return this.reports.report(id, week, body, actorOf(req));
  }
}
