import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import { EntityManager, IsNull, LessThanOrEqual, Repository } from 'typeorm';
import { z } from 'zod';
import { metadataTransaction } from '../common/metadata-work';
import { sourceWriteTransaction } from '../database/source-write-lock';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import {
  AI_ARTIFACT_COMMENT_KIND,
  deleteArtifactComments,
} from '../reports/artifact-comment-cleanup';
import { editableArtifact, editShareStart, holdPublished } from './ai-artifact-access';
import { carryComments } from './ai-artifact-comment-places';
import { AiArtifactLink } from './ai-artifact-link.entity';
import { AiArtifactEntry } from './ai-artifact-entry.entity';
import { AiArtifactImage } from './ai-artifact-image.entity';
import { SentImage, addImage, keepImages, shownImage } from './ai-artifact-images';
import { AiArtifactShare } from './ai-artifact-share.entity';
import { AiArtifactTurn } from './ai-artifact-turn.entity';
import { AiArtifactVersion } from './ai-artifact-version.entity';
import { deleteWeekReports } from './ai-artifact-week-report.entity';
import { recordArtifactEvent } from './ai-artifact-week.entity';
import {
  AI_ARTIFACT_KINDS,
  AiArtifactKind,
  KIND_FACTS,
  listed,
  NAMED_KINDS,
} from './ai-artifact-kinds';
import { AiArtifact } from './ai-artifact.entity';
import {
  BoardChanges,
  boardChanges,
  BoardEdit,
  DesignEditError,
  editBoards,
  problemsText,
  readDesign,
} from './design/design-boards';

export type AiArtifactActor = { actorId: number };
/**
 * Who may write: the owner (MCP, restore, the owner's screen), or the owner and anyone with edit rights
 * on an open share (the screen's PUT and the AI edit).
 */
export type AiArtifactWriteScope = 'owner' | 'editor';

/** How many replaced revisions each artifact keeps; older ones are dropped. */
export const MAX_VERSIONS = 100;

const htmlContent = z.object({ html: z.string().min(1).max(200_000) }).strict();
/** One <style> for the whole deck, then one <section> a slide. The web app draws and edits it (slides/deck.ts). */
const slidesContent = z
  .object({ html: z.string().min(1).max(200_000) })
  .strict()
  .refine(
    ({ html }) => {
      // What stands in a comment or in the rules is no slide.
      const drawn = html.replace(/<!--[\s\S]*?(-->|$)|<style[\s>][\s\S]*?(<\/style>|$)/gi, '');
      // Two steps: one expression for both would take seconds on a long text that never closes.
      const from = drawn.search(/<section[\s>]/i);
      return from >= 0 && /<\/section>/i.test(drawn.slice(from));
    },
    { message: 'slides need at least one <section>' },
  );
/** Boards side by side, each a <section> of its own size. The reasons go back to the AI that wrote it. */
const designContent = z
  .object({ html: z.string() })
  .strict()
  .superRefine(({ html }, context) => {
    const { problems } = readDesign(html);
    if (problems.length)
      context.addIssue({ code: z.ZodIssueCode.custom, message: problemsText(problems) });
  });
// A document is saved while it is written, and it starts empty.
const documentContent = z.object({ markdown: z.string().max(200_000) }).strict();
const cell = z.union([z.string().max(10_000), z.number().finite(), z.boolean(), z.null()]);
const sheetContent = z
  .object({
    columns: z.array(z.string().min(1).max(200)).min(1).max(40),
    rows: z.array(z.array(cell).max(40)).max(1_000),
  })
  .strict()
  .refine(value => value.rows.every(row => row.length === value.columns.length), {
    message: 'each row must have the same number of cells as columns',
  });
const chartSeries = z
  .object({
    name: z.string().min(1).max(100),
    data: z.array(z.number().finite()).min(1).max(1_000),
  })
  .strict();
const chartContent = z
  .object({
    chartType: z.enum(['bar', 'line', 'area', 'pie']),
    labels: z.array(z.string().max(200)).min(1).max(1_000),
    series: z.array(chartSeries).min(1).max(8),
  })
  .strict()
  .refine(value => value.series.every(series => series.data.length === value.labels.length), {
    message: 'each series must have one value per label',
  })
  .refine(
    value =>
      value.chartType !== 'pie' ||
      (value.series.length === 1 &&
        value.series[0].data.every(item => item >= 0) &&
        value.series[0].data.some(item => item > 0)),
    { message: 'a pie chart needs exactly one series, with no negative value and a total above 0' },
  );

export const aiArtifactContentSchemas: Record<AiArtifactKind, z.ZodTypeAny> = {
  html: htmlContent,
  document: documentContent,
  sheet: sheetContent,
  chart: chartContent,
  slides: slidesContent,
  design: designContent,
};

