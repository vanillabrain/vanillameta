import { MigrationInterface, QueryRunner, Table } from 'typeorm';

/** Starts empty: what happened before is not known. */
export class AddAiArtifactWeek1793740000000 implements MigrationInterface {
  name = 'AddAiArtifactWeek1793740000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_week')))
      await runner.createTable(
        new Table({
          name: 'ai_artifact_week',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'week', type: 'varchar', length: '10', isPrimary: true },
            { name: 'event', type: 'varchar', length: '8', isPrimary: true },
            { name: 'firstAt', type: 'varchar', length: '32' },
          ],
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_week rollback requires a reviewed backup plan.');
  }
}
