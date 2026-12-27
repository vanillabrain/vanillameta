import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiArtifactTurn1793700000000 implements MigrationInterface {
  name = 'AddAiArtifactTurn1793700000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_artifact_turn'))) {
      await runner.createTable(
        new Table({
          name: 'ai_artifact_turn',
          columns: [
            {
              name: 'id',
              type: 'integer',
              isPrimary: true,
              isGenerated: true,
              generationStrategy: 'increment',
            },
            { name: 'artifactId', type: 'varchar', length: '36' },
            { name: 'userId', type: 'integer' },
            { name: 'instruction', type: 'text' },
            { name: 'reply', type: 'text', isNullable: true },
            { name: 'ai', type: 'varchar', length: '200', isNullable: true },
            { name: 'revision', type: 'integer', isNullable: true },
            { name: 'undone', type: 'boolean', default: false },
            { name: 'createdAt', type: 'varchar', length: '32' },
          ],
          indices: [{ name: 'IDX_ai_artifact_turn_person', columnNames: ['artifactId', 'userId'] }],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_turn rollback requires a reviewed backup plan.');
  }
}
