import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Links that exist already keep null here: they show the current revision until the next save. */
export class AddAiArtifactLinkPublished1793730000000 implements MigrationInterface {
  name = 'AddAiArtifactLinkPublished1793730000000';
  async up(runner: QueryRunner): Promise<void> {
    for (const column of [
      { name: 'revision', type: 'integer', isNullable: true },
      { name: 'title', type: 'varchar', length: '200', isNullable: true },
      { name: 'content', type: 'text', isNullable: true },
    ])
      if (!(await runner.hasColumn('ai_artifact_link', column.name)))
        await runner.addColumn('ai_artifact_link', new TableColumn(column));
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_link rollback requires a reviewed backup plan.');
  }
}
