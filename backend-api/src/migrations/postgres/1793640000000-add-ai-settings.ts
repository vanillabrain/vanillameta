import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiSettings1793640000000 implements MigrationInterface {
  name = 'AddAiSettings1793640000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_settings'))) {
      await runner.createTable(
        new Table({
          name: 'ai_settings',
          columns: [
            { name: 'id', type: 'integer', isPrimary: true },
            { name: 'provider', type: 'varchar', length: '32' },
            { name: 'model', type: 'varchar', length: '200' },
            { name: 'baseUrl', type: 'varchar', length: '500', isNullable: true },
            { name: 'apiKeyEncrypted', type: 'text', isNullable: true },
            { name: 'monthlyTokenLimit', type: 'integer' },
            { name: 'updatedBy', type: 'varchar', length: '255' },
            { name: 'updatedAt', type: 'varchar', length: '32' },
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_settings rollback requires a reviewed backup plan.');
  }
}
