import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddAiArtifactTurnSelected1793720000000 implements MigrationInterface {
  name = 'AddAiArtifactTurnSelected1793720000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('ai_artifact_turn', 'selected')))
      await runner.addColumn(
        'ai_artifact_turn',
        new TableColumn({ name: 'selected', type: 'text', isNullable: true }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_turn rollback requires a reviewed backup plan.');
  }
}
