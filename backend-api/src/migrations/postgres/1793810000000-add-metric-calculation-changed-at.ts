import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Metrics whose calculation changed before this keep null: when that was is not known. */
export class AddMetricCalculationChangedAt1793810000000 implements MigrationInterface {
  name = 'AddMetricCalculationChangedAt1793810000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('metric', 'calculationChangedAt')))
      await runner.addColumn(
        'metric',
        new TableColumn({
          name: 'calculationChangedAt',
          type: 'varchar',
          length: '32',
          isNullable: true,
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('metric calculationChangedAt rollback requires a reviewed backup plan.');
  }
}
