import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** The latest revision of a web page that failed on the screen of someone it is shared with. */
export class AddAiArtifactFailedRevision1793780000000 implements MigrationInterface {
  name = 'AddAiArtifactFailedRevision1793780000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('ai_artifact', 'failedRevision')))
      await runner.addColumn(
        'ai_artifact',
        new TableColumn({ name: 'failedRevision', type: 'integer', isNullable: true }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact failedRevision rollback requires a reviewed backup plan.');
  }
}
