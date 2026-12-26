import { MigrationInterface, QueryRunner, Table } from 'typeorm';

export class AddAiModel1793690000000 implements MigrationInterface {
  name = 'AddAiModel1793690000000';
  async up(runner: QueryRunner): Promise<void> {
    if (!(await runner.hasTable('ai_model'))) {
      await runner.createTable(
        new Table({
          name: 'ai_model',
          columns: [
            { name: 'id', type: 'varchar', length: '36', isPrimary: true },
            { name: 'name', type: 'varchar', length: '80', isUnique: true },
            { name: 'provider', type: 'varchar', length: '32' },
            { name: 'model', type: 'varchar', length: '200' },
            { name: 'baseUrl', type: 'varchar', length: '500', isNullable: true },
            { name: 'apiKeyEncrypted', type: 'text' },
            { name: 'updatedBy', type: 'varchar', length: '255' },
            { name: 'updatedAt', type: 'varchar', length: '32' },
          ],
        }),
      );
    }
  }
  async down(): Promise<void> {
    throw new Error('ai_model rollback requires a reviewed backup plan.');
  }
}
