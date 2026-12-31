import { DataSource } from 'typeorm';
import { Metric } from '../metric/entities/metric.entity';
import { AddMetricCalculationChangedAt1793810000000 } from '../migrations/postgres/1793810000000-add-metric-calculation-changed-at';

describe('metric calculationChangedAt PostgreSQL migration', () => {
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
    const migration = new AddMetricCalculationChangedAt1793810000000();
    await migration.up(runner as never);
    await migration.up(runner as never);

    const db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [Metric],
    }).initialize();
    const declared = db
      .getMetadata(Metric)
      .columns.filter(({ databaseName }) => databaseName === 'calculationChangedAt');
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
    await expect(new AddMetricCalculationChangedAt1793810000000().down()).rejects.toThrow(
      'backup plan',
    );
  });
});
