import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { AiArtifactSharingService } from '../ai-artifacts/ai-artifact-sharing.service';
import { isCommentConflict } from '../reports/report-comment-contract';
import { McpScope } from './config';
import { assertGradeAllows } from './grade';
import { McpOAuthPrincipal, McpOAuthService } from './mcp-oauth.service';
import { MCP_SCOPE_POLICY } from './scope-policy';

/**
 * AI artifacts between teammates, for an MCP connection. The caller's own artifacts stay with
 * AiArtifactsService, which the artifacts:read and artifacts:write tools use.
 */
@Injectable()
export class McpArtifactService {
  constructor(
    private readonly sharing: AiArtifactSharingService,
    private readonly auth: McpOAuthService,
  ) {}

  /**
   * The grant and its actor stay locked for the whole write; the grade is read under that lock.
   * A lost race with another write is reported as one, not as a refusal.
   */
  private async write<T>(
    principal: McpOAuthPrincipal,
    scope: McpScope,
    run: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.auth.runAuthorized(principal, async manager => {
        await assertGradeAllows(manager, principal, MCP_SCOPE_POLICY[scope].capability);
        return run(manager);
      });
    } catch (error) {
      if (isCommentConflict(error))
        throw new ConflictException('Another change happened at the same moment.');
      throw error;
    }
  }

  listShared(principal: McpOAuthPrincipal) {
    return this.sharing.shared(principal.actorId, principal.organizationId);
  }

  getShared(principal: McpOAuthPrincipal, id: string) {
    return this.sharing.sharedOne(principal.actorId, principal.organizationId, id);
  }

  /** Owner only: who has the artifact, and teammates it may be shared with, by login ID. */
  async shares(principal: McpOAuthPrincipal, id: string, query: string) {
    const { actorId, organizationId } = principal;
    const artifact = await this.sharing.ownedHead(actorId, organizationId, id);
    const { items } = await this.sharing.shares(actorId, id);
    const peers = await this.sharing.peers(actorId, id, { q: query });
    return {
      ...artifact,
      recipients: items.map(({ userId, team, status }) => ({ userId, team, status })),
      candidates: peers.items.map(({ userId, team }) => ({ userId, team })),
      moreCandidates: peers.nextCursor !== null,
    };
  }

  async share(
    principal: McpOAuthPrincipal,
    input: { id: string; recipientUserIds: string[]; expectedRevision: number },
  ) {
    if (new Set(input.recipientUserIds).size !== input.recipientUserIds.length)
      throw new BadRequestException('recipientUserIds must not repeat a login ID.');
    return this.write(principal, 'artifacts:share', manager =>
      this.sharing.shareByLogin(manager, principal.actorId, principal.organizationId, input),
    );
  }
}
