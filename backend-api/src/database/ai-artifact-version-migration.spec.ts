import { DataSource, Table } from 'typeorm';
import { AiArtifactVersion } from '../ai-artifacts/ai-artifact-version.entity';
import { AddAiArtifactVersion1793630000000 } from '../migrations/postgres/1793630000000-add-ai-artifact-version';

describe('ai_artifact_version PostgreSQL migration', () => {
  it('creates the columns and keys that the entity declares', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => false),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    await new AddAiArtifactVersion1793630000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactVersion],
    }).initialize();
    const entity = db.getMetadata(AiArtifactVersion);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    // The column added by 1793680000000 is not in this table's creating migration.
    expect(tables[0].columns.map(column => column.name)).toEqual(
      entity.columns
        .map(column => column.databaseName)
        .filter(name => name !== 'savedBy'),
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
    await new AddAiArtifactVersion1793630000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });
});
