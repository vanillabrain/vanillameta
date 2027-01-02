import { DATE_FORMATS, stringType } from './business-variable';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull, Not } from 'typeorm';
import { randomUUID } from 'crypto';
import { setTimeout as wait } from 'timers/promises';
import { assertConditionValues } from './condition-values';
import { MetricCondition, metricColumns, metricCondition, metricLabel } from './metric-condition';
import { dimensionDefinition, semanticDigest, shape } from './semantic-proposal';
import {
  BusinessBasis,
  captureBusinessBasis,
  resolveBusinessBasis,
  sliceBusinessBasis,
  businessProfile,
  assertBusinessBasisCurrent,
  validateBasisBusinessDates,
} from './semantic-business-basis';
import { catalogActorContext, assertCatalogActor } from './source-classifications';
import { serializeMetadataWork } from '../common/metadata-work';
import { sourceWriteTransaction } from '../database/source-write-lock';
import {
  lockMetricSources,
  lockMetricReferences,
  lockMetricWrite,
} from '../metric/metric-write-lock';
import { metricDeletionRevision } from '../metric/metric-deletion.service';
import { Database } from '../database/entities/database.entity';
import { SourceDeleteReceipt } from '../database/entities/source-delete-receipt.entity';
import { SourceCatalogEntry } from './entities/source-catalog-entry.entity';
import { Metric } from '../metric/entities/metric.entity';
import { Dashboard } from '../dashboard/entities/dashboard.entity';
import { SourceAccessService } from '../ownership/source-access.service';
import { ConnectionService } from '../connection/connection.service';
import { AiDashboardService } from '../ai/ai-dashboard.service';
import { sourceRevision } from './source-revision';
import { decryptConnectionConfig, parseConnectionConfig } from '../utils/crypto.util';
import {
  METRIC_PERIODS,
  METRIC_ROWS,
  countsInZone,
  MetricPeriod,
  MetricReading,
  compileMetricWidget,
} from './structured-widget';
import { metricFields } from './metric-expression';
import { metricExpression } from './metric-expression';
import {
  assertNewMetricFormula,
  collectFormulaReferences,
  pinMetricFormula,
} from './metric-formula';
import { quoteColumn, sourceQuery, validateDraft } from '../ai/dashboard-draft';
import { isSourceEngineAllowed } from '../connection/source-type-policy';
import {
  DATABASE_AGGREGATIONS,
  DatabaseMetric,
  DatabaseTable,
  DatabaseTableColumns,
  changed,
  columnNamed,
  exactValue,
  hasDatabaseMetrics,
  isDatabaseMetric,
  isNotNumber,
  notNumber,
  readColumns,
  readMetric,
  readTables,
  tableLabel,
} from './database-metric';
import { shownName } from './metric-proposal';
import { sharedRead } from '../connection/database-read';
import {
  EnterpriseGroupGrant,
  EnterpriseGroupMember,
} from '../enterprise/entities/enterprise-group.entity';
import { EnterpriseMembership } from '../enterprise/entities/enterprise-membership.entity';
import { EnterpriseResourceGrant } from '../enterprise/entities/enterprise-resource-grant.entity';
import { isManagedMode } from '../enterprise/organization-mode';
import { roleAllows } from '../enterprise/role-capabilities';
import { User } from '../user/entities/user.entity';
import { companyTimeZone, periodOf } from '../enterprise/company-time';
import { resolveBlockTarget } from './block-target';
import { explicitRenameRequested } from '../ai/saved-metric-reference';
import {
  BATCH_FAILURE_MESSAGES,
  BatchBlockAction,
  BatchEditPlan,
  BatchFailureStage,
  MAX_BATCH_ACTIONS,
  MIN_BATCH_ACTIONS,
  isBatchControlError,
} from '../ai/batch-block-edit';
import {
  validateBlockLayouts,
  responsiveLayouts,
  layoutColumns,
  LayoutSize,
} from '../ai/responsive-layout';

/** A deleted metric keeps its row, and one without a definition cannot be computed. */
const isSaved = ({ definition, useYn }: Metric) => !!definition && useYn === 'Y';

/**
 * UC-013~UC-016 AI editor response. `editMode` discriminates: a batch carries the
 * validated whole preview plus per-target changes, the single modes carry one item.
 */
export type EditorAiResponse = {
  editMode: 'clarify' | 'save' | 'content' | 'layout' | 'batch';
  saveRequested: boolean;
  /** UC-019: true only when the classified question also explicitly asked for publication. */
  publicationRequested?: true;
  item?: any;
  targetKey?: any;
  targetCandidates?: any;
  changes?: any;
  preview?: any;
};

/**
 * `rows` is one row without a name when the metric is not grouped. `complete`: no group was cut off. A value is
 * text where a number could not hold its digits, and NaN, Infinity or -Infinity where it is none, see exactValue.
 */
export type MetricValues = {
  label: string;
  unit: string | null;
  decimalPlaces: number;
  rows: { name?: string | null; value: number | string | null }[];
  complete: boolean;
  /** With `by`: whether that column is a date, which can also be counted by period. */
  byDate?: boolean;
  /** With `by`: what people call that column, when it has such a name. */
  byLabel?: string;
  /** With `by`: the name that the source has for that column, when it was asked for by its label. */
  byName?: string;
  /** With `per`: the name of the period that is running now where the company is. It may have no row yet. */
  current?: string;
  /** When its calculation last changed, as an ISO time. */
  calculationChangedAt: string | null;
  /** Only for days and periods of points in time: the zone they are counted in, and whether an admin set it. */
  timeZone?: string;
  timeZoneSet?: boolean;
  /** The clock that `current` goes by, also when no value depends on a zone. */
  companyTimeZone: string;
};
type ValuesRead = Pick<
  MetricValues,
  'label' | 'unit' | 'decimalPlaces' | 'rows' | 'complete' | 'byDate' | 'byLabel' | 'byName'
>;

type LabelledColumn = {
  name: string;
  label?: string;
  type: string;
  numeric?: boolean;
  temporal?: boolean;
  nonAdditive?: boolean;
  businessType?: string;
};
type MetricChange = { id: number; expectedRevision: unknown; where?: MetricCondition[] };

/** What a metric calculates, without its name and the way it is shown. */
const calculationOf = ({ schemaName, tableName, aggregation, column, where }: any) =>
  JSON.stringify([
    schemaName,
    tableName,
    aggregation,
    aggregation === 'COUNT' ? null : column,
    where,
  ]);

/** A list with column names is not held up for longer than this. */
const LABELS_WAIT_MS = 1000;

/** The same details are encrypted to another text at each save. */
const detailsOf = (stored?: string) => {
  try {
    return parseConnectionConfig(stored);
  } catch {
    return stored;
  }
};
/** What decides the numbers of a company database. A new name does not. */
const connectionOf = (source?: Database) =>
  semanticDigest([source?.engine, source?.type, detailsOf(source?.connectionConfig)]);
const connectionChanged = () =>
  new ConflictException({
    code: 'SOURCE_CHANGED',
    message: '그 사이 이 데이터의 연결 정보가 바뀌었습니다. 다시 시도해 주세요.',
  });

