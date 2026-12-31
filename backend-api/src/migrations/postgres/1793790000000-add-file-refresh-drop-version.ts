import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** The file version that the person confirmed may be deleted when this refresh succeeds. */
export class AddFileRefreshDropVersion1793790000000 implements MigrationInterface {
  name = 'AddFileRefreshDropVersion1793790000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasColumn('file_refresh', 'dropVersionId')))
      await runner.addColumn(
        'file_refresh',
        new TableColumn({
          name: 'dropVersionId',
          type: 'varchar',
          length: '36',
          isNullable: true,
        }),
      );
  }
  async down(): Promise<void> {
    throw new Error('file_refresh dropVersionId rollback requires a reviewed backup plan.');
  }
}
