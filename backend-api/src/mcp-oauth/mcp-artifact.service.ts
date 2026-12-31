import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { ArtifactCommentWrite } from '../ai-artifacts/ai-artifact-comment-contract';
import {
  AiArtifactCommentService,
  ArtifactCommentOptions,
} from '../ai-artifacts/ai-artifact-comment.service';
import { copyArtifact } from '../ai-artifacts/ai-artifact-copy';
import { AiArtifactSharingService } from '../ai-artifacts/ai-artifact-sharing.service';
import { isCommentConflict } from '../reports/report-comment-contract';
import { McpScope } from './config';
import { assertGradeAllows } from './grade';
import { McpOAuthPrincipal, McpOAuthService } from './mcp-oauth.service';
import { MCP_SCOPE_POLICY } from './scope-policy';

/** A page of threads, so a result with its wrapper stays under the MCP result limit. */
const COMMENT_PAGE_BYTES = 192 * 1024;
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

type Thread = Awaited<ReturnType<AiArtifactCommentService['list']>>['threads'][number];

/** A thread longer than a page keeps the comment that started it and the latest ones that fit. */
function fitted(thread: Thread): Thread & { omittedComments?: number } {
  let left = COMMENT_PAGE_BYTES - jsonBytes(thread);
  if (left >= 0) return thread;
  const [first, ...replies] = thread.comments;
  let omittedComments = 0;
  while (left < 0 && omittedComments < replies.length) {
    left += jsonBytes(replies[omittedComments]) + 1;
    omittedComments++;
  }
  return { ...thread, comments: [first, ...replies.slice(omittedComments)], omittedComments };
}

/** Ids only: returning a long conversation could fail the result after the write was saved. */
const written = ({ replayed, operation, resultId, thread }: ArtifactCommentWrite) => ({
  replayed,
  operation,
  resultId,
  threadId: thread.id,
});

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
    const { items, link, readsMetrics } = await this.sharing.shares(actorId, id);
    const peers = await this.sharing.peers(actorId, id, { q: query });
    return {
      ...artifact,
      readsMetrics,
      recipients: items.map(({ userId, team, status, permission, metrics }) => ({
        userId,
        team,
        status,
        permission,
        ...(metrics === undefined ? {} : { metrics }),
      })),
      publicLink: link
        ? { status: link.status, expiresAt: link.expiresAt, revision: link.revision }
        : null,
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
    const { artifact, recipients } = await this.write(principal, 'artifacts:share', manager =>
      this.sharing.shareByLogin(
        manager,
        { id: principal.actorId, kind: 'ai', clientName: principal.clientName },
        principal.organizationId,
        input,
      ),
    );
    const reach = await this.sharing.metricReach(
      artifact,
      recipients.map(({ recipientId }) => recipientId),
    );
    return {
      id: artifact.id,
      title: artifact.title,
      revision: artifact.revision,
      recipients: recipients.map(({ recipientId, userId, outcome }) => ({
        userId,
        outcome,
        ...(reach ? { metrics: reach.get(recipientId).metrics } : {}),
      })),
    };
  }

  /** The copy belongs to the account of the connection. `organizationId` limits which shared ones it reaches. */
  async copy(principal: McpOAuthPrincipal, id: string) {
    const { actorId, clientName, organizationId } = principal;
    const copy = await this.write(principal, 'artifacts:copy', manager =>
      copyArtifact(manager, { id: actorId, kind: 'ai', clientName }, { id, organizationId }),
    );
    return { id: copy.id, kind: copy.kind, title: copy.title, revision: copy.revision };
  }

  private actor(principal: McpOAuthPrincipal) {
    return { id: principal.actorId, authVersion: principal.authVersion };
  }

  /** The comment service opens the transaction; the grant and grade are checked first inside it. */
  private commentWrite(
    principal: McpOAuthPrincipal,
    scopes: McpScope[] = ['artifacts:read-shared', 'comments:write'],
  ): ArtifactCommentOptions {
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
    const page: ReturnType<typeof fitted>[] = [];
    let bytes = 0;
    for (const raw of threads.slice(threadOffset)) {
      const thread = fitted(raw);
      bytes += jsonBytes(thread);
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

  async addComment(
    principal: McpOAuthPrincipal,
    {
      id,
      anchor,
      ...input
    }: {
      id: string;
      revision: number;
      body: string;
      requestId: string;
      anchor?: { quote: string; prefix?: string; suffix?: string };
    },
  ) {
    return written(
      await this.comments.createThread(
        id,
        anchor ? { ...input, anchor: { kind: 'quote', ...anchor } } : input,
        this.actor(principal),
        this.commentWrite(principal),
      ),
    );
  }

  async resolve(
    principal: McpOAuthPrincipal,
    {
      id,
      threadId,
      ...input
    }: {
      id: string;
      threadId: string;
      status: 'open' | 'resolved';
      expectedStatusVersion: number;
      requestId: string;
    },
  ) {
    return written(
      await this.comments.setThreadStatus(
        id,
        threadId,
        input,
        this.actor(principal),
        this.commentWrite(principal, ['artifacts:read-shared', 'comments:resolve']),
      ),
    );
  }

  async reply(
    principal: McpOAuthPrincipal,
    { id, threadId, ...input }: { id: string; threadId: string; body: string; requestId: string },
  ) {
    return written(
      await this.comments.reply(
        id,
        threadId,
        input,
        this.actor(principal),
        this.commentWrite(principal),
      ),
    );
  }
}
