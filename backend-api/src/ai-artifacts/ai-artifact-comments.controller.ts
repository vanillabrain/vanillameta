import { Body, Controller, Get, Header, Param, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ReportActor } from '../reports/report-contract';
import { AiArtifactCommentService } from './ai-artifact-comment.service';

type ArtifactRequest = { user: { accessKeyData: ReportActor } };

/** Comments on an AI artifact, for its owner and the people it is shared with. */
@UseGuards(JwtAuthGuard)
@Controller('ai-artifacts')
export class AiArtifactCommentsController {
  constructor(private readonly comments: AiArtifactCommentService) {}

  @Get(':id/comments')
  @Header('Cache-Control', 'no-store')
  list(@Param('id') id: string, @Req() req: ArtifactRequest) {
    return this.comments.list(id, req.user.accessKeyData);
  }

  @Post(':id/comments')
  @Header('Cache-Control', 'no-store')
  createThread(@Param('id') id: string, @Body() body: unknown, @Req() req: ArtifactRequest) {
    return this.comments.createThread(id, body, req.user.accessKeyData);
  }

  @Post(':id/comments/:threadId/replies')
  @Header('Cache-Control', 'no-store')
  reply(
    @Param('id') id: string,
    @Param('threadId') threadId: string,
    @Body() body: unknown,
    @Req() req: ArtifactRequest,
  ) {
    return this.comments.reply(id, threadId, body, req.user.accessKeyData);
  }

  @Post(':id/comments/:threadId/status')
  @Header('Cache-Control', 'no-store')
  setStatus(
    @Param('id') id: string,
    @Param('threadId') threadId: string,
    @Body() body: unknown,
    @Req() req: ArtifactRequest,
  ) {
    return this.comments.setThreadStatus(id, threadId, body, req.user.accessKeyData);
  }
}
