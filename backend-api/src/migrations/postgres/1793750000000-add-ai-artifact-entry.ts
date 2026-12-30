import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiArtifactEntry1793750000000 implements MigrationInterface {
  name = 'AddAiArtifactEntry1793750000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_entry')))
      await runner.createTable(
        new Table({
          name: 'ai_artifact_entry',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'list', type: 'varchar', length: '60', isPrimary: true },
            { name: 'authorId', type: 'integer', isPrimary: true },
            { name: 'entryKey', type: 'varchar', length: '60', isPrimary: true },
            { name: 'value', type: 'text' },
            { name: 'createdAt', type: 'varchar', length: '32' },
            { name: 'updatedAt', type: 'varchar', length: '32' },
          ],
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_entry rollback requires a reviewed backup plan.');
  }
}