const kindSchema = z.enum(AI_ARTIFACT_KINDS);
const titleSchema = z.string().trim().min(1).max(200);
const idSchema = z.string().uuid();
const revisionSchema = z.number().int().positive();

export type AiArtifactSummary = {
  id: string;
  kind: AiArtifactKind;
  title: string;
  revision: number;
  updatedAt: string;
  /** After an update of a design: what became of each board. */
  boards?: BoardChanges;
};

/** Whether the current revision failed on the screen of someone it is shared with. */
export const failedForOthers = (row: AiArtifact) => row.failedRevision === row.revision;

/**
 * Holds the artifact row until the transaction ends, so a share, a deletion or another write on it
 * happens before or after this one. Not on SQLite, which already runs one write at a time.
 */
export async function lockArtifact(manager: EntityManager, id: string) {
  if (manager.connection.options.type === 'sqlite') return;
  await manager.findOne(AiArtifact, {
    select: { id: true },
    where: { id },
    lock: { mode: 'pessimistic_write' },
  });
}

function parse<T>(schema: z.ZodType<T>, value: unknown, message: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new BadRequestException(
      `${message}: ${result.error.issues[0]?.message ?? 'invalid input'}`,
    );
  }
  return result.data;
}

/** The content with only some boards of a design sent, over what is saved now. */
function withBoards({ kind, content }: AiArtifact, edit: BoardEdit): Record<string, unknown> {
  if (kind !== 'design')
    throw new BadRequestException(`boards: only a design has boards, this is a ${kind}`);
  if (edit.put === undefined && !edit.remove?.length && !edit.order)
    throw new BadRequestException('boards: put, remove or order is needed');
  try {
    return { html: editBoards(String(content.html), edit) };
  } catch (error) {
    if (error instanceof DesignEditError) throw new BadRequestException(`boards: ${error.message}`);
    throw error;
  }
}

@Injectable()
export class AiArtifactsService {
  constructor(@InjectRepository(AiArtifact) private readonly repository: Repository<AiArtifact>) {}

  private repo(manager?: EntityManager): Repository<AiArtifact> {
    return manager ? manager.getRepository(AiArtifact) : this.repository;
  }

