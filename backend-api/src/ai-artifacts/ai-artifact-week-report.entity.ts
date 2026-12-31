import { Column, Entity, EntityManager, FindOptionsWhere, Index, PrimaryColumn } from 'typeorm';

/** The number of one week that a person reported in an artifact. Reporting the week again writes the same row. */
@Entity('ai_artifact_week_report')
@Index('IDX_ai_artifact_week_report_metric', ['metricId'])
export class AiArtifactWeekReport {
  @PrimaryColumn({ type: 'varchar', length: 36 }) artifactId: string;
  @PrimaryColumn({ type: 'integer' }) metricId: number;
  @PrimaryColumn({ type: 'varchar', length: 255 }) dateColumn: string;
  /** The Monday, as YYYY-MM-DD in `timeZone`. */
  @PrimaryColumn({ type: 'varchar', length: 10 }) week: string;
  /** JSON text, because a value can be a number or exact digits as text. Null: no data that week. */
  @Column({ type: 'text', nullable: true }) value: string | null;
  @Column({ type: 'integer', nullable: true }) definitionVersion: number | null;
  @Column({ type: 'varchar', length: 128 }) timeZone: string;
  /** Server time just before the number was read, not when it was saved. */
  @Column({ type: 'varchar', length: 32 }) readAt: string;
  /** Null once that account is deleted. */
  @Column({ type: 'integer', nullable: true }) reportedBy: number | null;
}

type Which = FindOptionsWhere<AiArtifactWeekReport>;

/** Always in the order of the key: an artifact and an account that reported in it can be deleted at once. */
async function lockWeekReports(manager: EntityManager, where: Which) {
  if (manager.connection.options.type === 'sqlite') return;
  await manager.find(AiArtifactWeekReport, {
    where,
    select: { artifactId: true, metricId: true, dateColumn: true, week: true },
    order: { artifactId: 'ASC', metricId: 'ASC', dateColumn: 'ASC', week: 'ASC' },
    lock: { mode: 'pessimistic_write' },
  });
}

export async function deleteWeekReports(manager: EntityManager, where: Which) {
  await lockWeekReports(manager, where);
  await manager.delete(AiArtifactWeekReport, where);
}

/** What a person reported in the artifacts of others stays when the account goes. */
export async function forgetWeekReporter(manager: EntityManager, reportedBy: number) {
  await lockWeekReports(manager, { reportedBy });
  await manager.update(AiArtifactWeekReport, { reportedBy }, { reportedBy: null });
}
