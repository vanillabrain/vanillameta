import { MigrationInterface, QueryRunner, Table, TableIndex } from 'typeorm';

export class AddAiArtifactLink1793650000000 implements MigrationInterface {
  name = 'AddAiArtifactLink1793650000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_link'))) {
      await runner.createTable(
        new Table({
          name: 'ai_artifact_link',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'tokenHash', type: 'varchar', length: '64' },
            { name: 'ownerAuthVersion', type: 'integer' },
            { name: 'expiresAt', type: 'varchar', length: '32', isNullable: true },
            { name: 'createdAt', type: 'varchar', length: '32' },
          ],
          indices: [
            new TableIndex({
              name: 'UQ_ai_artifact_link_token',
              columnNames: ['tokenHash'],
              isUnique: true,
            }),
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_link rollback requires a reviewed backup plan.');
  }
}
