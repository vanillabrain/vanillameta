import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

export class AddAiArtifactTurnMetric1793830000000 implements MigrationInterface {
  name = 'AddAiArtifactTurnMetric1793830000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('ai_artifact_turn', 'metric')))
      await runner.addColumn(
        'ai_artifact_turn',
        new TableColumn({ name: 'metric', type: 'text', isNullable: true }),
      );
  }
  async down(): Promise<void> {
    throw new Error('ai_artifact_turn rollback requires a reviewed backup plan.');
  }
}
