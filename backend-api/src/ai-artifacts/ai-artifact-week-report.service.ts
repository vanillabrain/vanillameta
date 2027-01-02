import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { z } from 'zod';
import { BiService } from '../bi/bi.service';
import { isNotNumber, notNumber } from '../bi/database-metric';
import { lockSourceActor, sourceWriteTransaction } from '../database/source-write-lock';
import { companyTimeZone, weekOf } from '../enterprise/company-time';
import { Metric } from '../metric/entities/metric.entity';
import { lockMetricSources, lockMetricWrite } from '../metric/metric-write-lock';
import { ReportActor, reportId } from '../reports/report-contract';
import { User } from '../user/entities/user.entity';
import {
  assertMayWrite,
  mayWrite,
  openArtifact,
  openLinks,
  openShares,
} from './ai-artifact-access';
import { AiArtifact } from './ai-artifact.entity';
import { metricsNamedBy } from './ai-artifact-metrics';
import { AiArtifactWeekReport } from './ai-artifact-week-report.entity';
import { recordArtifactEvent } from './ai-artifact-week.entity';
import { lockArtifact } from './ai-artifacts.service';
import { metricLabel } from '../bi/metric-condition';

const weekSchema = z.string().date();
export const reportedMetricSchema = z
  .object({
    metricId: z.number().int().positive().max(2_147_483_647),
    dateColumn: z.string().min(1).max(255),
  })
  .strict();
export type ReportedMetric = z.infer<typeof reportedMetricSchema>;

export type WeekReport = ReportedMetric & {
  week: string;
  /** What people call the date column, when it has such a name and that is known now. */
  dateColumnLabel?: string;
  label: string;
  unit: string | null;
  decimalPlaces: number;
  value: number | string | null;
  /** The week had not ended when the number was read. */
  inProgress: boolean;
  reportedAt: string;
  /** The login ID; null once that account is deleted. */
  reportedBy: string | null;
  timeZone: string;
  /** The metric is calculated in another way now. */
  calculationChanged: boolean;
  /** Its number stays, and it cannot be reported again. */
  metricDeleted: boolean;
};

/** What an MCP connection adds: its organization, and its own check inside the write. */
export type WeekReportOptions = {
  expectedOrganizationId?: number;
  beforeAccess?: (manager: EntityManager) => Promise<void>;
};

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('보고할 지표와 주를 확인해 주세요.');
  return parsed.data;
}

/** Another day of the week is refused rather than read as a week without reports. */
export function parseWeek(input: unknown): string {
  const day = parse(weekSchema, input);
  const monday = weekOf(new Date(`${day}T00:00:00Z`), 'UTC');
  if (day !== monday)
    throw new BadRequestException({
      code: 'WEEK_NOT_MONDAY',
      message: `주는 월요일 날짜로 적어 주세요. ${day}이 들어 있는 주는 ${monday}입니다.`,
    });
  return day;
}

