import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Whether an artifact may be copied, and where a copy came from. Artifacts that exist already may be copied. */
export class AddAiArtifactCopy1793770000000 implements MigrationInterface {
  name = 'AddAiArtifactCopy1793770000000';
  async up(runner: QueryRunner): Promise<void> {
    for (const column of [
      { name: 'copyable', type: 'boolean', default: true, isNullable: false },
      { name: 'sourceTitle', type: 'varchar', length: '200', isNullable: true },
      { name: 'sourceOwnerId', type: 'integer', isNullable: true },
    ])
      if (!(await runner.hasColumn('ai_artifact', column.name)))
        await runner.addColumn('ai_artifact', new TableColumn(column));
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact copy rollback requires a reviewed backup plan.');
  }
}
