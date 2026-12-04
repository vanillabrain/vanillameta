import { DataSource } from 'typeorm';
import { Component } from '../../component/entities/component.entity';
import { Widget } from '../../widget/entities/widget.entity';
import { DashboardWidgetService } from './dashboard-widget.service';
import { DashboardWidget } from './entities/dashboard-widget.entity';

describe('DashboardWidgetService.findWidgets with an unreadable option row', () => {
  let db: DataSource;

  beforeAll(async () => {
    db = await new DataSource({
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
      entities: [Widget, Component, DashboardWidget],
    }).initialize();
  });
  afterAll(() => db.destroy());

  it('returns every widget and gives only the broken one an empty option', async () => {
    const component = await db.getRepository(Component).save({
      type: 'bar',
      title: 'Bar',
      description: 'bar chart',
      category: 'chart',
      icon: 'bar',
      option: '{}',
    });
    const widgets = db.getRepository(Widget);
    const save = (title: string, option: string) =>
      widgets.save({ title, componentId: component.id, datasetId: 1, option });
    const good = await save('good', JSON.stringify({ a: 1 }));
    const broken = await save('broken', '{not json');
    const links = db.getRepository(DashboardWidget);
    await links.save([
      { dashboardId: 7, widgetId: good.id },
      { dashboardId: 7, widgetId: broken.id },
    ]);

    const service = new DashboardWidgetService(links, widgets, db.getRepository(Component));
    const found = await service.findWidgets(7);

    expect(found.map(item => [item.title, item.option]).sort()).toEqual([
      ['broken', {}],
      ['good', { a: 1 }],
    ]);
  });
});
