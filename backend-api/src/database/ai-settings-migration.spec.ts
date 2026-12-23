import { DataSource, Table } from 'typeorm';
import { AiSettings } from '../ai/entities/ai-settings.entity';
import { AddAiSettings1793640000000 } from '../migrations/postgres/1793640000000-add-ai-settings';

describe('ai_settings PostgreSQL migration', () => {
  it('creates the columns and primary key that the entity declares', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => false),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    await new AddAiSettings1793640000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiSettings],
    }).initialize();
    const entity = db.getMetadata(AiSettings);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    expect(tables[0].columns.map(column => column.name)).toEqual(
      entity.columns.map(column => column.databaseName),
    );
    expect(tables[0].columns.filter(column => column.isPrimary).map(column => column.name)).toEqual(
      entity.primaryColumns.map(column => column.databaseName),
    );
    await db.destroy();
  });

  it('leaves an existing table untouched', async () => {
    const runner = { hasTable: jest.fn(async () => true), createTable: jest.fn() };
    await new AddAiSettings1793640000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });
});
