import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddAiArtifactTurnBoards1793840000000 implements MigrationInterface {
  name = 'AddAiArtifactTurnBoards1793840000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('ai_artifact_turn', 'boards')))
      await runner.addColumn(
        'ai_artifact_turn',
        new TableColumn({ name: 'boards', type: 'text', isNullable: true }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_turn rollback requires a reviewed backup plan.');
  }
}
