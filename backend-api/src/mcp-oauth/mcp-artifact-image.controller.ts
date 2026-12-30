import { Controller, HttpException, Logger, Put, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response, raw } from 'express';
import { MAX_UPLOAD_MB, McpArtifactImageService } from './mcp-artifact-image.service';
import { McpPublicHttpGuard } from './mcp-oauth.http';

/** Each waiting file stays in memory until its turn to be made smaller. */
const MAX_AT_ONCE = 4;
// Without inflate: when a sender of a compressed body leaves, its read never ends and keeps its place.
const readFile = raw({ type: () => true, inflate: false, limit: `${MAX_UPLOAD_MB}mb` });

@Controller('mcp/artifact-images')
@UseGuards(McpPublicHttpGuard)
export class McpArtifactImageController {
  private readonly logger = new Logger(McpArtifactImageController.name);
  private receiving = 0;
  constructor(private readonly images: McpArtifactImageService) {}

  /** The answers are for an AI, so they are short, in English and say what to do next. */
  @Put()
  async upload(@Req() req: Request, @Res() res: Response) {
    let counted = false;
    try {
      const ticket = await this.images.open(req.headers.authorization);
      if (this.receiving >= MAX_AT_ONCE)
        throw new HttpException(
          'Other pictures are being received. Send this one again shortly.',
          429,
        );
      this.receiving += 1;
      counted = true;
      // Read only now, so a stranger cannot make the server take in a file.
      await new Promise<void>((resolve, reject) =>
        readFile(req, res, error => (error ? reject(error) : resolve())),
      );
      const file = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      return res.status(201).json(await this.images.keep(ticket, file));
    } catch (error) {
      const status =
        error instanceof HttpException
          ? error.getStatus()
          : Number((error as { status?: unknown }).status) || 500;
      if (status >= 500)
        this.logger.error('Image upload failed', error instanceof Error ? error.stack : `${error}`);
      const message =
        status >= 500
          ? 'The upload could not be completed right now. Try again shortly.'
          : status === 413
          ? `The file is larger than ${MAX_UPLOAD_MB} MB.`
          : (error as Error).message;
      return res.status(status).json({ error: message });
    } finally {
      if (counted) this.receiving -= 1;
    }
  }
}
