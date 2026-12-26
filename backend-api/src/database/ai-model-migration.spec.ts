import { DataSource, Table } from 'typeorm';
import { AiModel } from '../ai/entities/ai-model.entity';
import { AddAiModel1793690000000 } from '../migrations/postgres/1793690000000-add-ai-model';

describe('ai_model PostgreSQL migration', () => {
  it('creates the columns that the entity declares', async () => {
    const tables: Table[] = [];
    await new AddAiModel1793690000000().up({
      hasTable: async () => false,
      createTable: async (table: Table) => void tables.push(table),
    } as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiModel],
    }).initialize();
    const entity = db.getMetadata(AiModel);
    expect(tables.map(table => table.name)).toEqual([entity.tableName]);
    expect(
      tables[0].columns.map(({ name, isPrimary, isNullable }) => [name, isPrimary, isNullable]),
    ).toEqual(
      entity.columns.map(column => [column.databaseName, column.isPrimary, column.isNullable]),
    );
    await db.destroy();
  });

  it('leaves an existing table untouched', async () => {
    const createTable = jest.fn();
    await new AddAiModel1793690000000().up({ hasTable: async () => true, createTable } as never);
    expect(createTable).not.toHaveBeenCalled();
  });
});
