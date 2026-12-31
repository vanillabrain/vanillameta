import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { UserThrottle, UserThrottleGuard } from '../common/throttle/user-throttle.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { requestEpoch } from '../ai/ai-caller';
import { serveRun } from '../common/ndjson-stream';
import { imagesOf } from './ai-artifact-images';
import { AiArtifactSharingService } from './ai-artifact-sharing.service';
import { AiArtifactWriterService } from './ai-artifact-writer.service';
import { AiArtifactActor, AiArtifactsService } from './ai-artifacts.service';

type AiArtifactRequest = { user: { accessKeyData: { id: number; authVersion?: number } } };

function actorOf(request: AiArtifactRequest): AiArtifactActor {
  return { actorId: request.user.accessKeyData.id };
}

/** The request may be larger than this because of its images; what is typed may not. */
const MAX_CONTENT_BYTES = 1_000_000;

function typedContent(content: unknown): unknown {
  if (content !== undefined && Buffer.byteLength(JSON.stringify(content)) > MAX_CONTENT_BYTES)
    throw new PayloadTooLargeException();
  return content;
}

@UseGuards(JwtAuthGuard, UserThrottleGuard)
@Controller('ai-artifacts')
export class AiArtifactsController {
  constructor(
    private readonly artifacts: AiArtifactsService,
    private readonly sharing: AiArtifactSharingService,
    private readonly writer: AiArtifactWriterService,
  ) {}

  @Get()
  list(@Req() req: AiArtifactRequest) {
    return this.artifacts.list(actorOf(req));
  }

  // The fixed paths come before every ':id' route, or ':id' would take them.
  @Get('shared')
  shared(@Req() req: AiArtifactRequest) {
    return this.sharing.shared(actorOf(req).actorId);
  }

  @Get('admin/shares')
  adminShares(@Req() req: AiArtifactRequest, @Query('offset') offset?: string) {
    return this.sharing.adminShares(actorOf(req).actorId, offset);
  }

  @Get('admin/links')
  adminLinks(@Req() req: AiArtifactRequest, @Query('offset') offset?: string) {
    return this.sharing.adminLinks(actorOf(req).actorId, offset);
  }

  @Get(':id')
  get(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.sharing.view(actorOf(req).actorId, id);
  }

  @Get(':id/versions')
  versions(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.sharing.versions(actorOf(req).actorId, id);
  }

  @Get(':id/versions/:revision')
  version(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('revision') revision: string,
  ) {
    return this.sharing.version(actorOf(req).actorId, id, revision);
  }

  @Post()
  create(
    @Req() req: AiArtifactRequest,
    @Body() body: { kind?: unknown; title?: unknown; content?: unknown; images?: unknown },
  ) {
    return this.artifacts.createOwn(actorOf(req), {
      kind: body?.kind,
      title: body?.title,
      content: typedContent(body?.content),
      images: imagesOf(body?.images),
    });
  }

  /**
   * The model picks the kind and the title. Saved only when the answer is a valid artifact. Asked for
   * `application/x-ndjson`, it also sends the answer while it is written.
   */
  @UserThrottle('ai')
  @Post('ai')
  createByAi(
    @Req() req: AiArtifactRequest,
    @Body()
    body: {
      instruction?: unknown;
      modelId?: unknown;
      files?: unknown;
      metricSource?: unknown;
      images?: unknown;
    },
    @Res({ passthrough: true }) res?,
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return serveRun(req, res, (signal, onDraft) =>
      this.writer.create(
        actor,
        body?.instruction,
        { signal, onDraft },
        body?.modelId,
        body?.files,
        body?.metricSource,
        body?.images,
      ),
    );
  }

  @UserThrottle('ai')
  @Post(':id/ai')
  editByAi(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Body()
    body: {
      instruction?: unknown;
      expectedRevision?: unknown;
      modelId?: unknown;
      files?: unknown;
      selected?: unknown;
      board?: unknown;
      metricSource?: unknown;
      images?: unknown;
    },
    @Res({ passthrough: true }) res?,
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return serveRun(req, res, (signal, onDraft) =>
      this.writer.edit(
        actor,
        id,
        body?.expectedRevision,
        body?.instruction,
        { signal, onDraft },
        body?.modelId,
        body?.files,
        body?.selected,
        body?.metricSource,
        body?.images,
        body?.board,
      ),
    );
  }

