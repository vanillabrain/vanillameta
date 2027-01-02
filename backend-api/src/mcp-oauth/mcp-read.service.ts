import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Database } from '../database/entities/database.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { SourceAccessService } from '../ownership/source-access.service';
import { BiService } from '../bi/bi.service';
import { isDatabaseMetric, metricTable } from '../bi/database-metric';
import { givenLabel, isMeasure, metricProposal, proposalPath } from '../bi/metric-proposal';
import { isSourceEngineAllowed } from '../connection/source-type-policy';
import { DocumentsService } from '../documents/documents.service';
import { McpOAuthService } from './mcp-oauth.service';

const DATABASE =
  'A company database. Its saved metrics work in artifacts, not in dashboards, and tables lists only the tables that these metrics use.';
/** Its tables are not named: a person decides which one an AI may know of. */
const FIRST_METRIC =
  'No table of it can be listed yet. A person has to make a metric in the app first, on the page 데이터 > 메트릭, and you cannot do or propose that. Tell the user, and describe the source again after that.';

export type McpPrincipal = Awaited<ReturnType<McpOAuthService['authenticateBearer']>>;
@Injectable()
export class McpReadService {
  constructor(
    private readonly db: DataSource,
    private readonly access: SourceAccessService,
    private readonly bi: BiService,
    private readonly documents: DocumentsService,
    private readonly auth: McpOAuthService,
  ) {}

  private async source(principal: McpPrincipal, id: number) {
    await this.auth.revalidate(principal);
    const row = await this.db.manager.findOneBy(Database, { id });
    const membership =
      row && (await this.db.manager.findOneBy(EnterpriseMembership, { userId: row.ownerId }));
    if (!row || membership?.organizationId !== principal.organizationId)
      throw new ForbiddenException();
    await this.access.assert('database', id, principal.actorId, 'read');
  }

  async sources(principal: McpPrincipal, afterId: number) {
    await this.auth.revalidate(principal);
    const grants = await this.access.readableSourceIds(principal.actorId);
    const query = this.db
      .getRepository(Database)
      .createQueryBuilder('source')
      .innerJoin(EnterpriseMembership, 'membership', 'membership.userId = source.ownerId')
      .where('membership.organizationId = :org', { org: principal.organizationId })
      .andWhere('source.catalogActive = :active', { active: true })
      .andWhere('source.id > :after', { after: afterId })
      .andWhere(
        grants.length
          ? '(source.ownerId = :actor OR source.id IN (:...grants))'
          : 'source.ownerId = :actor',
        { actor: principal.actorId, grants },
      )
      .select(['source.id', 'source.name', 'source.engine'])
      .orderBy('source.id', 'ASC')
      .take(51);
    const rows = await query.getMany();
    const visible = rows.slice(0, 50);
    for (const row of visible) await this.source(principal, row.id);
    await this.auth.revalidate(principal);
    return {
      sources: visible.map(({ id, name, engine }) => ({ id, name, engine })),
      nextAfterId: rows.length > 50 ? visible[visible.length - 1].id : null,
    };
  }

  async describe(principal: McpPrincipal, id: number) {
    await this.source(principal, id);
    const profile = await this.bi.profile(id, principal.actorId);
    const metrics = await this.bi.metrics(id, principal.actorId);
    const { columns: declared } = await this.bi.metricColumns(id, principal.actorId);
    const tables = metrics.some(({ definition }) => isDatabaseMetric(definition))
      ? await this.bi.metricTables(id, principal.actorId)
      : [];
    await this.source(principal, id);
    const ofDatabase = 'databaseMetrics' in profile && isSourceEngineAllowed(profile.engine);
    const supported = ofDatabase || profile.supported === true;
    const labels = new Map(declared.map(column => [column.name, givenLabel(column)]));
    return {
      sourceId: id,
      name: profile.name,
      engine: profile.engine,
      supported,
      status: supported ? 'ready' : 'unsupported',
      ...(ofDatabase ? { note: metrics.length ? DATABASE : `${DATABASE} ${FIRST_METRIC}` } : {}),
      // `numeric` and `temporal` are what a chart by this column needs (a line chart needs a temporal one);
      // the app may declare other business types, and then the server's own answer decides.
      columns: profile.columns.map(column => ({
        name: column.name,
        ...labels.get(column.name),
        type: column.type,
        numeric: column.numeric === true,
        temporal: column.temporal === true,
      })),
      metrics: metrics.map(({ id: metricId, label, condition, definition }) => ({
        id: metricId,
        label,
        ...(condition ? { condition } : {}),
        unit: definition.unit || null,
        aggregation: definition.aggregation,
        ...(isDatabaseMetric(definition) ? metricTable(definition, tables) : {}),
      })),
      // Of a company database: a dashboard cannot use its metrics yet, an artifact can.
      ...(tables.length
        ? {
            tables: tables.map(({ name, columns }) => ({
              name,
              columns: columns.map(column => column.name),
              dateColumns: columns.filter(({ temporal }) => temporal).map(column => column.name),
              numberColumns: columns.filter(isMeasure).map(column => column.name),
            })),
          }
        : {}),
      // Named apart from `temporal`, which dashboards go by: these can be grouped by date in an artifact.
      dateColumns: declared.filter(({ temporal }) => temporal).map(({ name }) => name),
      // The columns that vm_propose_metric takes.
      numberColumns: declared.filter(isMeasure).map(({ name }) => name),
    };
  }

  /** Checks a metric that is missing and gives the place in the app where a person can make it. Stores nothing. */
  async proposeMetric(
    principal: McpPrincipal,
    { sourceId, ...metric }: { sourceId: number; [field: string]: unknown },
  ) {
    await this.source(principal, sourceId);
    const making = await this.bi.metricMaking(sourceId, principal.actorId);
    const { owner, supported, canMake, columns } = making;
    if (!supported)
      throw new BadRequestException('sourceId: no metric can be saved on this source');
    const tables = columns ? null : await this.bi.metricTables(sourceId, principal.actorId);
    await this.source(principal, sourceId);
    const proposal = metricProposal(metric, { sourceId, columns: columns ?? [], tables });
    if (typeof proposal === 'string') throw new BadRequestException(proposal);
    return { path: proposalPath(proposal), canConfirm: canMake, sourceOwner: owner };
  }

  async documentList(principal: McpPrincipal) {
    await this.auth.revalidate(principal);
    const list = await this.documents.list({
      id: principal.actorId,
      authVersion: principal.authVersion,
    });
    await this.auth.revalidate(principal);
    if (list.organizationId !== principal.organizationId) throw new ForbiddenException();
    return {
      documents: list.documents.map(({ id, title, currentVersion, updatedAt }) => ({
        id,
        title,
        currentVersion,
        updatedAt,
      })),
    };
  }

  async document(principal: McpPrincipal, id: string, version: number, offset: number) {
    await this.auth.revalidate(principal);
    const snapshot = await this.documents.read(
      { id: principal.actorId, authVersion: principal.authVersion },
      id,
      version,
    );
    if (!('markdown' in snapshot)) throw new ForbiddenException();
    await this.auth.revalidate(principal);
    const points = Array.from(snapshot.markdown);
    const end = Math.min(offset + 12000, points.length);
    return {
      documentId: id,
      version: snapshot.version,
      sourceVersion: snapshot.sourceVersion,
      sha256: snapshot.sha256,
      offset,
      markdown: points.slice(offset, end).join(''),
      nextOffset: end < points.length ? end : null,
      totalCharacters: points.length,
    };
  }
}
