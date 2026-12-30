import { Controller, HttpException, Logger, Put, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response, raw } from 'express';
import { MAX_UPLOAD_MB, McpArtifactImageService } from './mcp-artifact-image.service';
import { McpPublicHttpGuard } from './mcp-oauth.http';

const readFile = raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` });

@Controller('mcp/artifact-images')
@UseGuards(McpPublicHttpGuard)
export class McpArtifactImageController {
  private readonly logger = new Logger(McpArtifactImageController.name);
  constructor(private readonly images: McpArtifactImageService) {}

  /** The answers are for an AI, so they are short, in English and say what to do next. */
  @Put()
  async upload(@Req() req: Request, @Res() res: Response) {
    try {
      const ticket = await this.images.open(req.headers.authorization);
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
    }
  }
}