  /** The signed-in person's own requests to the AI about this artifact, and nobody else's. */
  @Get(':id/ai')
  @Header('Cache-Control', 'no-store')
  turns(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.writer.turns(actorOf(req).actorId, id);
  }

  @Post(':id/ai/:turnId/undo')
  undo(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('turnId') turnId: string,
    @Body() body: { expectedRevision?: unknown },
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return this.writer.undo(actor, id, Number(turnId), body?.expectedRevision);
  }

  @Put(':id')
  update(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Body()
    body: {
      expectedRevision?: unknown;
      title?: unknown;
      content?: unknown;
      images?: unknown;
      continues?: unknown;
    },
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return this.writer.save(actor, {
      id,
      expectedRevision: body?.expectedRevision,
      title: body?.title,
      content: typedContent(body?.content),
      images: imagesOf(body?.images),
      continues: body?.continues === true,
    });
  }

  @Post(':id/versions/:revision/restore')
  restore(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('revision') revision: string,
    @Body() body: { expectedRevision?: unknown },
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return this.writer.restore(actor, {
      id,
      revision: Number(revision),
      expectedRevision: body?.expectedRevision,
    });
  }

  /** Earlier versions for a colleague with edit rights: only those saved after their share began. */
  @Get('shared/:id/versions')
  sharedVersions(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.sharing.sharedVersions(actorOf(req).actorId, id);
  }

  @Get('shared/:id/versions/:revision')
  sharedVersion(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('revision') revision: string,
  ) {
    return this.sharing.sharedVersion(actorOf(req).actorId, id, revision);
  }

  @Post('shared/:id/versions/:revision/restore')
  restoreShared(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('revision') revision: string,
    @Body() body: { expectedRevision?: unknown },
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return this.writer.restoreShared(actor, {
      id,
      revision: Number(revision),
      expectedRevision: body?.expectedRevision,
    });
  }

  /** A copy that belongs to the reader. */
  @Post(':id/copy')
  copy(@Req() req: AiArtifactRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.writer.copy({ actorId: actorOf(req).actorId, epoch: requestEpoch(req) }, id);
  }

  /** The page of a colleague failed on the reader's screen. */
  @Post(':id/failed')
  @HttpCode(204)
  reportFailure(@Req() req: AiArtifactRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.sharing.reportFailure(actorOf(req).actorId, id, body);
  }

  /** Whether people who may only view it can copy it. */
  @Put(':id/copyable')
  setCopyable(@Req() req: AiArtifactRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.sharing.setCopyable(actorOf(req).actorId, id, body);
  }

  @Get(':id/shares')
  shares(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.sharing.shares(actorOf(req).actorId, id);
  }

  @Get(':id/peers')
  peers(@Req() req: AiArtifactRequest, @Param('id') id: string, @Query() query: unknown) {
    return this.sharing.peers(actorOf(req).actorId, id, query);
  }

  @Post(':id/shares')
  share(@Req() req: AiArtifactRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.sharing.share(actorOf(req).actorId, id, body);
  }

  @Delete(':id/shares/:recipientId')
  revokeShare(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Param('recipientId') recipientId: string,
  ) {
    return this.sharing.revoke(actorOf(req).actorId, id, recipientId);
  }

  @Post(':id/link')
  createLink(@Req() req: AiArtifactRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.sharing.createLink(
      actorOf(req).actorId,
      req.user.accessKeyData.authVersion ?? 0,
      id,
      body,
    );
  }

  @Post(':id/link/publish')
  publishLink(@Req() req: AiArtifactRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.sharing.publishLink(
      actorOf(req).actorId,
      req.user.accessKeyData.authVersion ?? 0,
      id,
      body,
    );
  }

  @Delete(':id/link')
  revokeLink(@Req() req: AiArtifactRequest, @Param('id') id: string) {
    return this.sharing.revokeLink(actorOf(req).actorId, id);
  }

  @Delete(':id')
  remove(
    @Req() req: AiArtifactRequest,
    @Param('id') id: string,
    @Query('revision') revision?: string,
  ) {
    const actor = { actorId: actorOf(req).actorId, epoch: requestEpoch(req) };
    return this.writer.delete(actor, { id, expectedRevision: Number(revision) });
  }
}

/** The public link read. No account: the token in the header is the only credential. */
@Controller('ai-artifact-link')
export class AiArtifactLinkController {
  constructor(private readonly sharing: AiArtifactSharingService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  read(@Headers('x-artifact-link-token') token?: string) {
    return this.sharing.readLink(token);
  }
}
