import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiArtifactWeekReport1793820000000 implements MigrationInterface {
  name = 'AddAiArtifactWeekReport1793820000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_week_report')))
      await runner.createTable(
        new Table({
          name: 'ai_artifact_week_report',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'metricId', type: 'integer', isPrimary: true },
            { name: 'dateColumn', type: 'varchar', length: '255', isPrimary: true },
            { name: 'week', type: 'varchar', length: '10', isPrimary: true },
            { name: 'value', type: 'text', isNullable: true },
            { name: 'definitionVersion', type: 'integer', isNullable: true },
            { name: 'timeZone', type: 'varchar', length: '128' },
            { name: 'readAt', type: 'varchar', length: '32' },
            { name: 'reportedBy', type: 'integer', isNullable: true },
          ],
          indices: [{ name: 'IDX_ai_artifact_week_report_metric', columnNames: ['metricId'] }],
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_week_report rollback requires a reviewed backup plan.');
  }
}
