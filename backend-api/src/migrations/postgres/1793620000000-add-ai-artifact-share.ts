import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AddAiArtifactShare1793620000000 implements MigrationInterface {
  name = 'AddAiArtifactShare1793620000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_share'))) {
      await runner.createTable(
        new Table({
          name: 'ai_artifact_share',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'recipientId', type: 'integer', isPrimary: true },
            { name: 'ownerAuthVersion', type: 'integer' },
            { name: 'recipientAuthVersion', type: 'integer' },
            { name: 'createdAt', type: 'varchar', length: '32' },
          ],
          indices: [
            new TableIndex({
              name: 'IDX_ai_artifact_share_recipient',
              columnNames: ['recipientId'],
            }),
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_share rollback requires a reviewed backup plan.');
  }
}
