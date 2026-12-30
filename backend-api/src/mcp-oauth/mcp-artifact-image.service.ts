import {
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';
import { EntityManager } from 'typeorm';
import { z } from 'zod';
import { imagesOf } from '../ai-artifacts/ai-artifact-images';
import { AiArtifactsService } from '../ai-artifacts/ai-artifacts.service';
import { shrunkImage } from '../ai-artifacts/shrunk-image';
import { readMcpConfig } from './config';
import { assertGradeAllows } from './grade';
import { McpOAuthPrincipal, McpOAuthService } from './mcp-oauth.service';
import { MCP_SCOPE_POLICY } from './scope-policy';

const SCOPE = 'artifacts:images';
const TICKET_MINUTES = 10;
export const MAX_UPLOAD_MB = 15;

const ticketSchema = z
  .object({ grantId: z.string(), artifactId: z.string(), until: z.number() })
  .strict();
type Ticket = z.infer<typeof ticketSchema>;

function sign(payload: string): Buffer {
  const key = process.env.CONFIG_SECRET_KEY;
  if (!key) throw new ServiceUnavailableException('Uploads are not available.');
  return createHmac('sha256', key).update(`mcp-artifact-image-v1.${payload}`).digest();
}

/**
 * Pictures from a connected AI. A tool call would need the whole file written out as text, so the AI gets a
 * ticket for one artifact and sends the file itself. The ticket stands for the connection: whatever ends the
 * connection, or takes the artifact or the grade away, ends the ticket too.
 */
@Injectable()
export class McpArtifactImageService {
  constructor(
    private readonly auth: McpOAuthService,
    private readonly artifacts: AiArtifactsService,
  ) {}

  async ticket(principal: McpOAuthPrincipal, artifactId: string) {
    await this.auth.runAuthorized(principal, manager => this.check(manager, principal, artifactId));
    const until = Date.now() + TICKET_MINUTES * 60_000;
    const ticket: Ticket = { grantId: principal.grantId, artifactId, until };
    const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url');
    const uploadUrl = `${readMcpConfig().apiBase}/mcp/artifact-images`;
    const authorization = `Upload ${payload}.${sign(payload).toString('base64url')}`;
    return {
      uploadUrl,
      authorization,
      expiresAt: new Date(until).toISOString(),
      command: `curl -sS -T ./picture.png -H 'Authorization: ${authorization}' ${uploadUrl}`,
    };
  }

  /** Who may send a file with this ticket, asked before the file is read. */
  async open(authorization: string | undefined): Promise<Ticket> {
    const [, payload, signature] =
      /^Upload ([\w-]{1,1000})\.([\w-]{43})$/.exec(authorization ?? '') ?? [];
    if (!payload || !timingSafeEqual(sign(payload), Buffer.from(signature, 'base64url')))
      throw new UnauthorizedException('The upload ticket is not valid.');
    const ticket = ticketSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
    if (ticket.until <= Date.now())
      throw new UnauthorizedException('The upload ticket has expired. Ask for a new one.');
    await this.auth.runForGrant(ticket.grantId, (manager, principal) =>
      this.check(manager, principal, ticket.artifactId),
    );
    return ticket;
  }

  async keep({ grantId, artifactId }: Ticket, file: Buffer): Promise<{ address: string }> {
    const data = (await shrunkImage(file)).toString('base64');
    const [image] = imagesOf([{ name: 'picture', data }]);
    await this.auth.runForGrant(grantId, async (manager, principal) => {
      await this.check(manager, principal, artifactId);
      await this.artifacts.addImage({ actorId: principal.actorId }, artifactId, image, manager);
    });
    return { address: `vm-image:${image.id}` };
  }

  private async check(manager: EntityManager, principal: McpOAuthPrincipal, artifactId: string) {
    if (!principal.scopes.includes(SCOPE)) throw new ForbiddenException();
    await assertGradeAllows(manager, principal, MCP_SCOPE_POLICY[SCOPE].capability);
    await this.artifacts.assertShowsImages({ actorId: principal.actorId }, artifactId, manager);
  }
}