@Injectable()
export class BiService {
  private profiles = new Map<
    number,
    { version: string; data: any; headers: Map<string, string> }
  >();
  /** Running reads of column names, so that a list that is loaded again adds none behind a busy file worker. */
  private labelReads = new Map<string, Promise<LabelledColumn[]>>();
  constructor(
    private readonly db: DataSource,
    private readonly access: SourceAccessService,
    private readonly connection: ConnectionService,
    private readonly dashboards: AiDashboardService,
  ) {}
  /**
   * UC051: the export boundary re-checks the current source action instead of trusting an
   * earlier read, so a revoked or downgraded grant is denied before a query runs and again
   * before a file response is serialized.
   */
  async assertSourceAction(
    sourceId: unknown,
    actor: number,
    action: 'read' | 'edit' | 'export',
  ): Promise<void> {
    await this.access.assert('database', sourceId, actor, action);
  }
  /**
   * UC051: discovery lists the acting user's own sources plus the sources a current grant makes
   * readable. The union never impersonates the granting owner: ownerId stays the real actor and
   * granted ids are added explicitly, with the latest organization/active/grant state per request.
   */
  async sources(actor: number, includeCatalog = false) {
    const ownerId = this.access.actor(actor);
    const granted = await this.access.readableSourceIds(actor);
    if (!includeCatalog) {
      const rows = await this.db.getRepository(Database).find({
        where: granted.length
          ? [
              { ownerId, catalogActive: true },
              { id: In(granted), catalogActive: true },
            ]
          : { ownerId, catalogActive: true },
        select: { id: true, name: true, engine: true, type: true },
        order: { id: 'ASC' },
      });
      return rows.map(row => ({
        id: row.id,
        name: row.name,
        engine: row.engine,
        ...(hasDatabaseMetrics(row) ? { databaseMetrics: true } : {}),
      }));
    }
    // UC050/UC051: one latest entry per accessible source; metadata is never returned to
    // discovery clients.
    const rows = await this.db
      .getRepository(Database)
      .createQueryBuilder('source')
      .leftJoin(
        SourceCatalogEntry,
        'catalog',
        `catalog.sourceId = source.id AND catalog.version = ${this.db
          .createQueryBuilder()
          .subQuery()
          .select('MAX(latest.version)')
          .from(SourceCatalogEntry, 'latest')
          .where('latest.sourceId = source.id')
          .getQuery()}`,
      )
      .select('source.id', 'id')
      .addSelect('source.name', 'name')
      .addSelect('source.engine', 'engine')
      .addSelect('catalog.version', 'catalogVersion')
      .addSelect('catalog.metadata', 'metadata')
      .where(
        granted.length
          ? '(source.ownerId = :ownerId OR source.id IN (:...granted))'
          : 'source.ownerId = :ownerId',
        granted.length ? { ownerId, granted } : { ownerId },
      )
      .andWhere('source.catalogActive = :catalogActive', { catalogActive: true })
      .orderBy('source.id', 'ASC')
      .getRawMany();
    return rows.map(({ id, name, engine, catalogVersion, metadata }) => {
      const source = { id, name, engine };
      try {
        const label = JSON.parse(metadata)?.label;
        if (
          typeof label === 'string' &&
          label.length <= 100 &&
          label.trim() &&
          Number.isSafeInteger(catalogVersion) &&
          catalogVersion > 0
        )
          return { ...source, catalogLabel: label.trim(), catalogVersion };
      } catch {
        /* A damaged latest label does not hide an otherwise accessible source. */
      }
      return source;
    });
  }
  /** UC050: fixed formats + quoted actual identifiers; only aggregate invalid counts leave DuckDB. */
  async validateBusinessDates(
    sourceId: number,
    actor: number,
    revision: string,
    columns: Array<{ column: string; dateFormat: string }>,
  ) {
    await this.access.assert('database', sourceId, actor, 'edit');
    const issues = await this.connection.withDuckDBSnapshot(sourceId, async () => {
      const before = await this.profile(sourceId, actor);
      if (!before.supported || before.dataVersion !== revision)
        throw new ConflictException('날짜 확인 기준 데이터가 변경됐습니다. 다시 조회해 주세요.');
      if (!Array.isArray(columns) || !columns.length || columns.length > 128)
        throw new BadRequestException('날짜 열 목록을 확인해 주세요.');
      const expressions = columns.map((c, i) => {
        if (
          !c ||
          !Object.prototype.hasOwnProperty.call(DATE_FORMATS, c.dateFormat) ||
          !before.columns.some(s => s.name === c.column && stringType(s.type))
        )
          throw new BadRequestException('날짜 열·형식을 확인해 주세요.');
        const raw = `CAST(${quoteColumn(c.column)} AS VARCHAR)`,
          format = DATE_FORMATS[c.dateFormat];
        const parsed = `try_strptime(${raw}, '${format}')`;
        return `COUNT(*) FILTER (WHERE ${quoteColumn(
          c.column,
        )} IS NOT NULL AND (${parsed} IS NULL OR strftime(${parsed}, '${format}') <> ${raw})) AS invalid_${i}, COUNT(*) FILTER (WHERE ${quoteColumn(
          c.column,
        )} IS NOT NULL AND trim(${raw}) = '') AS blank_${i}`;
      });
      const result = (
        await this.connection.queryDuckDB(
          sourceId,
          `SELECT ${expressions.join(', ')} FROM uploaded_data`,
        )
      ).datas[0];
      await this.access.assert('database', sourceId, actor, 'edit');
      return columns.map((c, i) => ({
        column: c.column,
        invalidCount: String(result?.[`invalid_${i}`]),
        blankCount: String(result?.[`blank_${i}`]),
      }));
    });
    // Re-read outside the pinned file too: replacing the source during validation invalidates it.
    await this.access.assert('database', sourceId, actor, 'edit');
    if ((await this.profile(sourceId, actor)).dataVersion !== revision)
      throw new ConflictException('날짜 확인 중 데이터가 변경됐습니다. 다시 조회해 주세요.');
    if (issues.some(issue => issue.invalidCount !== '0'))
      throw new BadRequestException({
        code: 'INVALID_BUSINESS_DATES',
        message:
          '날짜 형식과 맞지 않는 값이 있습니다. 빈 문자열도 날짜가 아닙니다. 값이 없으면 NULL로 준비해 주세요.',
        details: issues,
      });
  }
  async profile(id: unknown, actor: number) {
    const sourceId = this.access.id(id);
    // Permissions and ownership are resolved per request and merged outside the shared snapshot
    // cache, so one actor's granted rights are never stored in (or served from) another actor's
    // cache entry. sourceCapabilities performs the read check for this request.
    const access = await this.access.sourceCapabilities(sourceId, actor);
    const source = await this.db.getRepository(Database).findOne({ where: { id: sourceId } });
    const owned = source.ownerId === actor;
    if (source.engine !== 'duckdb')
      return { ...(await this.profileSnapshot(id, actor)), access, owned };
    return this.connection.withDuckDBSnapshot(sourceId, async () => ({
      ...(await this.profileSnapshot(id, actor)),
      access,
      owned,
    }));
  }
  private async profileSnapshot(id: unknown, actor: number) {
    await this.access.assert('database', id, actor, 'read');
    const source = await this.db
      .getRepository(Database)
      .findOne({ where: { id: this.access.id(id) } });
    const version = sourceRevision(
      source,
      source.engine === 'duckdb'
        ? await this.connection.duckDBVersion(source.id)
        : source.connectionConfig,
    );
    const base = {
      sourceId: source.id,
      name: source.name,
      engine: source.engine,
      storedAt: source.updatedAt || source.createdAt,
      dataVersion: version,
    };
    if (source.engine !== 'duckdb')
      return {
        ...base,
        supported: false,
        status: 'unsupported',
        columns: [],
        preview: [],
        ...(hasDatabaseMetrics(source) ? { databaseMetrics: true } : {}),
      };
    const cached = this.profiles.get(source.id);
    if (cached?.version === version) return cached.data;
    const schema = (await this.connection.queryDuckDB(source.id, 'DESCRIBE uploaded_data')).datas;
    const headers = (
      await this.connection.queryDuckDB(
        source.id,
        "SELECT column_name, comment FROM duckdb_columns() WHERE table_name = 'uploaded_data' AND comment IS NOT NULL",
      )
    ).datas.map(row => [row.column_name, row.comment] as const);
    const model =
      source.connectionConfig &&
      JSON.parse(decryptConnectionConfig(source.connectionConfig)).fileModel;
    const nonAdditive = new Set<string>(model?.nonAdditiveColumns ?? []);
    if (!schema.length || schema.length > 128)
      throw new BadRequestException('지원 컬럼 수는 1~128개입니다.');
    const columns = schema.map(row => ({
      name: row.column_name,
      type: row.column_type,
      numeric: /^(U?BIGINT|U?INTEGER|U?SMALLINT|U?TINYINT|HUGEINT|FLOAT|DOUBLE|DECIMAL)/i.test(
        row.column_type,
      ),
      temporal: /^(DATE|TIMESTAMP)/i.test(row.column_type),
      ...(nonAdditive.has(row.column_name) ? { nonAdditive: true } : {}),
    }));
    const expressions = ['COUNT(*) AS row_count'];
    columns.forEach((c, i) => {
      expressions.push(`COUNT(*)-COUNT(${quoteColumn(c.name)}) AS null_${i}`);
      if (c.temporal)
        expressions.push(
          `MIN(${quoteColumn(c.name)}) AS min_${i}`,
          `MAX(${quoteColumn(c.name)}) AS max_${i}`,
        );
    });
    const stats = (
      await this.connection.queryDuckDB(
        source.id,
        `SELECT ${expressions.join(', ')} FROM uploaded_data`,
      )
    ).datas[0];
    const preview = (
      await this.connection.queryDuckDB(source.id, 'SELECT * FROM uploaded_data LIMIT 5')
    ).datas;
    const data = {
      ...base,
      supported: true,
      status: 'ready',
      rowCount: String(stats.row_count),
      columns: columns.map((c, i) => ({
        ...c,
        nullCount: String(stats[`null_${i}`]),
        ...(c.temporal ? { min: stats[`min_${i}`], max: stats[`max_${i}`] } : {}),
      })),
      preview,
      ...(model
        ? {
            modelInfo: {
              type: model.type,
              grain: model.grain,
              quality: model.quality,
              factSourceId: model.spec.factSourceId,
              lookupSourceId: model.spec.lookupSourceId,
              factKey: model.spec.definition.factKey,
              lookupAttributes: model.spec.definition.attributes.map(a => a.alias),
              nonAdditiveColumns: model.nonAdditiveColumns,
            },
          }
        : {}),
    };
    if (this.profiles.size >= 50) this.profiles.delete(this.profiles.keys().next().value);
    this.profiles.set(source.id, { version, data, headers: new Map(headers) });
    return data;
  }
  private text(value: unknown, max: number) {
    if (typeof value !== 'string' || !value.trim() || value.length > max)
      throw new BadRequestException('표시 이름을 확인해 주세요.');
    return value.trim();
  }
  async businessBasis(body: unknown, actor: number, authVersion?: number) {
    shape(body, ['sourceId']);
    const context = await catalogActorContext(this.db.manager, actor, authVersion);
    const id = this.access.id((body as any).sourceId);
    await this.access.assert('database', id, actor, 'read');
    return this.connection.withDuckDBSnapshot(id, async () => {
      const profile = await this.profile(id, actor);
      if (!profile.supported) throw new BadRequestException('준비된 DuckDB 소스를 선택해 주세요.');
      const basis = await captureBusinessBasis(this.db.manager, id, profile);
      await serializeMetadataWork(this.db, async () => {
        await assertCatalogActor(this.db.manager, context);
        await this.access.assert('database', id, actor, 'read');
        await assertBusinessBasisCurrent(this.db.manager, id, profile, basis);
      });
      if ((await this.profile(id, actor)).dataVersion !== profile.dataVersion)
        throw new ConflictException('SOURCE_CHANGED');
      await serializeMetadataWork(this.db, async () => {
        await assertCatalogActor(this.db.manager, context);
        await this.access.assert('database', id, actor, 'read');
        await assertBusinessBasisCurrent(this.db.manager, id, profile, basis);
      });
      return {
        sourceId: id,
        sourceRevision: profile.dataVersion,
        businessBasis: basis ?? null,
        businessColumns: this.withHeaders(profile, basis).map(column => ({
          name: column.name,
          type: column.type,
          numeric: column.numeric,
          temporal: column.temporal,
          label: column.label ?? column.name,
          description: column.description ?? '',
          unit: column.unit ?? '',
          businessType: column.businessType ?? 'auto',
          dateFormat: column.dateFormat ?? '',
          classification: column.classification ?? '',
          ...(column.classificationRef === undefined
            ? {}
            : { classificationRef: column.classificationRef }),
        })),
      };
    });
  }
  /** The right that makes a metric on a source also changes the ones on it. */
  async assertMayChangeMetric(id: unknown, actor: number) {
    await this.access.assert('metric', id, actor, 'edit');
  }
  /** Gives a sum, count or average another calculation, name, unit or number of decimals. Its source stays. */
  async changeMetric(id: unknown, body: any, actor: number, authVersion?: number) {
    await this.assertMayChangeMetric(id, actor);
    const metric = await this.db.manager.findOneBy(Metric, { id: this.access.id(id) });
    if (
      !isSaved(metric) ||
      ![metric.aggregation, body?.aggregation].every(one => DATABASE_AGGREGATIONS.includes(one))
    )
      throw new BadRequestException('합계, 개수, 평균 지표만 여기에서 바꿀 수 있습니다.');
    const { expectedRevision, ...asked } = body;
    // Whoever does not send the condition may not know that there is one.
    const { where } = JSON.parse(metric.definition);
    const calculation = { ...(where ? { where } : {}), ...asked, sourceId: metric.databaseId };
    return this.createMetric(calculation, actor, authVersion, {
      id: metric.id,
      expectedRevision,
      where,
    });
  }
  /** Saves a checked definition under the locks of the caller: as a new metric, or in the place of `change`. */
  private async storeMetric(manager: EntityManager, definition: any, change?: MetricChange) {
    const repo = manager.getRepository(Metric);
    const columnsOf = (stored: any) => ({
      tableName: isDatabaseMetric(stored) ? tableLabel(stored) : 'uploaded_data',
      aggregation: stored.aggregation,
      expression: stored.aggregation === 'COUNT' ? 'count_rows' : stored.column,
      description: stored.label,
      definition: JSON.stringify(stored),
    });
    if (!change) {
      const { id } = await repo.save(
        repo.create({
          name: 'bi_' + randomUUID(),
          databaseId: definition.sourceId,
          useYn: 'Y',
          ...columnsOf(definition),
        }),
      );
      return { id, definition };
    }
    const row = await lockMetricWrite(manager, change.id);
    if (metricDeletionRevision(row) !== change.expectedRevision)
      throw new ConflictException({
        code: 'METRIC_CHANGED',
        message: '그 사이 이 지표가 바뀌었습니다. 닫고 다시 열어 확인해 주세요.',
      });
    const before = JSON.parse(row.definition);
    const { label, unit, decimalPlaces } = definition;
    const isSame = calculationOf(before) === calculationOf(definition);
    const after = isSame
      ? { ...before, label, unit, decimalPlaces }
      : {
          ...definition,
          numberNotation: before.numberNotation,
          definitionVersion: before.definitionVersion + 1,
        };
    await repo.update(row.id, {
      ...columnsOf(after),
      ...(isSame ? {} : { calculationChangedAt: new Date().toISOString() }),
    });
    return { id: row.id, definition: after };
  }
  async createMetric(body: any, actor: number, authVersion?: number, change?: MetricChange) {
    const context = await catalogActorContext(this.db.manager, actor, authVersion);
    // UC051: a stored metric definition is written against the source, so it needs edit; the
    // read used for the profile must not be enough on its own.
    await this.access.assert('database', body?.sourceId, actor, 'edit');
    const connected = await this.db.manager.findOneBy(Database, {
      id: this.access.id(body.sourceId),
    });
    if (hasDatabaseMetrics(connected))
      return this.createDatabaseMetric(body, connected, actor, context, change);
    if (body?.aggregation === 'FORMULA') {
      return this.connection.withDuckDBSnapshot(body.sourceId, async () => {
        const source = await serializeMetadataWork(this.db, () =>
          this.db.manager.findOneBy(Database, { id: this.access.id(body.sourceId) }),
        );
        const { profile, definition } = await this.prepareFormula(body, actor);
        const row = await sourceWriteTransaction(this.db, async manager => {
          await assertCatalogActor(manager, context, true);
          const sources = await lockMetricSources(manager, [profile.sourceId]);
          if (!source || semanticDigest(sources.get(profile.sourceId)) !== semanticDigest(source))
            throw new ConflictException('SOURCE_CHANGED');
          await this.access.assert('database', profile.sourceId, actor, 'edit', manager);
          const current = await lockMetricReferences(
            manager,
            profile.sourceId,
            definition.formula.operands.map(operand => operand.id),
          );
          const operands = [];
          for (const operand of definition.formula.operands) {
            await this.access.assert('metric', operand.id, actor, 'owner', manager);
            const metric = current.get(operand.id);
            let frozen;
            try {
              frozen = JSON.parse(metric.definition);
            } catch {}
            if (!frozen || frozen.definitionVersion !== operand.definitionVersion)
              throw new ConflictException('참조 지표가 변경되었습니다. 다시 미리보기해 주세요.');
            operands.push({
              id: metric.id,
              definitionVersion: frozen.definitionVersion,
              definition: frozen,
            });
          }
          let formula;
          try {
            formula = pinMetricFormula(body.expression, operands, profile);
          } catch {
            throw new ConflictException('참조 지표가 변경되었습니다. 다시 미리보기해 주세요.');
          }
          if (semanticDigest(formula) !== semanticDigest(definition.formula))
            throw new ConflictException('참조 지표가 변경되었습니다. 다시 미리보기해 주세요.');
          const repo = manager.getRepository(Metric);
          return repo.save(
            repo.create({
              name: 'bi_' + randomUUID(),
              databaseId: profile.sourceId,
              tableName: 'uploaded_data',
              aggregation: 'FORMULA' as any,
              expression: 'structured_formula',
              description: definition.label,
              definition: JSON.stringify(definition),
              useYn: 'Y',
            }),
          );
        });
        return { id: row.id, label: metricLabel(definition), definitionVersion: 1, definition };
      });
    }
    const profile = await this.profile(body?.sourceId, actor);
    if (!profile.supported)
      throw new BadRequestException('서버에 저장한 DuckDB 파일을 선택해 주세요.');
    const source = await serializeMetadataWork(this.db, () =>
      this.db.manager.findOneBy(Database, { id: profile.sourceId }),
    );
    const basis = await captureBusinessBasis(this.db.manager, profile.sourceId, profile);
    if (body.businessBasis !== undefined) {
      if (body.businessBasis === null) {
        if (basis) throw new ConflictException('BUSINESS_BASIS_CHANGED');
      } else {
        const supplied = await resolveBusinessBasis(
          this.db.manager,
          profile.sourceId,
          profile,
          body.businessBasis,
          metricColumns(body),
        );
        await assertBusinessBasisCurrent(this.db.manager, profile.sourceId, profile, supplied);
      }
    }
    const aggregation = body.aggregation;
    const label = this.text(body.label, 100);
    const fields = metricFields(body, profile, basis);
    const usedBasis = sliceBusinessBasis(basis, metricColumns({ aggregation, ...fields }));
    if (
      !Number.isInteger(body.decimalPlaces) ||
      body.decimalPlaces < 0 ||
      body.decimalPlaces > 6 ||
      !['plain', 'compact'].includes(body.numberNotation)
    )
      throw new BadRequestException('표시 형식을 확인해 주세요.');
    const unit =
      body.unit ??
      (['SUM', 'AVG', 'MIN', 'MAX'].includes(aggregation)
        ? usedBasis?.columns.find(column => column.column === fields.column)?.unit ?? ''
        : '');
    if (typeof unit !== 'string' || unit.length > 12)
      throw new BadRequestException('단위를 확인해 주세요.');
    const definition = {
      schemaVersion: 1,
      definitionVersion: 1,
      sourceId: profile.sourceId,
      tableName: 'uploaded_data',
      label,
      aggregation,
      ...fields,
      unit,
      decimalPlaces: body.decimalPlaces,
      numberNotation: body.numberNotation,
      ...(usedBasis ? { businessBasis: usedBasis } : {}),
    };
    let dateError: unknown;
    try {
      await this.connection.withDuckDBSnapshot(profile.sourceId, async () => {
        const query = (sql: string, bindings?: unknown[]) =>
          this.connection.queryDuckDB(profile.sourceId, sql, bindings);
        await validateBasisBusinessDates(profile, usedBasis, query);
        // A new name has to be possible also when a value has left the file since.
        if (fields.where && JSON.stringify(fields.where) !== JSON.stringify(change?.where))
          await assertConditionValues(fields.where, query);
      });
    } catch (error) {
      dateError = error;
    }
    const latest = await this.profile(profile.sourceId, actor);
    await serializeMetadataWork(this.db, async () => {
      await assertCatalogActor(this.db.manager, context);
      await this.access.assert('database', profile.sourceId, actor, 'edit');
      await assertBusinessBasisCurrent(this.db.manager, profile.sourceId, profile, basis);
      if (latest.dataVersion !== profile.dataVersion) throw new ConflictException('SOURCE_CHANGED');
    });
    if (dateError) throw dateError;
    const saved = await sourceWriteTransaction(this.db, async manager => {
      await assertCatalogActor(manager, context, true);
      const sources = await lockMetricSources(manager, [profile.sourceId]);
      if (semanticDigest(sources.get(profile.sourceId)) !== semanticDigest(source))
        throw new ConflictException('SOURCE_CHANGED');
      await this.access.assert('database', profile.sourceId, actor, 'edit', manager);
      await assertBusinessBasisCurrent(manager, profile.sourceId, profile, basis);
      return this.storeMetric(manager, definition, change);
    });
    return { label, definitionVersion: saved.definition.definitionVersion, ...saved };
  }
  /** A saved metric of a company database: one table, and one of its columns added up, averaged, or its rows counted. */
  private async createDatabaseMetric(
    body: any,
    source: Database,
    actor: number,
    context: Awaited<ReturnType<typeof catalogActorContext>>,
    change?: MetricChange,
  ) {
    const { schemaName, tableName, aggregation } = body;
    if (!DATABASE_AGGREGATIONS.includes(aggregation))
      throw new BadRequestException(
        '회사 DB의 지표는 표 하나의 합계, 개수, 평균만 만들 수 있습니다. 계산식은 아직 쓸 수 없습니다.',
      );
    if (body.where !== undefined)
      throw new BadRequestException('회사 DB의 지표에는 아직 조건을 걸 수 없습니다.');
    if (typeof schemaName !== 'string' || typeof tableName !== 'string')
      throw new BadRequestException('지표로 만들 표를 선택해 주세요.');
    if (
      !Number.isInteger(body.decimalPlaces) ||
      body.decimalPlaces < 0 ||
      body.decimalPlaces > 6 ||
      !['plain', 'compact'].includes(body.numberNotation)
    )
      throw new BadRequestException('표시 형식을 확인해 주세요.');
    if (typeof body.unit !== 'string' || body.unit.length > 12)
      throw new BadRequestException('단위를 확인해 주세요.');
    const label = this.text(body.label, 100);
    const columns = await this.connection.readDatabase(source.id, query =>
      readColumns(query, { schemaName, tableName }),
    );
    if (!columns) throw changed();
    if (aggregation !== 'COUNT' && !columns.some(c => c.name === body.column && c.numeric))
      throw new BadRequestException('집계에 맞는 숫자 컬럼을 선택해 주세요.');
    const definition = {
      schemaVersion: 1,
      definitionVersion: 1,
      sourceId: source.id,
      schemaName,
      tableName,
      label,
      aggregation,
      column: aggregation === 'COUNT' ? '*' : body.column,
      unit: body.unit,
      decimalPlaces: body.decimalPlaces,
      numberNotation: body.numberNotation,
    };
    const saved = await sourceWriteTransaction(this.db, async manager => {
      await assertCatalogActor(manager, context, true);
      const sources = await lockMetricSources(manager, [source.id]);
      if (connectionOf(sources.get(source.id)) !== connectionOf(source)) throw connectionChanged();
      await this.access.assert('database', source.id, actor, 'edit', manager);
      return this.storeMetric(manager, definition, change);
    });
    return { label, definitionVersion: saved.definition.definitionVersion, ...saved };
  }
  private async databaseSource(id: unknown) {
    const source = await this.db.manager.findOneBy(Database, { id: this.access.id(id) });
    if (!hasDatabaseMetrics(source))
      throw new BadRequestException('회사 DB로 연결한 데이터를 선택해 주세요.');
    return source;
  }
  /** The tables a metric can be made on: those the account of the connection can read. */
  async databaseTables(sourceId: unknown, actor: number): Promise<DatabaseTable[]> {
    await this.access.assert('database', sourceId, actor, 'edit');
    const { id } = await this.databaseSource(sourceId);
    const tables = await this.connection.readDatabase(id, readTables);
    await this.access.assert('database', id, actor, 'edit');
    return tables;
  }
  /** The columns of one table. Whoever may only read the source sees those of the tables its metrics use. */
  async databaseColumns(sourceId: unknown, table: Partial<DatabaseTable>, actor: number) {
    await this.access.assert('database', sourceId, actor, 'read');
    const { id } = await this.databaseSource(sourceId);
    const { schemaName, tableName } = table;
    if (typeof schemaName !== 'string' || typeof tableName !== 'string')
      throw new BadRequestException('표를 선택해 주세요.');
    const used = (await this.metrics(id, actor)).some(
      ({ definition }) =>
        isDatabaseMetric(definition) &&
        definition.schemaName === schemaName &&
        definition.tableName === tableName,
    );
    const right = used ? 'read' : 'edit';
    await this.access.assert('database', id, actor, right);
    const columns = await this.connection.readDatabase(id, query =>
      readColumns(query, { schemaName, tableName }),
    );
    await this.access.assert('database', id, actor, right);
    if (!columns) throw changed();
    return { columns };
  }
  /** The tables that the saved metrics of a company database use and that can be read now, for an AI. */
  async metricTables(sourceId: unknown, actor: number): Promise<DatabaseTableColumns[]> {
    const tables = new Map<string, DatabaseTable>();
    for (const { definition } of await this.metrics(sourceId, actor))
      if (isDatabaseMetric(definition)) tables.set(tableLabel(definition), definition);
    if (!tables.size) return [];
    const id = this.access.id(sourceId);
    const found = await this.connection.readDatabase(id, async query => {
      const read: DatabaseTableColumns[] = [];
      for (const [name, table] of tables) {
        const { schemaName, tableName } = table;
        const columns = await readColumns(query, table);
        if (columns) read.push({ name, schemaName, tableName, columns });
      }
      return read;
    });
    await this.access.assert('database', id, actor, 'read');
    return found;
  }
  /** Resolve live references here; clients can never supply the trusted operand snapshots. */
  async prepareFormula(body: any, actor: number) {
    const allowed = [
      'sourceId',
      'expectedSourceRevision',
      'label',
      'aggregation',
      'expression',
      'decimalPlaces',
      'numberNotation',
    ];
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(key => !allowed.includes(key)) ||
      body.aggregation !== 'FORMULA'
    )
      throw new BadRequestException('계산 지표 요청을 확인해 주세요.');
    const profile = await this.profile(body.sourceId, actor);
    if (!profile.supported) throw new BadRequestException('서버 DuckDB 소스를 선택해 주세요.');
    if (
      typeof body.expectedSourceRevision !== 'string' ||
      body.expectedSourceRevision !== profile.dataVersion
    )
      throw new ConflictException('원본 버전이 변경되었습니다. 다시 미리보기해 주세요.');
    const references = collectFormulaReferences(body.expression),
      operands = [];
    for (const ref of references) {
      await this.access.assert('metric', ref.metricId, actor);
      const row = await this.db.getRepository(Metric).findOne({ where: { id: ref.metricId } });
      if (!row || row.databaseId !== profile.sourceId || row.useYn !== 'Y' || !row.definition)
        throw new BadRequestException('같은 소스의 활성 저장 지표를 선택해 주세요.');
      const d = JSON.parse(row.definition);
      if (d.definitionVersion !== ref.definitionVersion)
        throw new ConflictException('참조 지표가 변경되었습니다. 다시 미리보기해 주세요.');
      await resolveBusinessBasis(
        this.db.manager,
        profile.sourceId,
        profile,
        d.businessBasis,
        metricColumns(d),
      );
      operands.push({ id: row.id, definitionVersion: d.definitionVersion, definition: d });
    }
    const formula = pinMetricFormula(body.expression, operands, profile);
    // Creation/preview policy only: historical reads and exact saved-metric reuse stay valid.
    assertNewMetricFormula(formula, profile, metricExpression);
    if (
      !Number.isInteger(body.decimalPlaces) ||
      body.decimalPlaces < 0 ||
      body.decimalPlaces > 6 ||
      !['plain', 'compact'].includes(body.numberNotation)
    )
      throw new BadRequestException('계산 표시 형식을 확인해 주세요.');
    const definition = {
      schemaVersion: 1,
      definitionVersion: 1,
      sourceId: profile.sourceId,
      tableName: 'uploaded_data',
      label: this.text(body.label, 100),
      aggregation: 'FORMULA',
      column: '*',
      formula,
      unit: formula.unit,
      decimalPlaces: body.decimalPlaces,
      numberNotation: body.numberNotation,
    };
    metricFields(definition, profile);
    return { profile, definition };
  }
  async previewFormula(body: any, actor: number) {
    // Prove source ownership before opening a pinned file, including on a malformed foreign source.
    await this.access.assert('database', body?.sourceId, actor);
    return this.connection.withDuckDBSnapshot(body.sourceId, async () => {
      const { profile, definition } = await this.prepareFormula(body, actor);
      const query = sourceQuery(
        `SELECT ${metricExpression(definition, profile)} AS value FROM source`,
        profile.columns.map(column => column.name),
      );
      const result = await this.connection.queryDuckDB(profile.sourceId, query.sql, query.bindings);
      return { sourceRevision: profile.dataVersion, definition, rows: result.datas };
    });
  }
  async metrics(sourceId: unknown, actor: number) {
    await this.access.assert('database', sourceId, actor, 'read');
    const rows = await this.db
      .getRepository(Metric)
      .find({ where: { databaseId: this.access.id(sourceId), useYn: 'Y' } });
    return rows
      .filter(r => r.definition)
      .map(r => {
        const definition = JSON.parse(r.definition);
        return {
          id: r.id,
          label: metricLabel(definition),
          definitionVersion: definition.definitionVersion,
          ...(definition.where ? { condition: metricCondition(definition) } : {}),
          definition,
        };
      });
  }
  async prepare(
    body: any,
    actor: number,
    frozenDimension?: { businessBasis?: BusinessBasis; rootBusinessBasis?: BusinessBasis },
    authVersion?: number,
    reading?: MetricReading,
  ) {
    const authority = await catalogActorContext(this.db.manager, actor, authVersion);
    const profile = await this.profile(body?.sourceId, actor);
    await this.access.assert('metric', body?.metricId, actor, 'read');
    const row = await this.db
      .getRepository(Metric)
      .findOne({ where: { id: this.access.id(body.metricId) } });
    if (!isSaved(row) || row.databaseId !== profile.sourceId)
      throw new BadRequestException('이 소스의 저장 지표를 선택해 주세요.');
    const definition = JSON.parse(row.definition);
    if (
      !profile.supported ||
      definition.schemaVersion !== 1 ||
      definition.sourceId !== profile.sourceId
    )
      throw new BadRequestException('지표 정의를 확인해 주세요.');
    await resolveBusinessBasis(
      this.db.manager,
      profile.sourceId,
      profile,
      definition.businessBasis,
      metricColumns(definition),
    );
    const rootBasis = frozenDimension
      ? await resolveBusinessBasis(
          this.db.manager,
          profile.sourceId,
          profile,
          frozenDimension.rootBusinessBasis,
          profile.columns.map(column => column.name),
        )
      : await captureBusinessBasis(this.db.manager, profile.sourceId, profile);
    if (!frozenDimension && body.businessBasis !== undefined) {
      if (body.businessBasis === null) {
        if (rootBasis) throw new ConflictException('BUSINESS_BASIS_CHANGED');
      } else {
        const supplied = await resolveBusinessBasis(
          this.db.manager,
          profile.sourceId,
          profile,
          body.businessBasis,
          profile.columns.map(column => column.name),
        );
        await assertBusinessBasisCurrent(this.db.manager, profile.sourceId, profile, supplied);
      }
    }
    const dimensionBasis =
      body.chart === 'number'
        ? undefined
        : frozenDimension
        ? await resolveBusinessBasis(
            this.db.manager,
            profile.sourceId,
            profile,
            frozenDimension.businessBasis,
            [body.dimension],
          )
        : sliceBusinessBasis(rootBasis, [body.dimension]);
    let dateError: unknown;
    try {
      await this.connection.withDuckDBSnapshot(profile.sourceId, async () => {
        for (const basis of [definition.businessBasis, dimensionBasis])
          await validateBasisBusinessDates(profile, basis, (sql, bindings) =>
            this.connection.queryDuckDB(profile.sourceId, sql, bindings),
          );
      });
    } catch (error) {
      dateError = error;
    }
    await assertCatalogActor(this.db.manager, authority);
    await this.access.assert('database', profile.sourceId, actor, 'read');
    await resolveBusinessBasis(
      this.db.manager,
      profile.sourceId,
      profile,
      definition.businessBasis,
      metricColumns(definition),
    );
    if (!frozenDimension)
      await assertBusinessBasisCurrent(this.db.manager, profile.sourceId, profile, rootBasis);
    else
      await resolveBusinessBasis(
        this.db.manager,
        profile.sourceId,
        profile,
        rootBasis,
        profile.columns.map(column => column.name),
      );
    if ((await this.profile(profile.sourceId, actor)).dataVersion !== profile.dataVersion)
      throw new ConflictException('SOURCE_CHANGED');
    await assertCatalogActor(this.db.manager, authority);
    await this.access.assert('database', profile.sourceId, actor, 'read');
    if (dateError) throw dateError;
    const title = this.text(body.title, 300);
    const { widget, dimension } = compileMetricWidget(
      definition,
      profile,
      body.chart,
      body.dimension,
      title,
      dimensionBasis,
      reading,
    );
    const draft = {
      ...(rootBasis ? { businessBasis: rootBasis } : {}),
      databaseId: profile.sourceId,
      title,
      explanation: metricLabel(definition),
      widgets: [widget],
    };
    const snapshot = {
      schemaVersion: 1,
      kind: 'structured-bi',
      sourceId: profile.sourceId,
      dataVersion: profile.dataVersion,
      metricId: row.id,
      definitionVersion: definition.definitionVersion,
      definition,
      dimension: dimension?.name,
      ...(dimension
        ? { dimensionDefinition: dimensionDefinition(profile, dimension, dimensionBasis) }
        : {}),
      chart: body.chart,
    };
    return { draft, snapshot, profile, definition };
  }
  async preview(body: any, actor: number, authVersion?: number) {
    await this.access.assert('database', body?.sourceId, actor, 'read');
    return this.connection.withDuckDBSnapshot(this.access.id(body.sourceId), () =>
      this.previewSnapshot(body, actor, authVersion),
    );
  }
  /** Sources this person may read whose metrics an AI can use. For a file it can also propose the first one. */
  async metricSources(actor: number): Promise<{ id: number; name: string }[]> {
    const sources = (await this.sources(actor)).filter(
      source =>
        source.engine === 'duckdb' ||
        ('databaseMetrics' in source && isSourceEngineAllowed(source.engine)),
    );
    if (!sources.length) return [];
    const saved = await this.db.getRepository(Metric).find({
      where: { databaseId: In(sources.map(({ id }) => id)), useYn: 'Y', definition: Not(IsNull()) },
      select: { id: true, databaseId: true },
    });
    const having = new Set(saved.map(({ databaseId }) => databaseId));
    return sources
      .filter(({ id, engine }) => engine === 'duckdb' || having.has(id))
      .map(({ id, name }) => ({ id, name }));
  }
  /**
   * The value of a saved metric now, for a page that knows only its id. Whoever looks is `actor`: the source
   * is read with their rights and computed as a dashboard block is.
   */
  async metricValues(
    id: unknown,
    group: { by?: unknown; per?: unknown },
    actor: number,
    authVersion?: number,
  ): Promise<MetricValues> {
    return (await this.readMetricValues(id, group, actor, authVersion)).values;
  }
  /** With the time just before the read began, which can be before this call: people share a running read. */
  async readMetricValues(
    id: unknown,
    { by, per }: { by?: unknown; per?: unknown },
    actor: number,
    authVersion?: number,
  ): Promise<{ values: MetricValues; readAt: Date }> {
    const metricId = this.access.id(id);
    if (by !== undefined && (typeof by !== 'string' || !by))
      throw new BadRequestException('by: a column name is needed');
    if (per !== undefined && !METRIC_PERIODS.includes(per as MetricPeriod))
      throw new BadRequestException(`per: one of ${METRIC_PERIODS.join(', ')} is needed`);
    if (per !== undefined && by === undefined)
      throw new BadRequestException('per: a date column in by is needed');
    const group = { by, per } as { by?: string; per?: MetricPeriod };
    try {
      await this.access.assert('metric', metricId, actor, 'read');
    } catch (error) {
      if (await this.lostSource(metricId, actor))
        throw new GoneException({
          code: 'SOURCE_DELETED',
          message: '이 지표의 데이터가 삭제되어 값을 볼 수 없습니다.',
        });
      throw error;
    }
    const saved = await this.db.getRepository(Metric).findOne({ where: { id: metricId } });
    const sourceId = saved.databaseId;
    const stored = saved.definition && JSON.parse(saved.definition);
    const { timeZone, set } = await companyTimeZone(this.db.manager);
    const answer = (values: ValuesRead, inZone: boolean): MetricValues => ({
      ...values,
      calculationChangedAt: saved.calculationChangedAt,
      companyTimeZone: timeZone,
      ...(group.per ? { current: periodOf(new Date(), group.per, timeZone) } : {}),
      ...(inZone ? { timeZone, timeZoneSet: set } : {}),
    });
    if (isDatabaseMetric(stored)) {
      if (saved.useYn !== 'Y')
        throw new BadRequestException('이 소스의 저장 지표를 선택해 주세요.');
      const { values, isInstant, readAt } = await this.databaseValues(
        metricId,
        stored,
        { ...group, timeZone },
        actor,
        authVersion,
      );
      return { values: answer(values, isInstant), readAt };
    }
    const readAt = new Date();
    const { columns } = await this.metricColumns(sourceId, actor);
    const column = group.by === undefined ? undefined : columnNamed(columns, group.by);
    const dated = !!column?.temporal;
    const chart = by === undefined ? 'number' : dated ? 'line' : 'bar';
    const { rows, metric } = await this.connection.withDuckDBSnapshot(
      this.access.id(sourceId),
      () =>
        this.previewSnapshot(
          { sourceId, metricId, chart, dimension: column?.name, title: 'metric' },
          actor,
          authVersion,
          { per: group.per, timeZone },
        ),
    );
    const label = metricLabel(metric, name => columns.find(c => c.name === name)?.label);
    const shown = { ...metric, label };
    const values = this.valuesOf(shown, rows, dated, by !== undefined, value => {
      // DuckDB's decimals, and whole numbers past the safe range, come as text with every digit.
      if (value === null || typeof value === 'string')
        return exactValue(value, metric.decimalPlaces);
      // JSON would turn NaN and Infinity into null, which is a group without data.
      return Number.isFinite(Number(value)) ? Number(value) : String(value);
    });
    const isInstant = dated && countsInZone(column, group.per);
    const named = {
      byLabel: column?.label,
      ...(column?.name === by ? {} : { byName: column.name }),
    };
    return { values: answer({ ...values, ...named }, isInstant), readAt };
  }
  /**
   * Whether the source of a metric was deleted and this person had it: as its owner, or with a right, whose row stays
   * when the right is taken away. Everyone else is told nothing of it.
   */
  private async lostSource(metricId: number, actor: number): Promise<boolean> {
    const { manager } = this.db;
    const metric = await manager.findOneBy(Metric, { id: metricId });
    if (!metric || (await manager.existsBy(Database, { id: metric.databaseId }))) return false;
    if (
      await manager.existsBy(SourceDeleteReceipt, { sourceId: metric.databaseId, actorId: actor })
    )
      return true;
    const member = await manager.findOneBy(EnterpriseMembership, { userId: actor });
    if (!member) return false;
    const { organizationId } = member;
    const right = {
      resourceKind: 'source' as const,
      resourceId: metric.databaseId,
      organizationId,
    };
    const groups = await manager.findBy(EnterpriseGroupMember, { userId: actor });
    return (
      (await manager.existsBy(EnterpriseResourceGrant, { ...right, recipientId: actor })) ||
      manager.existsBy(EnterpriseGroupGrant, {
        ...right,
        groupId: In(groups.map(({ groupId }) => groupId)),
      })
    );
  }
  private valuesOf(
    metric: { label: string; unit: string; decimalPlaces: number },
    rows: any[],
    dated: boolean,
    named: boolean,
    valueOf: (value: any) => number | string | null,
  ): ValuesRead {
    const kept = rows.slice(0, METRIC_ROWS);
    // Read from the newest date back; a page gets them in order, with the rows without a date last.
    const ordered = !dated
      ? kept
      : [
          ...kept.filter(({ dimension }) => dimension !== null).reverse(),
          ...kept.filter(({ dimension }) => dimension === null),
        ];
    return {
      label: metric.label,
      unit: metric.unit || null,
      decimalPlaces: metric.decimalPlaces,
      rows: ordered.map(({ dimension, value }) => ({
        ...(named ? { name: dimension === null ? null : String(dimension) } : {}),
        value: valueOf(value),
      })),
      complete: rows.length <= METRIC_ROWS,
      ...(named ? { byDate: dated } : {}),
    };
  }
  /** As previewSnapshot does for a file, the rights are checked again before a value or an error leaves. */
  private async databaseValues(
    metricId: number,
    metric: DatabaseMetric,
    group: { by?: string; per?: MetricPeriod; timeZone: string },
    actor: number,
    authVersion?: number,
  ): Promise<{ values: ValuesRead; isInstant: boolean; readAt: Date }> {
    const authority = await catalogActorContext(this.db.manager, actor, authVersion);
    const source = await this.databaseSource(metric.sourceId);
    let read: Awaited<ReturnType<typeof readMetric>>, readAt: Date, queryError: unknown;
    try {
      ({ answer: read, startedAt: readAt } = await sharedRead(
        JSON.stringify([source.id, connectionOf(source), metric, group]),
        () => this.connection.readDatabase(source.id, query => readMetric(query, metric, group)),
      ));
    } catch (error) {
      queryError = error;
    }
    await serializeMetadataWork(this.db, async () => {
      await assertCatalogActor(this.db.manager, authority);
      await this.access.assert('database', source.id, actor, 'read');
      await this.access.assert('metric', metricId, actor, 'read');
      const now = await this.db.manager.findOneBy(Database, { id: source.id });
      if (connectionOf(now) !== connectionOf(source)) throw connectionChanged();
    });
    if (queryError) throw queryError;
    if (group.by === undefined && isNotNumber(read.rows[0].value)) throw notNumber();
    const values = this.valuesOf(metric, read.rows, read.dated, group.by !== undefined, value =>
      exactValue(value, metric.decimalPlaces),
    );
    return { values, isInstant: !!read.isInstant, readAt };
  }
  /** The source of the first of these metrics that everyone in `readers` may read. */
  async sharedSourceOf(metricIds: number[], readers: number[]): Promise<number | null> {
    for (const id of metricIds) {
      const metric = await this.db.manager.findOne(Metric, { where: { id } });
      if (!metric || !isSaved(metric)) continue;
      const may = await Promise.all(
        readers.map(reader => this.mayReadSourceOf(metric, reader, this.db.manager)),
      );
      if (may.every(Boolean)) return metric.databaseId;
    }
    return null;
  }
  /** Whether `actor` may read a saved metric's values now, with the checks a read of them makes. */
  async canReadMetric(metricId: number, actor: number, manager = this.db.manager) {
    const metric = await manager.findOne(Metric, { where: { id: metricId } });
    return !!metric && isSaved(metric) && this.mayReadSourceOf(metric, actor, manager);
  }
  /** The same for a number that was kept of it: that one stays when the metric is deleted. */
  async canReadKeptNumber(metricId: number, actor: number) {
    const { manager } = this.db;
    const metric = await manager.findOne(Metric, { where: { id: metricId } });
    return !!metric?.definition && this.mayReadSourceOf(metric, actor, manager);
  }
  private async mayReadSourceOf(metric: Metric, actor: number, manager: EntityManager) {
    try {
      await this.access.assert('database', metric.databaseId, actor, 'read', manager);
      await this.access.assert('metric', metric.id, actor, 'read', manager);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }
  /** What the file of this profile calls the columns that got another name in the data. */
  fileHeaders(profile: { sourceId: number; dataVersion: string }): ReadonlyMap<string, string> {
    const cached = this.profiles.get(profile.sourceId);
    return cached?.version === profile.dataVersion ? cached.headers : new Map();
  }
  /**
   * The columns a metric can be grouped by, as the source catalog declares them: a text may be a date there. One
   * that nobody has named there goes by its header in the uploaded file.
   */
  async metricColumns(sourceId: unknown, actor: number) {
    const profile = await this.profile(sourceId, actor);
    const basis = await captureBusinessBasis(this.db.manager, profile.sourceId, profile);
    return {
      name: profile.name as string,
      columns: this.withHeaders(profile, basis) as LabelledColumn[],
    };
  }
  private withHeaders(profile: any, basis?: BusinessBasis): any[] {
    const headers = this.fileHeaders(profile);
    return businessProfile(profile, basis).columns.map(column => {
      const { name, label = name } = column;
      const header = headers.get(name);
      return label === name && header ? { ...column, label: header } : column;
    });
  }
  /** What people call the columns of these sources. A source that cannot be read now, or not soon, goes without. */
  async columnLabels(sourceIds: number[], actor: number) {
    const known = await this.knownColumns(sourceIds, actor);
    return (sourceId: number, column: string) =>
      known.get(sourceId)?.find(({ name }) => name === column)?.label;
  }
  private async knownColumns(sourceIds: number[], actor: number) {
    const known = new Map<number, LabelledColumn[]>();
    let isLate = false;
    const late = wait(LABELS_WAIT_MS, [], { ref: false }).finally(() => (isLate = true));
    // Those that need no file worker first. The rest one by one, so that at most one is left running.
    const ids = [...new Set(sourceIds)].sort(
      (one, other) => Number(this.profiles.has(other)) - Number(this.profiles.has(one)),
    );
    for (const id of ids) {
      if (isLate) break;
      known.set(id, await Promise.race([this.labelledColumns(id, actor), late]));
    }
    return known;
  }
  private labelledColumns(sourceId: number, actor: number) {
    const key = `${sourceId}:${actor}`;
    const running = this.labelReads.get(key);
    if (running) return running;
    const started = this.metricColumns(sourceId, actor)
      .then(
        ({ columns }) => columns,
        () => [],
      )
      .finally(() => this.labelReads.delete(key));
    this.labelReads.set(key, started);
    return started;
  }
  /** Saved metrics with what people read for their columns. */
  async withColumnLabels<T extends { databaseId: number; expression: string; groupBy?: string }>(
    metrics: T[],
    actor: number,
  ): Promise<(T & { columnLabel?: string; groupByLabel?: string })[]> {
    const known = await this.knownColumns(
      metrics.map(({ databaseId }) => databaseId),
      actor,
    );
    const labelOf = (sourceId: number, column: string) => {
      const columns = known.get(sourceId) ?? [];
      const found = columns.find(({ name }) => name === column);
      return found && shownName(found, columns);
    };
    return metrics.map(metric => ({
      ...metric,
      columnLabel: labelOf(metric.databaseId, metric.expression),
      groupByLabel: labelOf(metric.databaseId, metric.groupBy),
    }));
  }
  /**
   * Whether this person may make a metric on a source, as createMetric and its route check it, and whom to ask
   * otherwise. `columns` are those of a file, labelled for people; null for a company database, which has tables. Not
   * `supported` is a source that no metric can be saved on.
   */
  async metricMaking(sourceId: unknown, actor: number) {
    const id = this.access.id(sourceId);
    const { edit } = await this.access.sourceCapabilities(id, actor);
    const { name, columns } = await this.metricColumns(id, actor);
    const { manager } = this.db;
    const source = await manager.findOneBy(Database, { id });
    const [owner, member] = await Promise.all([
      manager.findOneBy(User, { id: source.ownerId }),
      manager.findOneBy(EnterpriseMembership, { userId: actor }),
    ]);
    const mayWrite = member ? roleAllows(member.role, 'write') : !isManagedMode();
    const ofDatabase = hasDatabaseMetrics(source);
    const supported = ofDatabase || source.engine === 'duckdb';
    return {
      name,
      owner: owner?.userId ?? null,
      supported,
      canMake: supported && edit && mayWrite,
      columns: ofDatabase
        ? null
        : columns.map(column => ({ ...column, label: shownName(column, columns) })),
    };
  }
  private async previewSnapshot(
    body: any,
    actor: number,
    authVersion?: number,
    reading?: MetricReading,
  ) {
    const authority = await catalogActorContext(this.db.manager, actor, authVersion);
    const { draft, snapshot, profile, definition } = await this.prepare(
      body,
      actor,
      undefined,
      authVersion,
      reading,
    );
    let rows: any, queryError: unknown;
    try {
      rows = (
        await this.connection.queryDuckDB(
          profile.sourceId,
          sourceQuery(
            draft.widgets[0].sql,
            [],
            [],
            undefined,
            [],
            [],
            undefined,
            undefined,
            undefined,
            draft.businessBasis,
          ).sql,
        )
      ).datas;
    } catch (error) {
      queryError = error;
    }
    await serializeMetadataWork(this.db, async () => {
      await assertCatalogActor(this.db.manager, authority);
      await this.access.assert('database', profile.sourceId, actor, 'read');
      await this.access.assert('metric', snapshot.metricId, actor, 'read');
      await assertBusinessBasisCurrent(
        this.db.manager,
        profile.sourceId,
        profile,
        draft.businessBasis,
      );
    });
    if ((await this.profile(profile.sourceId, actor)).dataVersion !== profile.dataVersion)
      throw new ConflictException('SOURCE_CHANGED');
    await assertCatalogActor(this.db.manager, authority);
    await this.access.assert('database', profile.sourceId, actor, 'read');
    if (queryError) throw queryError;
    return {
      rows,
      metric: definition,
      ...(definition.where ? { condition: metricCondition(definition) } : {}),
      sourceRevision: profile.dataVersion,
      definitionVersion: snapshot.definitionVersion,
      sqlGenerated: true,
      limit: 500,
      complete: body.chart === 'number',
    };
  }
  async save(body: any, actor: number, authVersion?: number) {
    // UC051 bypass guard: a new dashboard minted from a source stays source-owner only, even for
    // an edit grantee, so a granted read/edit cannot turn a foreign source into an artifact the
    // actor then owns with default publish/export rights. Explore and metric/metadata edits are
    // the only granted source capabilities in this slice.
    await this.access.assert('database', body?.sourceId, actor);
    const { draft, snapshot } = await this.prepare(body, actor, undefined, authVersion);
    return (
      await this.dashboards.save(
        { draft },
        actor,
        snapshot,
        undefined,
        undefined,
        false,
        [],
        undefined,
        authVersion,
      )
    ).data;
  }
  private async editorState(id: unknown, actor: number) {
    await this.access.assert('dashboard', id, actor);
    const dashboardId = this.access.id(id);
    const analysis = (await this.dashboards.analysis(dashboardId, actor, true)).data;
    const profile = await this.profile(analysis.databaseId, actor);
    if (!profile.supported)
      throw new BadRequestException('서버에 저장한 DuckDB 파일 대시보드를 선택해 주세요.');
    const metrics = await this.metrics(profile.sourceId, actor);
    const row = await this.db.getRepository(Dashboard).findOne({ where: { id: dashboardId } });
    const snapshot = row.structuredDefinition ? JSON.parse(row.structuredDefinition) : null;
    const definitions =
      snapshot?.schemaVersion === 2 && snapshot.kind === 'structured-bi-dashboard'
        ? snapshot.items
        : snapshot?.schemaVersion === 1 && snapshot.kind === 'structured-bi'
        ? [snapshot]
        : [];
    const layout = row.layout ? JSON.parse(row.layout) : [];
    const items = analysis.widgets.map((widget, index) => {
      const stored = definitions?.[index];
      const metricAvailable = !!stored?.metricId && metrics.some(m => m.id === stored.metricId);
      const chart =
        widget.type === 'BOARD_NUMERIC' ? 'number' : widget.type === 'CHART_LINE' ? 'line' : 'bar';
      const sizes = analysis.layoutSizes?.[index];
      return {
        key: widget.blockId || stored?.key || `existing-${index}`,
        kind: metricAvailable ? 'metric' : 'existing',
        title: widget.title,
        ...(stored?.metricId ? { metricId: stored.metricId, metricAvailable } : {}),
        ...(stored?.definition?.where ? { condition: metricCondition(stored.definition) } : {}),
        chart,
        dimension: stored?.dimension,
        unit: (widget.suffix || '').trim(),
        decimalPlaces: widget.decimalPlaces ?? 0,
        numberNotation: widget.numberNotation === 'compact' ? 'compact' : 'plain',
        width: sizes?.width ?? (layout[index]?.w === 6 ? 6 : 12),
        savedDefinition: widget,
        height:
          sizes?.height ??
          ([3, 5, 7].includes(layout[index]?.h) ? layout[index].h : chart === 'number' ? 3 : 5),
        ...(analysis.responsiveLayouts
          ? {
              layouts: Object.fromEntries(
                Object.entries(analysis.responsiveLayouts).map(([name, values]: [string, any]) => [
                  name,
                  values[widget.blockId],
                ]),
              ),
            }
          : {}),
      };
    });
    return {
      dashboardId,
      title: analysis.title,
      sourceId: profile.sourceId,
      revision: analysis.revision,
      profile,
      metrics,
      items,
      analysis,
      definitions,
    };
  }
  async editor(id: unknown, actor: number) {
    const state = await this.editorState(id, actor);
    return {
      dashboardId: state.dashboardId,
      title: state.title,
      sourceId: state.sourceId,
      revision: state.revision,
      profile: state.profile,
      metrics: state.metrics,
      items: state.items,
    };
  }
  private async compileEditor(id: unknown, body: any, actor: number) {
    const state = await this.editorState(id, actor);
    if (typeof body?.expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedRevision))
      throw new BadRequestException('대시보드를 다시 불러와 주세요.');
    if (state.revision !== body.expectedRevision)
      throw new ConflictException(
        '대시보드가 다른 화면에서 변경되었습니다. 작성 중인 내용을 확인하고 다시 불러와 주세요.',
      );
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 6)
      throw new BadRequestException('차트는 1~6개까지 저장할 수 있습니다.');
    const title = this.text(body.title, 300);
    const keys = new Set<string>();
    const widgets = [];
    const snapshots = [];
    const layoutSizes = [];
    const preserveSizeIds: string[] = [];
    for (const item of body.items) {
      if (
        !item ||
        typeof item.key !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(item.key) ||
        keys.has(item.key)
      )
        throw new BadRequestException('차트 식별자를 확인해 주세요.');
      keys.add(item.key);
      if (item.layouts !== undefined) validateBlockLayouts(item.layouts);
      const originalIndex = state.items.findIndex(original => original.key === item.key);
      const originalItem = state.items[originalIndex];
      if (originalItem && item.width === originalItem.width && item.height === originalItem.height)
        preserveSizeIds.push(state.analysis.widgets[originalIndex].blockId);
      if (
        item.copyOf !== undefined &&
        (item.kind !== 'existing' ||
          typeof item.copyOf !== 'string' ||
          item.copyOf === item.key ||
          state.items.some(original => original.key === item.key) ||
          !state.items.some(original => original.key === item.copyOf))
      )
        throw new BadRequestException('복제할 기존 차트를 확인해 주세요.');
      if (![6, 12].includes(item.width) || ![3, 5, 7].includes(item.height))
        throw new BadRequestException('차트 크기를 확인해 주세요.');
      if (
        typeof item.unit !== 'string' ||
        item.unit.length > 12 ||
        !Number.isInteger(item.decimalPlaces) ||
        item.decimalPlaces < 0 ||
        item.decimalPlaces > 6 ||
        !['plain', 'compact'].includes(item.numberNotation)
      )
        throw new BadRequestException('차트 표시 형식을 확인해 주세요.');
      let widget;
      let snapshot;
      if (item.kind === 'metric') {
        const storedDimension = state.definitions[originalIndex];
        const preserveDimension =
          originalItem &&
          originalItem.metricId === item.metricId &&
          originalItem.dimension === item.dimension;
        const prepared = await this.prepare(
          {
            sourceId: state.sourceId,
            metricId: item.metricId,
            chart: item.chart,
            dimension: item.dimension,
            title: item.title,
          },
          actor,
          preserveDimension
            ? {
                businessBasis: storedDimension?.dimensionDefinition?.businessBasis,
                rootBusinessBasis: state.analysis.businessBasis,
              }
            : undefined,
        );
        const { timeGrain } = state.analysis.widgets[originalIndex] ?? {};
        widget = {
          ...prepared.draft.widgets[0],
          ...(timeGrain && item.chart === 'line' && originalItem.dimension === item.dimension
            ? { timeGrain }
            : {}),
        };
        snapshot = prepared.snapshot;
      } else if (item.kind === 'existing') {
        const index = state.items.findIndex(original => original.key === (item.copyOf ?? item.key));
        const original = state.items[index];
        if (!original || item.chart !== original.chart || item.dimension !== original.dimension)
          throw new BadRequestException(
            '기존 SQL 차트의 표현을 바꾸려면 저장 지표를 선택해 주세요.',
          );
        widget = { ...state.analysis.widgets[index], title: this.text(item.title, 300) };
        snapshot = state.definitions?.[index] || {};
      } else if (item.kind === 'draft') {
        const validated = validateDraft({
          databaseId: state.sourceId,
          title,
          explanation: '',
          widgets: [item.definition],
        }).widgets[0];
        const chart =
          validated.type === 'BOARD_NUMERIC'
            ? 'number'
            : validated.type === 'CHART_LINE'
            ? 'line'
            : 'bar';
        if (item.chart !== chart) throw new BadRequestException('AI 차트 종류를 확인해 주세요.');
        widget = { ...validated, title: this.text(item.title, 300) };
        snapshot =
          originalIndex >= 0 && validated.sql === state.analysis.widgets[originalIndex].sql
            ? state.definitions?.[originalIndex] || {}
            : {};
      } else throw new BadRequestException('차트 종류를 확인해 주세요.');
      widget = {
        ...widget,
        ...(state.items.some(original => original.key === item.key)
          ? {
              blockId:
                state.analysis.widgets[state.items.findIndex(original => original.key === item.key)]
                  .blockId,
            }
          : { blockId: undefined }),
        decimalPlaces: item.decimalPlaces,
        suffix: item.unit ? ' ' + item.unit : '',
        numberNotation: item.numberNotation === 'plain' ? 'full' : 'compact',
      };
      widgets.push(widget);
      layoutSizes.push({ width: item.width, height: item.height });
      snapshots.push({
        ...snapshot,
        key: item.key,
        chart: item.chart,
        dimension: item.dimension,
        presentation: {
          unit: item.unit,
          decimalPlaces: item.decimalPlaces,
          numberNotation: item.numberNotation,
        },
      });
    }
    const draft = validateDraft({
      databaseId: state.sourceId,
      title,
      explanation: state.analysis.explanation,
      widgets,
      layoutSizes,
    });
    const snapshot = {
      schemaVersion: 2,
      kind: 'structured-bi-dashboard',
      sourceId: state.sourceId,
      dataVersion: state.profile.dataVersion,
      items: snapshots,
    };
    let bottom = Math.max(
      0,
      ...Object.values(state.analysis.blockLayouts || {}).map((g: any) => g.y + g.h),
    );
    const desktop = body.items.map(item => {
      const previous = state.analysis.blockLayouts?.[item.key];
      if (previous) return previous;
      const rect = { x: 0, y: bottom, w: item.width, h: item.height };
      bottom += rect.h;
      return rect;
    });
    const layouts = responsiveLayouts(
      body.items.map(item => item.key),
      desktop,
      state.analysis.responsiveLayouts,
      body.items.map(item => item.layouts),
    );
    return {
      draft,
      snapshot,
      dashboardId: state.dashboardId,
      expectedRevision: body.expectedRevision,
      preserveSizeIds,
      layoutEdits: body.items.map(item => item.layouts),
      layouts,
    };
  }
  async editorPreview(id: unknown, body: any, actor: number) {
    const { draft, layouts } = await this.compileEditor(id, body, actor);
    return {
      ...(await this.dashboards.preview({ draft, includeTrends: true }, actor)).data,
      responsiveLayouts: layouts,
    };
  }
  async editorAi(
    id: unknown,
    body: any,
    actor: number,
    signal: AbortSignal | undefined,
    epoch: number,
  ): Promise<EditorAiResponse> {
    // UC-014: ownership, revision and the whole-draft compile always run before any provider call.
    const compiled = await this.compileEditor(id, body, actor);
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 2000)
      throw new BadRequestException('변경 요청을 확인해 주세요.');
    if (body.editMode !== undefined && !['auto', 'content', 'layout'].includes(body.editMode))
      throw new BadRequestException('AI 변경 목적을 확인해 주세요.');
    const selection = body.selectedKey;
    // An empty selection means "no target"; any other defined value must be a known block key.
    if (selection !== undefined && selection !== null && typeof selection !== 'string')
      throw new BadRequestException('수정할 블록을 선택해 주세요.');
    const hasSelection = typeof selection === 'string' && selection.length > 0;
    let index = hasSelection ? body.items.findIndex(item => item.key === selection) : -1;
    if (hasSelection && index < 0) throw new BadRequestException('수정할 블록을 선택해 주세요.');
    // UC-015: a confirmation key is a hint only; an unknown or mistyped key never reaches a provider.
    const choice = body.targetChoiceKey;
    if (choice !== undefined && choice !== null && typeof choice !== 'string')
      throw new BadRequestException('선택할 블록 후보를 확인해 주세요.');
    const hasChoice = typeof choice === 'string' && choice.length > 0;
    if (hasChoice && !body.items.some(item => item.key === choice))
      throw new BadRequestException('선택할 블록 후보를 확인해 주세요.');
    const requestedMode: 'auto' | 'content' | 'layout' = body.editMode ?? 'content';
    // A question without a target can only become an explicit save or a clarification.
    if (!hasSelection && requestedMode !== 'auto')
      throw new BadRequestException('수정할 블록을 선택해 주세요.');
    let editMode: 'content' | 'layout' = requestedMode === 'auto' ? 'content' : requestedMode;
    let prompt: string = body.prompt;
    let saveRequested = false;
    let publicationRequested = false;
    let targetKey: string | null = hasSelection ? (selection as string) : null;
    if (requestedMode === 'auto') {
      if (!Object.prototype.hasOwnProperty.call(layoutColumns, body.layoutMode))
        throw new BadRequestException('편집할 화면 폭을 확인해 주세요.');
      // Classifying, then at most one layout call or a draft with one correction.
      await this.dashboards.assertAiCalls({ userId: actor, epoch, feature: 'bi-editor' }, 3);
      const plan = await this.dashboards.classifyBlockIntent(body.prompt, signal, {
        userId: actor,
        epoch,
        feature: 'bi-editor',
      });
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
      if (plan.intent === 'clarify') return { editMode: 'clarify' as const, saveRequested: false };
      if (plan.intent === 'save') {
        // Explicit save: preview the current draft only. Persisting stays with the existing save API.
        const preview = (
          await this.dashboards.preview({ draft: compiled.draft, includeTrends: true }, actor)
        ).data;
        if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
        return {
          editMode: 'save' as const,
          saveRequested: true,
          preview: { ...preview, responsiveLayouts: compiled.layouts },
          ...(plan.publicationRequested === true ? { publicationRequested: true as const } : {}),
        };
      }
      // UC-016: a bounded batch resolves every target before one sequential staged generation.
      if (plan.intent === 'batch')
        return this.batchBlocks(id, body, actor, epoch, signal, compiled, plan);
      // UC-015: the original question selects the target; the previous selection is context only.
      const resolution = resolveBlockTarget({
        prompt: body.prompt,
        items: body.items.map(item => ({ key: item.key, title: item.title })),
        selectedKey: hasSelection ? selection : null,
        targetChoiceKey: hasChoice ? choice : null,
      });
      if (resolution.kind === 'ambiguous')
        return {
          editMode: 'clarify' as const,
          saveRequested: false,
          targetCandidates: resolution.candidates,
        };
      targetKey = resolution.key;
      index = body.items.findIndex(item => item.key === resolution.key);
      editMode = plan.intent;
      prompt = plan.editPrompt;
      saveRequested = plan.saveRequested;
      publicationRequested = plan.publicationRequested === true;
    }
    if (!targetKey || index < 0) throw new BadRequestException('수정할 블록을 선택해 주세요.');
    if (editMode === 'layout') {
      if (!Object.prototype.hasOwnProperty.call(layoutColumns, body.layoutMode))
        throw new BadRequestException('편집할 화면 폭을 확인해 주세요.');
      const layoutMode = body.layoutMode as LayoutSize;
      const rect = await this.dashboards.proposeBlockLayout(
        {
          selectedKey: targetKey,
          mode: layoutMode,
          blocks: body.items.map(item => ({
            key: item.key,
            title: item.title,
            rect: compiled.layouts[layoutMode][item.key],
          })),
          prompt,
        },
        signal,
        { userId: actor, epoch, feature: 'bi-editor' },
      );
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
      const item = {
        ...body.items[index],
        layouts: { ...body.items[index].layouts, [layoutMode]: rect },
      };
      const next = await this.compileEditor(
        id,
        { ...body, items: body.items.map((original, i) => (i === index ? item : original)) },
        actor,
      );
      const preview = (
        await this.dashboards.preview({ draft: next.draft, includeTrends: true }, actor)
      ).data;
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
      return {
        item,
        editMode: 'layout' as const,
        saveRequested,
        targetKey,
        preview: { ...preview, responsiveLayouts: next.layouts },
        ...(publicationRequested ? { publicationRequested: true as const } : {}),
      };
    }
    const result = await this.dashboards.generate(
      {
        dashboardId: compiled.dashboardId,
        databaseId: compiled.draft.databaseId,
        currentDraft: compiled.draft,
        selectedWidget: index,
        requireSelectedChange: true,
        renameOnly: /(?:제목|이름)\s*만/.test(body.prompt),
        prompt,
      },
      actor,
      signal,
      epoch,
    );
    if (result.status !== 'SUCCESS' || !('data' in result))
      throw new BadRequestException(
        'AI 변경을 적용하지 못했습니다. 초안은 유지됩니다. 다시 요청해 주세요.',
      );
    const generated = validateDraft(result.data);
    const widget = generated.widgets[index];
    if (!widget) throw new BadRequestException('AI 변경 결과를 확인해 주세요.');
    const item = {
      ...body.items[index],
      kind: 'draft',
      copyOf: undefined,
      title: widget.title,
      chart:
        widget.type === 'BOARD_NUMERIC' ? 'number' : widget.type === 'CHART_LINE' ? 'line' : 'bar',
      unit: (widget.suffix || '').trim(),
      decimalPlaces: widget.decimalPlaces ?? 0,
      numberNotation: widget.numberNotation === 'compact' ? 'compact' : 'plain',
      definition: widget,
    };
    if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
    // Recompile only the selected replacement. Recheck revision and all presentation constraints.
    const next = await this.compileEditor(
      id,
      {
        ...body,
        items: body.items.map((original, i) => (i === index ? item : original)),
      },
      actor,
    );
    const preview = (
      await this.dashboards.preview({ draft: next.draft, includeTrends: true }, actor)
    ).data;
    if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
    return {
      item,
      editMode: 'content' as const,
      saveRequested,
      targetKey,
      preview: { ...preview, responsiveLayouts: next.layouts },
      ...(publicationRequested ? { publicationRequested: true as const } : {}),
    };
  }
  async saveEditor(id: unknown, body: any, actor: number) {
    const { draft, snapshot, dashboardId, expectedRevision, preserveSizeIds, layoutEdits } =
      await this.compileEditor(id, body, actor);
    return (
      await this.dashboards.save(
        { draft, dashboardId, expectedRevision },
        actor,
        snapshot,
        undefined,
        undefined,
        false,
        preserveSizeIds,
        layoutEdits,
      )
    ).data;
  }

  /**
   * A structured failure the screen can act on: stage, plus the 1-based position
   * of the block in the current items when the target is known. `message` is
   * sanitized: provider and SQL errors never leave the server (BR-016-04).
   */
  private batchFailure(stage: BatchFailureStage, position?: number) {
    return new BadRequestException({
      batchFailure: { stage, ...(position === undefined ? {} : { position }) },
      message: BATCH_FAILURE_MESSAGES[stage],
    });
  }

  /**
   * UC-016 bounded batch. Every target is resolved deterministically against the
   * question before any provider call, each change is generated, compiled and
   * merged into a request-local staged item list, and one whole preview is
   * returned. Nothing is written; saving stays with the existing save API.
   */
  private async batchBlocks(
    id: unknown,
    body: any,
    actor: number,
    epoch: number,
    signal: AbortSignal | undefined,
    compiled: { dashboardId: number; draft: any; layouts: any },
    plan: BatchEditPlan,
  ) {
    const layoutMode = body.layoutMode as LayoutSize;
    const actions: BatchBlockAction[] = plan.actions;
    const items: any[] = body.items.map((item: any) => ({ ...item }));
    const targets: {
      key: string;
      index: number;
      position: number;
      editMode: 'content' | 'layout';
      prompt: string;
    }[] = [];
    const seen = new Set<string>();
    if (actions.length < MIN_BATCH_ACTIONS || actions.length > MAX_BATCH_ACTIONS)
      throw this.batchFailure('target');
    for (const action of actions) {
      // BR-016-01: the reference must be a literal span of the original question.
      if (!body.prompt.includes(action.targetPrompt)) throw this.batchFailure('target');
      const resolution = resolveBlockTarget({
        prompt: action.targetPrompt,
        items: items.map(item => ({ key: item.key, title: item.title })),
        selectedKey: null,
        targetChoiceKey: null,
      });
      if (resolution.kind !== 'resolved') throw this.batchFailure('target');
      const index = items.findIndex(item => item.key === resolution.key);
      if (index < 0) throw this.batchFailure('target');
      // A duplicate block is a known block: report its 1-based current position.
      if (seen.has(resolution.key)) throw this.batchFailure('target', index + 1);
      seen.add(resolution.key);
      targets.push({
        key: resolution.key,
        index,
        position: index + 1,
        editMode: action.editMode,
        prompt: action.editPrompt,
      });
    }
    // A layout block makes one model call, a content block up to two (the draft is retried once with a
    // correction). Refuse before the first when the day's calls cannot cover them, instead of dying
    // half-spent.
    await this.dashboards.assertAiCalls(
      { userId: actor, epoch, feature: 'bi-editor' },
      targets.reduce((calls, target) => calls + (target.editMode === 'layout' ? 1 : 2), 0),
    );
    let current = compiled;
    const changes: { targetKey: string; editMode: 'content' | 'layout'; item: any }[] = [];
    for (const target of targets) {
      try {
        if (target.editMode === 'layout') {
          const rect = await this.dashboards.proposeBlockLayout(
            {
              selectedKey: target.key,
              mode: layoutMode,
              blocks: items.map(item => ({
                key: item.key,
                title: item.title,
                rect: current.layouts[layoutMode][item.key],
              })),
              prompt: target.prompt,
            },
            signal,
            { userId: actor, epoch, feature: 'bi-editor' },
          );
          if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
          items[target.index] = {
            ...items[target.index],
            layouts: { ...items[target.index].layouts, [layoutMode]: rect },
          };
        } else {
          const result = await this.dashboards.generate(
            {
              dashboardId: current.dashboardId,
              databaseId: current.draft.databaseId,
              currentDraft: current.draft,
              selectedWidget: target.index,
              prompt: target.prompt,
            },
            actor,
            signal,
            epoch,
          );
          if (result.status !== 'SUCCESS' || !('data' in result))
            throw new Error('BATCH_GENERATION_UNAVAILABLE');
          const generated = validateDraft(result.data);
          const generatedWidget = generated.widgets[target.index];
          if (!generatedWidget) throw new Error('BATCH_GENERATION_UNAVAILABLE');
          // BR-016-02: formatting-only requests must not silently rename copied KPIs.
          // The action prompt excludes the target reference; names in a title are data.
          const rename = explicitRenameRequested(target.prompt);
          const widget = {
            ...generatedWidget,
            title: rename ? generatedWidget.title : items[target.index].title,
          };
          items[target.index] = {
            ...items[target.index],
            kind: 'draft',
            copyOf: undefined,
            title: widget.title,
            chart:
              widget.type === 'BOARD_NUMERIC'
                ? 'number'
                : widget.type === 'CHART_LINE'
                ? 'line'
                : 'bar',
            unit: (widget.suffix || '').trim(),
            decimalPlaces: widget.decimalPlaces ?? 0,
            numberNotation: widget.numberNotation === 'compact' ? 'compact' : 'plain',
            definition: widget,
          };
        }
        if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
        // Recheck ownership, revision, definitions and layout bounds on the staged draft.
        current = await this.compileEditor(id, { ...body, items }, actor);
        changes.push({
          targetKey: target.key,
          editMode: target.editMode,
          item: items[target.index],
        });
      } catch (error) {
        if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
        if (isBatchControlError(error)) throw error;
        throw this.batchFailure('change', target.position);
      }
    }
    let preview;
    try {
      preview = (
        await this.dashboards.preview({ draft: current.draft, includeTrends: true }, actor)
      ).data;
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
    } catch (error) {
      if (signal?.aborted) throw new Error('LLM_REQUEST_ABORTED');
      if (isBatchControlError(error)) throw error;
      throw this.batchFailure('preview');
    }
    return {
      editMode: 'batch' as const,
      saveRequested: plan.saveRequested,
      changes,
      preview: { ...preview, responsiveLayouts: current.layouts },
      ...(plan.publicationRequested === true ? { publicationRequested: true as const } : {}),
    };
  }
}
