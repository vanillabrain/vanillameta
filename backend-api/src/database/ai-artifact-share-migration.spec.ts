import { DataSource, Table } from 'typeorm';
import { AiArtifactShare } from '../ai-artifacts/ai-artifact-share.entity';
import { AddAiArtifactShare1793620000000 } from '../migrations/postgres/1793620000000-add-ai-artifact-share';

describe('ai_artifact_share PostgreSQL migration', () => {
  it('creates the columns, keys and index that the entity declares', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => false),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    await new AddAiArtifactShare1793620000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactShare],
    }).initialize();
    const entity = db.getMetadata(AiArtifactShare);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    // The column added by 1793680000000 is not in this table's creating migration.
    expect(tables[0].columns.map(column => column.name)).toEqual(
      entity.columns
        .map(column => column.databaseName)
        .filter(name => name !== 'permission'),
    );
    expect(tables[0].columns.filter(column => column.isPrimary).map(column => column.name)).toEqual(
      entity.primaryColumns.map(column => column.databaseName),
    );
    expect(tables[0].indices.map(index => index.name)).toEqual(
      entity.indices.map(index => index.name),
    );
    await db.destroy();
  });
  it('leaves an existing table untouched', async () => {
    const runner = { hasTable: jest.fn(async () => true), createTable: jest.fn() };
    await new AddAiArtifactShare1793620000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });
});
