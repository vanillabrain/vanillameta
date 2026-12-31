import { DataSource, Table, TableColumn } from 'typeorm';
import { AiArtifactTurn } from '../ai-artifacts/ai-artifact-turn.entity';
import { AddAiArtifactTurn1793700000000 } from '../migrations/postgres/1793700000000-add-ai-artifact-turn';
import { AddAiArtifactTurnFiles1793710000000 } from '../migrations/postgres/1793710000000-add-ai-artifact-turn-files';
import { AddAiArtifactTurnSelected1793720000000 } from '../migrations/postgres/1793720000000-add-ai-artifact-turn-selected';
import { AddAiArtifactTurnMetric1793830000000 } from '../migrations/postgres/1793830000000-add-ai-artifact-turn-metric';
import { AddAiArtifactTurnBoards1793840000000 } from '../migrations/postgres/1793840000000-add-ai-artifact-turn-boards';

describe('ai_artifact_turn PostgreSQL migration', () => {
  it('creates the columns and keys that the entity declares', async () => {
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
    await new AddAiArtifactTurn1793700000000().up(runner as never);
    await new AddAiArtifactTurnFiles1793710000000().up(runner as never);
    await new AddAiArtifactTurnSelected1793720000000().up(runner as never);
    await new AddAiArtifactTurnMetric1793830000000().up(runner as never);
    await new AddAiArtifactTurnBoards1793840000000().up(runner as never);
    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifactTurn],
    }).initialize();
    const entity = db.getMetadata(AiArtifactTurn);

    expect(tables).toHaveLength(1);
    expect(tables[0].name).toBe(entity.tableName);
    expect(tables[0].columns.map(column => column.name)).toEqual(
      entity.columns.map(column => column.databaseName),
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
    await new AddAiArtifactTurn1793700000000().up(runner as never);
    expect(runner.createTable).not.toHaveBeenCalled();
  });
});
