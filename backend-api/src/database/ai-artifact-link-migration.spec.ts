import { DataSource, Table, TableColumn } from 'typeorm';
import { AiArtifactLink } from '../ai-artifacts/ai-artifact-link.entity';
import { AddAiArtifactLink1793650000000 } from '../migrations/postgres/1793650000000-add-ai-artifact-link';
import { AddAiArtifactLinkPublished1793730000000 } from '../migrations/postgres/1793730000000-add-ai-artifact-link-published';

describe('ai_artifact_link PostgreSQL migration', () => {
  it('creates the columns, nullability, key and unique token index that the entity declares', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => false),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
      hasColumn: jest.fn(async () => false),
      addColumn: jest.fn(async (_table: string, column: TableColumn) => {
        tables[0].addColumn(column);
      }),
    };
    await new AddAiArtifactLink1793650000000().up(runner as never);
    await new AddAiArtifactLinkPublished1793730000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactLink],
    }).initialize();
    const entity = db.getMetadata(AiArtifactLink);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    expect(tables[0].columns.map(column => column.name)).toEqual(
      entity.columns.map(column => column.databaseName),
    );
    expect(
      tables[0].columns.map(column => [column.name, column.isNullable, column.isPrimary]),
    ).toEqual(
      entity.columns.map(column => [column.databaseName, column.isNullable, column.isPrimary]),
    );
    expect(tables[0].indices.map(index => [index.name, index.isUnique])).toEqual(
      entity.indices.map(index => [index.name, index.isUnique]),
    );
    expect(tables[0].indices[0]).toMatchObject({
      name: 'UQ_ai_artifact_link_token',
      columnNames: ['tokenHash'],
      isUnique: true,
    });
    await db.destroy();
  });

  it('leaves an existing table untouched', async () => {
    const runner = { hasTable: jest.fn(async () => true), createTable: jest.fn() };
    await new AddAiArtifactLink1793650000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });

  it('adds no column twice', async () => {
    const runner = { hasColumn: jest.fn(async () => true), addColumn: jest.fn() };
    await new AddAiArtifactLinkPublished1793730000000().up(runner as never);
    expect(runner.addColumn).not.toHaveBeenCalled();
  });
});
