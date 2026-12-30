import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiArtifactImage1793760000000 implements MigrationInterface {
  name = 'AddAiArtifactImage1793760000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_image')))
      await runner.createTable(
        new Table({
          name: 'ai_artifact_image',
          columns: [
            { name: 'artifactId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'id', type: 'varchar', length: '16', isPrimary: true },
            { name: 'mediaType', type: 'varchar', length: '20' },
            { name: 'data', type: 'text' },
            { name: 'createdAt', type: 'varchar', length: '32' },
          ],
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_image rollback requires a reviewed backup plan.');
  }
}
