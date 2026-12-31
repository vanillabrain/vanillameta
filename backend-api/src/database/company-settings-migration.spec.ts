import { DataSource, Table } from 'typeorm';
import { CompanySettings } from '../enterprise/entities/company-settings.entity';
import { AddCompanySettings1793800000000 } from '../migrations/postgres/1793800000000-add-company-settings';

describe('company_settings PostgreSQL migration', () => {
  it('creates the table that the entity declares, once', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => tables.length > 0),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    const migration = new AddCompanySettings1793800000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [CompanySettings],
    }).initialize();
    const entity = db.getMetadata(CompanySettings);
    expect(tables.map(({ name }) => name)).toEqual([entity.tableName]);
    expect(
      tables[0].columns.map(column => [
        column.name,
        column.type,
        column.length,
        column.isNullable,
        column.isPrimary,
        column.default,
      ]),
    ).toEqual(
      entity.columns.map(column => [
        column.databaseName,
        column.type,
        column.length,
        column.isNullable,
        column.isPrimary,
        column.default,
      ]),
    );
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddCompanySettings1793800000000().down()).rejects.toThrow('backup plan');
  });
});
