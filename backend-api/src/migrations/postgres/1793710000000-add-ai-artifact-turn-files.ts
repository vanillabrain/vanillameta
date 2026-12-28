import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddAiArtifactTurnFiles1793710000000 implements MigrationInterface {
  name = 'AddAiArtifactTurnFiles1793710000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('ai_artifact_turn', 'files')))
      await runner.addColumn(
        'ai_artifact_turn',
        new TableColumn({ name: 'files', type: 'text', isNullable: true }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_turn rollback requires a reviewed backup plan.');
  }
}
