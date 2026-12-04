import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Dataset } from '../dataset/entities/dataset.entity';
import { Component } from '../component/entities/component.entity';
import { DatasetType } from '../common/enum/dataset-type.enum';
import { TableQuery } from './tabel-query/entity/table-query.entity';
import { Widget } from './entities/widget.entity';
import { WidgetService } from './widget.service';

// Source ownership locking has its own specs. These cases are about what ends up in the option column.
jest.mock('../database/source-write-lock', () => ({
  ...jest.requireActual('../database/source-write-lock'),
  sourceWriteTransaction: (manager: any, run: any) => manager.transaction(run),
  lockSourceActor: jest.fn(),
  assertSourceOwner: jest.fn(),
}));
jest.mock('../metric/metric-write-lock', () => ({
  lockMetricSources: jest.fn(async () => new Map()),
}));

describe('WidgetService stores option as one JSON object', () => {
  let db: DataSource;
  let service: WidgetService;
  let datasetId: number;
  const option = { xField: 'region', series: [{ field: 'amount' }] };

  const input = (value: unknown) =>
    ({
      title: 'sales',
      componentId: 1,
      datasetType: DatasetType.DATASET,
      datasetId,
      option: value,
    } as any);
  const stored = async (id: number) =>
    (await db.getRepository(Widget).findOneByOrFail({ id })).option;
  const createWidget = async (value: unknown) => ((await service.create(input(value))) as any).data;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [Widget, Component, Dataset, TableQuery],
    }).initialize();
    service = new WidgetService(db.getRepository(Widget), db.getRepository(Component), {} as never);
    datasetId = (
      await db.getRepository(Dataset).save({ title: 'd', databaseId: 1, query: 'select 1' })
    ).id;
  });
  afterAll(() => db.destroy());

  it.each([
    ['an object', option],
    ['the JSON text of an object', JSON.stringify(option)],
  ])('creates from %s', async (_label, value) => {
    const created = await createWidget(value);
    expect(created.option).toEqual(option);
    expect(await stored(created.id)).toBe(JSON.stringify(option));
  });

  it.each([
    ['text that is not JSON', 'series'],
    ['the JSON text of an array', '[1]'],
    ['text encoded twice', JSON.stringify(JSON.stringify(option))],
    ['an array', [1]],
    ['a number', 3],
    ['null', null],
    ['nothing', undefined],
  ])('rejects %s on create without writing a row', async (_label, value) => {
    const before = await db.getRepository(Widget).count();
    await expect(service.create(input(value))).rejects.toThrow(BadRequestException);
    expect(await db.getRepository(Widget).count()).toBe(before);
  });

  it('updates from JSON text and stores it once', async () => {
    const { id } = await createWidget({});
    const result: any = await service.update(id, { option: JSON.stringify(option) } as any);
    expect(result.data.option).toEqual(option);
    expect(await stored(id)).toBe(JSON.stringify(option));
  });

  it('keeps the stored option when an update does not send one', async () => {
    const { id } = await createWidget(option);
    const result: any = await service.update(id, { title: 'renamed' } as any);
    expect(result.data).toMatchObject({ title: 'renamed', option });
    expect(await stored(id)).toBe(JSON.stringify(option));
  });

  it('rejects an unusable option on update and keeps the old row', async () => {
    const { id } = await createWidget(option);
    await expect(service.update(id, { title: 'x', option: 'nope' } as any)).rejects.toThrow(
      BadRequestException,
    );
    expect(await stored(id)).toBe(JSON.stringify(option));
  });
});
