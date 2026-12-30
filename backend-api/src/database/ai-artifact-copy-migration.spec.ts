import { DataSource } from 'typeorm';
import { AiArtifact } from '../ai-artifacts/ai-artifact.entity';
import { AddAiArtifactCopy1793770000000 } from '../migrations/postgres/1793770000000-add-ai-artifact-copy';

describe('ai_artifact copy PostgreSQL migration', () => {
  it('adds the columns that the entity declares, once', async () => {
    const added: any[] = [];
    const runner = {
      hasColumn: jest.fn(async (_table: string, name: string) =>
        added.some(column => column.name === name),
      ),
      addColumn: jest.fn(async (_table: string, column: any) => {
        added.push(column);
      }),
    };
    const migration = new AddAiArtifactCopy1793770000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [AiArtifact],
    }).initialize();
    const declared = db
      .getMetadata(AiArtifact)
      .columns.filter(({ databaseName }) =>
        ['copyable', 'sourceTitle', 'sourceOwnerId'].includes(databaseName),
      );
    expect(added.map(({ name, length, isNullable }) => [name, length, isNullable])).toEqual(
      declared.map(({ databaseName, length, isNullable }) => [databaseName, length, isNullable]),
    );
    // Artifacts from before may be copied: the owner decided that copying starts turned on.
    expect(added[0]).toMatchObject({ name: 'copyable', default: true });
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddAiArtifactCopy1793770000000().down()).rejects.toThrow('backup plan');
  });
});
