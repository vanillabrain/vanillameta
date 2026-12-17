import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  AiArtifactCommentService,
  ArtifactCommentOptions,
} from '../ai-artifacts/ai-artifact-comment.service';
import { AiArtifactSharingService } from '../ai-artifacts/ai-artifact-sharing.service';
import { isCommentConflict } from '../reports/report-comment-contract';
import { McpScope } from './config';
import { assertGradeAllows } from './grade';
import { McpOAuthPrincipal, McpOAuthService } from './mcp-oauth.service';
import { MCP_SCOPE_POLICY } from './scope-policy';

/** A page of threads, so a result with its wrapper stays under the MCP result limit. */
const COMMENT_PAGE_BYTES = 192 * 1024;

/**
 * AI artifacts between teammates, for an MCP connection. The caller's own artifacts stay with
 * AiArtifactsService, which the artifacts:read and artifacts:write tools use.
 */
@Injectable()
export class McpArtifactService {
  constructor(
    private readonly sharing: AiArtifactSharingService,
    private readonly comments: AiArtifactCommentService,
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

  private actor(principal: McpOAuthPrincipal) {
    return { id: principal.actorId, authVersion: principal.authVersion };
  }

  /** The comment service opens the transaction; the grant and grade are checked first inside it. */
  private commentWrite(principal: McpOAuthPrincipal): ArtifactCommentOptions {
    const scopes: McpScope[] = ['artifacts:read-shared', 'comments:write'];
    return {
      beforeAccess: async manager => {
        await this.auth.assertGrant(manager, principal, scopes);
        for (const scope of scopes)
          await assertGradeAllows(manager, principal, MCP_SCOPE_POLICY[scope].capability);
      },
      ai: { grantId: principal.grantId, clientName: principal.clientName },
      expectedOrganizationId: principal.organizationId,
    };
  }

  async threads(principal: McpOAuthPrincipal, id: string, threadOffset: number) {
    const { revision, threads } = await this.comments.list(id, this.actor(principal), {
      expectedOrganizationId: principal.organizationId,
    });
    const page: typeof threads = [];
    let bytes = 0;
    for (const thread of threads.slice(threadOffset)) {
      bytes += Buffer.byteLength(JSON.stringify(thread));
      if (page.length && bytes > COMMENT_PAGE_BYTES) break;
      page.push(thread);
    }
    const next = threadOffset + page.length;
    return {
      id,
      revision,
      threadOffset,
      totalThreads: threads.length,
      nextThreadOffset: next < threads.length ? next : null,
      threads: page,
    };
  }

  addComment(
    principal: McpOAuthPrincipal,
    { id, ...input }: { id: string; revision: number; body: string; requestId: string },
  ) {
    return this.comments.createThread(
      id,
      input,
      this.actor(principal),
      this.commentWrite(principal),
    );
  }

  reply(
    principal: McpOAuthPrincipal,
    { id, threadId, ...input }: { id: string; threadId: string; body: string; requestId: string },
  ) {
    return this.comments.reply(
      id,
      threadId,
      input,
      this.actor(principal),
      this.commentWrite(principal),
    );
  }
}