  summary(row: AiArtifact): AiArtifactSummary {
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      revision: row.revision,
      updatedAt: row.updatedAt,
    };
  }

  /** Made through an MCP connection, in the organization it was approved for. */
  create(
    actor: AiArtifactActor,
    organizationId: number | null,
    input: { kind: unknown; title: unknown; content: unknown },
    manager?: EntityManager,
  ) {
    return this.make(actor, organizationId, input, 'made_mcp', manager);
  }

  private async make(
    actor: AiArtifactActor,
    organizationId: number | null,
    input: { kind: unknown; title: unknown; content: unknown; images?: SentImage[] },
    event: 'made_app' | 'made_mcp',
    manager?: EntityManager,
  ): Promise<AiArtifactSummary> {
    if (!manager)
      return metadataTransaction(this.repository.manager, transaction =>
        this.make(actor, organizationId, input, event, transaction),
      );
    const kind = parse(kindSchema, input.kind, 'kind') as AiArtifactKind;
    const title = parse(titleSchema, input.title, 'title');
    const content = parse(aiArtifactContentSchemas[kind], input.content, `${kind} content`);
    const now = new Date().toISOString();
    const row: AiArtifact = {
      id: randomUUID(),
      ownerId: actor.actorId,
      organizationId,
      kind,
      title,
      content: content as Record<string, unknown>,
      revision: 1,
      updatedBy: actor.actorId,
      copyable: true,
      sourceTitle: null,
      sourceOwnerId: null,
      failedRevision: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await this.repo(manager).insert(row);
    await keepImages(manager, row.id, row.content, input.images);
    await recordArtifactEvent(manager, row.id, event);
    return this.summary(row);
  }

  /** Made on the screen: it belongs to the organization the account is in now, if any. */
  async createOwn(
    actor: AiArtifactActor,
    input: { kind: unknown; title: unknown; content: unknown; images?: SentImage[] },
    manager?: EntityManager,
  ) {
    const member = await (manager ?? this.repository.manager).findOneBy(EnterpriseMembership, {
      userId: actor.actorId,
    });
    return this.make(actor, member?.organizationId ?? null, input, 'made_app', manager);
  }

  /**
   * The row an edit may change, with its content: one read, so the content is never older than the share.
   * In a transaction the artifact stays as it is, and is not deleted, until the end.
   */
  async editable(
    actor: AiArtifactActor,
    rawId: string,
    manager?: EntityManager,
  ): Promise<AiArtifact> {
    const id = parse(idSchema, rawId, 'id');
    if (manager) await lockArtifact(manager, id);
    const row = await editableArtifact(manager ?? this.repository.manager, actor.actorId, id);
    if (!row) throw new NotFoundException();
    return row;
  }

  /** All of them, without their content: the library searches and sorts what it is given. */
  async list(actor: AiArtifactActor) {
    const rows = await this.repository.find({
      select: ['id', 'kind', 'title', 'revision', 'updatedAt'],
      where: { ownerId: actor.actorId, deletedAt: IsNull() },
      order: { updatedAt: 'DESC', id: 'ASC' },
    });
    return { items: rows.map(row => this.summary(row)) };
  }

  async get(actor: AiArtifactActor, id: string) {
    const artifactId = parse(idSchema, id, 'id');
    const row = await this.repository.findOneBy({
      id: artifactId,
      ownerId: actor.actorId,
      deletedAt: IsNull(),
    });
    if (!row) throw new NotFoundException();
    return {
      ...this.summary(row),
      content: row.content,
      ...(failedForOthers(row) ? { failedForOthers: true } : {}),
    };
  }

  /**
   * Replaces the title and/or content and keeps the replaced revision. The artifact row is locked first,
   * then the rule for `scope` is read, then the revision is compared; the UPDATE needs only the revision,
   * so a share revoked or downgraded before the lock was taken is seen here, never after the write.
   */
  async update(
    actor: AiArtifactActor,
    input: {
      id: unknown;
      expectedRevision: unknown;
      title?: unknown;
      content?: unknown;
      /** For a design, in place of `content`: only the boards that change. */
      boards?: BoardEdit;
      images?: SentImage[];
      /**
       * Goes on with the change that made `expectedRevision`: what this replaces is a step of the same work
       * and is not kept. Only over the person's own revision.
       */
      continues?: boolean;
    },
    manager?: EntityManager,
    scope: AiArtifactWriteScope = 'owner',
  ): Promise<AiArtifactSummary> {
    // The new revision and the one it replaces are written together or not at all.
    if (!manager)
      return sourceWriteTransaction(this.repository.manager, transaction =>
        this.update(actor, input, transaction, scope),
      );
    const id = parse(idSchema, input.id, 'id');
    const expectedRevision = parse(revisionSchema, input.expectedRevision, 'expectedRevision');
    await lockArtifact(manager, id);
    const current =
      scope === 'owner'
        ? await this.repo(manager).findOneBy({ id, ownerId: actor.actorId, deletedAt: IsNull() })
        : await editableArtifact(manager, actor.actorId, id);
    if (!current) throw new NotFoundException();
    if (current.revision !== expectedRevision) throw new ConflictException('revision mismatch');
    const title =
      input.title === undefined ? current.title : parse(titleSchema, input.title, 'title');
    if (input.boards && input.content !== undefined)
      throw new BadRequestException('send content or boards, not both');
    const sent = input.boards ? withBoards(current, input.boards) : input.content;
    const content =
      sent === undefined
        ? current.content
        : (parse(aiArtifactContentSchemas[current.kind], sent, `${current.kind} content`) as Record<
            string,
            unknown
          >);
    const updatedAt = new Date().toISOString();
    const revision = current.revision + 1;
    const result = await this.repo(manager)
      .createQueryBuilder()
      .update()
      .set({
        title,
        content,
        revision,
        updatedAt,
        updatedBy: actor.actorId,
        // A new title repairs nothing, and a screen that is still open does not report the same page again.
        ...(failedForOthers(current) && JSON.stringify(content) === JSON.stringify(current.content)
          ? { failedRevision: revision }
          : {}),
      })
      .where('id = :id AND revision = :revision AND "deletedAt" IS NULL', {
        id,
        revision: expectedRevision,
      })
      .execute();
    if (!result.affected) throw new ConflictException('revision mismatch');
    await keepImages(manager, id, content, input.images);
    if (KIND_FACTS[current.kind]?.commentsOnText)
      await carryComments(
        manager,
        id,
        String(current.content.markdown ?? ''),
        String(content.markdown ?? ''),
      );
    await holdPublished(manager, current);
    if (!input.continues || current.updatedBy !== actor.actorId)
      await this.keepReplaced(manager, current);
    return {
      ...this.summary({ ...current, title, content, revision, updatedAt }),
      ...(current.kind === 'design'
        ? { boards: boardChanges(String(current.content.html), String(content.html)) }
        : {}),
    };
  }

  /** Only after the conditional update: `replaced` is what it replaced. */
  private async keepReplaced(manager: EntityManager, replaced: AiArtifact) {
    const { id: artifactId, revision, title, content, updatedAt, updatedBy } = replaced;
    await manager.insert(AiArtifactVersion, {
      artifactId,
      revision,
      title,
      content,
      savedAt: updatedAt,
      savedBy: updatedBy,
    });
    // Counted, because the numbers of the kept revisions have gaps where a save went on with another.
    const [dropped] = await manager.find(AiArtifactVersion, {
      select: { artifactId: true, revision: true },
      where: { artifactId },
      order: { revision: 'DESC' },
      skip: MAX_VERSIONS,
      take: 1,
    });
    if (dropped)
      await manager.delete(AiArtifactVersion, {
        artifactId,
        revision: LessThanOrEqual(dropped.revision),
      });
  }

  /** For the owner, and only for the kinds that can show a picture. */
  async assertShowsImages(actor: AiArtifactActor, rawId: string, manager: EntityManager) {
    const id = parse(idSchema, rawId, 'id');
    const found = await this.repo(manager).findOneBy({
      id,
      ownerId: actor.actorId,
      deletedAt: IsNull(),
    });
    if (!found) throw new NotFoundException('The artifact does not exist or is not yours.');
    if (!KIND_FACTS[found.kind]?.showsImages)
      throw new BadRequestException(
        `Only ${listed(
          NAMED_KINDS.filter(kind => KIND_FACTS[kind].showsImages),
          'and',
        )} artifacts can show pictures.`,
      );
  }

  /** Keeps a picture for a later revision to show. It does not change the artifact. */
  async addImage(actor: AiArtifactActor, id: string, image: SentImage, manager: EntityManager) {
    await lockArtifact(manager, id);
    await this.assertShowsImages(actor, id, manager);
    await addImage(manager, id, image);
  }

  /** One picture of an artifact whose content the caller has already been allowed to read. */
  picture(id: string, content: Record<string, unknown>, address: string) {
    return shownImage(this.repository.manager, id, content, address);
  }

  /** An earlier revision becomes the newest one. What it replaces is kept, so a restore can be restored. */
  async restore(
    actor: AiArtifactActor,
    input: { id: unknown; revision: unknown; expectedRevision: unknown },
    manager?: EntityManager,
    scope: AiArtifactWriteScope = 'owner',
  ): Promise<AiArtifactSummary> {
    if (!manager)
      return metadataTransaction(this.repository.manager, transaction =>
        this.restore(actor, input, transaction, scope),
      );
    const artifactId = parse(idSchema, input.id, 'id');
    const revision = parse(revisionSchema, input.revision, 'revision');
    // Every input is checked before the lookup: a later 400 would tell a stranger that the revision exists.
    const expectedRevision = parse(revisionSchema, input.expectedRevision, 'expectedRevision');
    const earlier = await manager.findOneBy(AiArtifactVersion, { artifactId, revision });
    if (!earlier) throw new NotFoundException();
    if (scope === 'editor') {
      // A colleague restores only what they may list: saved after their edit share began. The share is
      // read under the artifact lock, the same lock the update takes next.
      await lockArtifact(manager, artifactId);
      const since = await editShareStart(manager, actor.actorId, artifactId);
      if (!since || earlier.savedAt <= since) throw new NotFoundException();
    }
    // `update` checks the owner and the current revision, and keeps what the restore replaces.
    return this.update(
      actor,
      { id: artifactId, expectedRevision, title: earlier.title, content: earlier.content },
      manager,
      scope,
    );
  }

  async delete(
    actor: AiArtifactActor,
    input: { id: unknown; expectedRevision: unknown },
    manager?: EntityManager,
  ): Promise<{ id: string; deleted: boolean }> {
    // The row, its shares, earlier revisions, AI conversations, saved entries, images, week reports and comments go together, from MCP or from the screen.
    if (!manager)
      return metadataTransaction(this.repository.manager, transaction =>
        this.delete(actor, input, transaction),
      );
    const id = parse(idSchema, input.id, 'id');
    const expectedRevision = parse(revisionSchema, input.expectedRevision, 'expectedRevision');
    const updatedAt = new Date().toISOString();
    const result = await this.repo(manager)
      .createQueryBuilder()
      .update()
      .set({ deletedAt: updatedAt, updatedAt })
      .where('id = :id AND "ownerId" = :ownerId AND revision = :revision AND "deletedAt" IS NULL', {
        id,
        ownerId: actor.actorId,
        revision: expectedRevision,
      })
      .execute();
    if (!result.affected) {
      const current = await this.repo(manager).findOneBy({ id, ownerId: actor.actorId });
      if (!current || current.deletedAt) throw new NotFoundException();
      throw new ConflictException('revision mismatch');
    }
    await manager.delete(AiArtifactShare, { artifactId: id });
    await manager.delete(AiArtifactLink, { artifactId: id });
    await manager.delete(AiArtifactVersion, { artifactId: id });
    await manager.delete(AiArtifactTurn, { artifactId: id });
    await manager.delete(AiArtifactEntry, { artifactId: id });
    await manager.delete(AiArtifactImage, { artifactId: id });
    await deleteWeekReports(manager, { artifactId: id });
    await deleteArtifactComments(manager, AI_ARTIFACT_COMMENT_KIND, [id]);
    return { id, deleted: true };
  }
}
