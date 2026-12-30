import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { UserThrottle, UserThrottleGuard } from '../common/throttle/user-throttle.guard';
import { ReportActor } from '../reports/report-contract';
import { AiArtifactEntryService } from './ai-artifact-entry.service';

type ArtifactRequest = { user: { accessKeyData: ReportActor } };

/**
 * What people save through an html artifact. The page chooses the names of lists and keys, so they travel in the
 * body: an address ends up in access logs.
 */
@UseGuards(JwtAuthGuard, UserThrottleGuard)
@Controller('ai-artifacts/:id/entries')
export class AiArtifactEntriesController {
  constructor(private readonly entries: AiArtifactEntryService) {}

  @Post('read')
  @HttpCode(200)
  @UserThrottle('entry')
  @Header('Cache-Control', 'no-store')
  list(@Param('id') id: string, @Body() body: unknown, @Req() req: ArtifactRequest) {
    return this.entries.list(id, body, req.user.accessKeyData);
  }

  @Put()
  @UserThrottle('entry')
  save(@Param('id') id: string, @Body() body: unknown, @Req() req: ArtifactRequest) {
    return this.entries.save(id, body, req.user.accessKeyData);
  }

  @Post('remove')
  @HttpCode(200)
  @UserThrottle('entry')
  remove(@Param('id') id: string, @Body() body: unknown, @Req() req: ArtifactRequest) {
    return this.entries.remove(id, body, req.user.accessKeyData);
  }

  @Delete()
  clear(@Param('id') id: string, @Req() req: ArtifactRequest) {
    return this.entries.clear(id, req.user.accessKeyData);
  }
}