function weekBefore(week: string) {
  const monday = new Date(`${week}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - 7);
  return monday.toISOString().slice(0, 10);
}

const definitionOf = (metric: Metric) => JSON.parse(metric.definition);
const versionOf = (metric: Metric): number | null => definitionOf(metric).definitionVersion ?? null;

const changedMeanwhile = () =>
  new ConflictException({
    code: 'METRIC_CHANGED',
    message: '숫자를 읽는 사이 지표의 계산법이나 회사 시간대가 바뀌었습니다. 다시 보고해 주세요.',
  });

/** The artifact can be opened but not changed by whoever wants to report in it. */
export class EditRightsException extends ForbiddenException {
  constructor() {
    super('아티팩트를 고칠 수 있는 사람만 보고할 수 있습니다.');
  }
}

/** The numbers people reported for a week in an artifact, for the screen and for MCP. */
@Injectable()
export class AiArtifactWeekReportService {
  constructor(private readonly db: DataSource, private readonly bi: BiService) {}

  /** The weeks that can be reported now. */
  async weeks() {
    const { timeZone } = await companyTimeZone(this.db.manager);
    const current = weekOf(new Date(), timeZone);
    return { current, previous: weekBefore(current) };
  }

  /** Reads no company database. `hidden` counts the metrics whose numbers the actor may not see. */
  async list(
    rawId: string,
    actor: ReportActor,
    { expectedOrganizationId, week }: WeekReportOptions & { week?: string } = {},
  ) {
    const id = parse(reportId, rawId);
    const { manager } = this.db;
    // The rights are read after the numbers and the names, so that nothing saved after they ended gets out.
    const rows = await manager.find(AiArtifactWeekReport, {
      where: { artifactId: id, ...(week === undefined ? {} : { week: parseWeek(week) }) },
      order: { week: 'DESC', metricId: 'ASC', dateColumn: 'ASC' },
    });
    const metricIds = [...new Set(rows.map(row => row.metricId))];
    const sources = new Map(
      (await manager.findBy(Metric, { id: In(metricIds) })).map(metric => [
        metric.id,
        metric.databaseId,
      ]),
    );
    const labelOf = await this.bi.columnLabels([...sources.values()], actor.id);
    await this.assertOpen(manager, id, actor.id, { expectedOrganizationId });
    const readable: number[] = [];
    for (const metricId of metricIds)
      if (await this.bi.canReadKeptNumber(metricId, actor.id)) readable.push(metricId);
    const reports = await this.shown(
      manager,
      rows.filter(row => readable.includes(row.metricId)),
    );
    const { timeZone, set } = await companyTimeZone(manager);
    return {
      currentWeek: weekOf(new Date(), timeZone),
      timeZone,
      timeZoneSet: set,
      canReport:
        (await openArtifact(manager, actor.id, id, 'edit').getExists()) &&
        (await mayWrite(manager, actor.id)),
      reports: reports.map(report => ({
        ...report,
        dateColumnLabel: labelOf(sources.get(report.metricId), report.dateColumn),
      })),
      hidden: metricIds.length - readable.length,
    };
  }

  /**
   * Reads the number of the week with the rights of the actor and keeps it. The company database is read before any
   * lock is taken, so everything that could have changed meanwhile is checked again under the locks.
   */
  async report(
    rawId: string,
    rawWeek: unknown,
    input: unknown,
    actor: ReportActor,
    options: WeekReportOptions = {},
  ): Promise<{ report: WeekReport; kept: 'this' | 'newer' }> {
    const id = parse(reportId, rawId);
    const week = parseWeek(rawWeek);
    const { metricId, dateColumn: column } = parse(reportedMetricSchema, input);
    const { manager } = this.db;
    const artifact = await this.assertOpen(manager, id, actor.id, options, 'edit');
    await assertMayWrite(manager, actor.id);
    const named = metricsNamedBy(artifact.kind, artifact.content);
    if (!named || (!named.unknown && !named.ids.includes(metricId)))
      throw new BadRequestException({
        code: 'METRIC_NOT_READ',
        message: '이 아티팩트는 이 지표를 읽지 않습니다.',
      });
    const { timeZone } = await companyTimeZone(manager);
    const before = await manager.findOneBy(Metric, { id: metricId });

    const current = weekOf(new Date(), timeZone);
    if (week !== current && week !== weekBefore(current))
      throw new BadRequestException({
        code: 'WEEK_CLOSED',
        message: '이번 주와 지난주만 보고할 수 있습니다. 화면을 새로 고쳐 주세요.',
      });
    const read = await this.read(metricId, column, week, actor);
    const { value, readAt, dateColumn, dateColumnLabel } = read;

    return sourceWriteTransaction(this.db, async transaction => {
      // The connection, the account, the source, the metric and then the artifact, as every other writer does.
      await options.beforeAccess?.(transaction);
      await lockSourceActor(transaction, actor.id, actor.authVersion);
      await assertMayWrite(transaction, actor.id);
      await lockMetricSources(transaction, [before.databaseId]);
      const metric = await lockMetricWrite(transaction, metricId);
      await lockArtifact(transaction, id);
      await this.assertOpen(transaction, id, actor.id, options, 'edit');
      if (!(await this.bi.canReadMetric(metricId, actor.id, transaction)))
        throw new ForbiddenException('이 지표를 볼 권한이 없습니다.');
      if (
        metric.databaseId !== before.databaseId ||
        metric.definition !== before.definition ||
        (await companyTimeZone(transaction)).timeZone !== timeZone
      )
        throw changedMeanwhile();

      const key = { artifactId: id, metricId, dateColumn, week };
      const kept = await transaction.findOneBy(AiArtifactWeekReport, key);
      const row: AiArtifactWeekReport = {
        ...key,
        value: value === null ? null : JSON.stringify(value),
        definitionVersion: versionOf(metric),
        timeZone,
        readAt: readAt.toISOString(),
        reportedBy: actor.id,
      };
      // Two people who shared one read have the same time and the same number.
      const isNewest = !kept || kept.readAt <= row.readAt;
      if (isNewest) {
        await transaction.save(AiArtifactWeekReport, { ...row });
        await this.recordDelivery(transaction, id);
      }
      const [report] = await this.shown(transaction, [isNewest ? row : kept]);
      return { report: { ...report, dateColumnLabel }, kept: isNewest ? 'this' : 'newer' };
    });
  }

  /** New numbers in an artifact that people can open hand it over again, as publishing its link again does. */
  private async recordDelivery(manager: EntityManager, artifactId: string) {
    const isShared = await openShares(manager)
      .andWhere('s.artifactId = :artifactId', { artifactId })
      .getExists();
    if (isShared) return recordArtifactEvent(manager, artifactId, 'shared');
    const isLinked = await openLinks(manager)
      .andWhere('l.artifactId = :artifactId', { artifactId })
      .getExists();
    if (isLinked) await recordArtifactEvent(manager, artifactId, 'linked');
  }

  private async read(metricId: number, dateColumn: string, week: string, actor: ReportActor) {
    const { values, readAt } = await this.bi.readMetricValues(
      metricId,
      { by: dateColumn, per: 'week' },
      actor.id,
      actor.authVersion,
    );
    const { rows, complete, byLabel, byName = dateColumn } = values;
    const found = rows.find(({ name }) => name === week);
    if (!found && !complete)
      throw new ConflictException({
        code: 'WEEK_NOT_READ',
        message: '날짜가 너무 많아 이 주의 숫자를 읽지 못했습니다.',
      });
    const value = found?.value ?? null;
    if (typeof value === 'number' ? !Number.isFinite(value) : isNotNumber(value)) throw notNumber();
    return { value, readAt, dateColumn: byName, dateColumnLabel: byLabel };
  }

  /**
   * Not shared, deleted, missing and another organization all answer the same 404. Whoever may only look is told so.
   */
  private async assertOpen(
    manager: EntityManager,
    id: string,
    actorId: number,
    options: WeekReportOptions,
    permission?: 'edit',
  ): Promise<AiArtifact> {
    const { expectedOrganizationId } = options;
    const artifact = await openArtifact(manager, actorId, id, permission).getOne();
    if (!artifact && permission) {
      await this.assertOpen(manager, id, actorId, options);
      throw new EditRightsException();
    }
    if (
      !artifact ||
      (expectedOrganizationId !== undefined && artifact.organizationId !== expectedOrganizationId)
    )
      throw new NotFoundException('아티팩트를 찾을 수 없습니다.');
    return artifact;
  }

  private async shown(manager: EntityManager, rows: AiArtifactWeekReport[]): Promise<WeekReport[]> {
    const metrics = new Map(
      (await manager.findBy(Metric, { id: In(rows.map(row => row.metricId)) })).map(metric => [
        metric.id,
        metric,
      ]),
    );
    const names = new Map(
      (
        await manager.find(User, {
          where: { id: In(rows.map(row => row.reportedBy).filter(id => id !== null)) },
          select: { id: true, userId: true },
        })
      ).map(user => [user.id, user.userId]),
    );
    return rows.map(row => {
      const metric = metrics.get(row.metricId);
      const definition = definitionOf(metric);
      const { unit, decimalPlaces } = definition;
      return {
        metricId: row.metricId,
        dateColumn: row.dateColumn,
        week: row.week,
        label: metricLabel(definition),
        unit: unit || null,
        decimalPlaces,
        value: row.value === null ? null : JSON.parse(row.value),
        inProgress: weekOf(new Date(row.readAt), row.timeZone) === row.week,
        reportedAt: row.readAt,
        reportedBy: names.get(row.reportedBy) ?? null,
        timeZone: row.timeZone,
        calculationChanged: versionOf(metric) !== row.definitionVersion,
        metricDeleted: metric.useYn !== 'Y',
      };
    });
  }
}
