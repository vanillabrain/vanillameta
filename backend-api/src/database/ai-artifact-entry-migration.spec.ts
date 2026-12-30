import { DataSource, Table } from 'typeorm';
import { AiArtifactEntry } from '../ai-artifacts/ai-artifact-entry.entity';
import { AddAiArtifactEntry1793750000000 } from '../migrations/postgres/1793750000000-add-ai-artifact-entry';

describe('ai_artifact_entry PostgreSQL migration', () => {
  it('creates the columns and key that the entity declares', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => false),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    await new AddAiArtifactEntry1793750000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactEntry],
    }).initialize();
    const entity = db.getMetadata(AiArtifactEntry);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    expect(
      tables[0].columns.map(({ name, length, isPrimary, isNullable }) => [
        name,
        length,
        isPrimary,
        isNullable,
      ]),
    ).toEqual(
      entity.columns.map(({ databaseName, length, isPrimary, isNullable }) => [
        databaseName,
        length,
        isPrimary,
        isNullable,
      ]),
    );
    await db.destroy();
  });

  it('leaves an existing table untouched', async () => {
    const runner = { hasTable: jest.fn(async () => true), createTable: jest.fn() };
    await new AddAiArtifactEntry1793750000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });
});
