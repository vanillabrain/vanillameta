import { DataSource } from 'typeorm';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AddAiArtifactFailedRevision1793780000000 } from '../migrations/postgres/1793780000000-add-ai-artifact-failed-revision';

describe('ai_artifact failedRevision PostgreSQL migration', () => {
  it('adds the column that the entity declares, once', async () => {
    const added: any[] = [];
    const runner = {
      hasColumn: jest.fn(async (_table: string, name: string) =>
        added.some(column => column.name === name),
      ),
      addColumn: jest.fn(async (_table: string, column: any) => {
        added.push(column);
      }),
    };
    const migration = new AddAiArtifactFailedRevision1793780000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifact],
    }).initialize();
    const declared = db
      .getMetadata(AiArtifact)
      .columns.filter(({ databaseName }) => databaseName === 'failedRevision');
    expect(added.map(({ name, type, isNullable }) => [name, type, isNullable])).toEqual(
      declared.map(({ databaseName, type, isNullable }) => [databaseName, type, isNullable]),
    );
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddAiArtifactFailedRevision1793780000000().down()).rejects.toThrow(
      'backup plan',
    );
  });
});
