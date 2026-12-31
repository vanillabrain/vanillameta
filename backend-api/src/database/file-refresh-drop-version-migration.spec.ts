import { DataSource } from 'typeorm';
import { FileRefresh } from './entities/file-refresh.entity';
import { AddFileRefreshDropVersion1793790000000 } from '../migrations/postgres/1793790000000-add-file-refresh-drop-version';

describe('file_refresh dropVersionId PostgreSQL migration', () => {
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
    const migration = new AddFileRefreshDropVersion1793790000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [FileRefresh],
    }).initialize();
    const declared = db
      .getMetadata(FileRefresh)
      .columns.filter(({ databaseName }) => databaseName === 'dropVersionId');
    expect(
      added.map(({ name, type, length, isNullable }) => [name, type, length, isNullable]),
    ).toEqual(
      declared.map(({ databaseName, type, length, isNullable }) => [
        databaseName,
        type,
        length,
        isNullable,
      ]),
    );
    await db.destroy();
  });

  it('refuses a rollback', async () => {
    await expect(new AddFileRefreshDropVersion1793790000000().down()).rejects.toThrow(
      'backup plan',
    );
  });
});
