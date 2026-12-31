import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddCompanySettings1793800000000 implements MigrationInterface {
  name = 'AddCompanySettings1793800000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('company_settings'))) {
      await runner.createTable(
        new Table({
          name: 'company_settings',
          columns: [
            { name: 'id', type: 'integer', isPrimary: true },
            { name: 'timeZone', type: 'varchar', length: '128', isNullable: true },
            { name: 'mcpReportedNumbers', type: 'boolean', default: false },
            { name: 'version', type: 'integer', default: 1 },
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('company_settings rollback requires a reviewed backup plan.');
  }
}
