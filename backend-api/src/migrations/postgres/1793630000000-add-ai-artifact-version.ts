import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiArtifactVersion1793630000000 implements MigrationInterface {
  name = 'AddAiArtifactVersion1793630000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_version'))) {
      await runner.createTable(
        new Table({
          name: 'ai_artifact_version',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'revision', type: 'integer', isPrimary: true },
            { name: 'title', type: 'varchar', length: '200' },
            { name: 'content', type: 'text' },
            { name: 'savedAt', type: 'varchar', length: '32' },
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_version rollback requires a reviewed backup plan.');
  }
}
