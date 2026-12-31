import { DataSource, Table } from 'typeorm';
import { AiArtifactWeekReport } from '../ai-artifacts/ai-artifact-week-report.entity';
import { AddAiArtifactWeekReport1793820000000 } from '../migrations/postgres/1793820000000-add-ai-artifact-week-report';

describe('ai_artifact_week_report PostgreSQL migration', () => {
  it('creates the table and the index that the entity declares, once', async () => {
    const tables: Table[] = [];
    const runner = {
      hasTable: jest.fn(async () => tables.length > 0),
      createTable: jest.fn(async (table: Table) => {
        tables.push(table);
      }),
    };
    const migration = new AddAiArtifactWeekReport1793820000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactWeekReport],
    }).initialize();
    const entity = db.getMetadata(AiArtifactWeekReport);
    expect(tables.map(({ name }) => name)).toEqual([entity.tableName]);
    expect(
      tables[0].columns.map(({ name, type, length, isPrimary, isNullable }) => [
        name,
        type,
        length,
        isPrimary,
        isNullable,
      ]),
    ).toEqual(
      entity.columns.map(({ databaseName, type, length, isPrimary, isNullable }) => [
        databaseName,
        type,
        length,
        isPrimary,
        isNullable,
      ]),
    );
    expect(tables[0].indices.map(({ name, columnNames }) => [name, columnNames])).toEqual(
      entity.indices.map(({ name, columns }) => [name, columns.map(item => item.databaseName)]),
    );
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddAiArtifactWeekReport1793820000000().down()).rejects.toThrow('backup plan');
  });
});
