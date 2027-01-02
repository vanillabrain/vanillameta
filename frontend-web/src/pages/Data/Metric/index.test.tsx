import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Metric from './index';
import { metricDeletionDependencyLabels } from '@/api/metricDeletionService';
import { setToken } from '@/helpers/authHelper';
const api = vi.hoisted(() => ({
  get: vi.fn(),
  del: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));
vi.mock('@/helpers/apiHelper', () => api);
vi.mock('react-alert', () => ({ useAlert: () => ({ error: api.error, success: api.success }) }));
vi.mock('@/contexts/AlertContext', () => ({ SnackbarContext: {} }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: any) =>
      [
        key,
        args?.page && [args.id, args.sheet, args.page].join(' '),
        args?.name ?? args?.zone ?? args?.calculation ?? args?.table ?? args?.column ?? args?.owner ?? args?.condition,
      ]
        .filter(Boolean)
        .join(' '),
  }),
}));
vi.mock('@/components/PageTitleBox', () => ({
  default: ({ button, children }: any) => (
    <>
      {button}
      {children}
    </>
  ),
}));
vi.mock('@/seo/Seo', () => ({ default: () => null }));
vi.mock('@/components/datagrid', () => ({ default: ({ data }: any) => <div>{JSON.stringify(data)}</div> }));
const response = (data: any) => ({ data: { status: 'SUCCESS', data } });
const metric = {
  id: 7,
  name: 'Private metric A',
  aggregation: 'SUM',
  expression: 'private_column',
  tableName: 'private_table',
};
const impact = {
  metricId: 7,
  actorId: 19,
  organizationId: null,
  revision: 'a'.repeat(64),
  canDelete: true,
  dependencies: Object.keys(metricDeletionDependencyLabels).map(kind => ({ kind, count: 0 })),
  weekReports: 0,
  artifacts: { reading: { count: 0, open: [] }, unclear: { count: 0, open: [] } },
};
const deferred = () => {
  let resolve!: (value: any) => void;
  const promise = new Promise<any>(r => {
    resolve = r;
  });
  return { promise, resolve };
};
const setup = (hash = '') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/data/metric' + hash]}>
        <Metric />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, ...view };
};
const switchAccount = () =>
  act(() => {
    setToken('account-b');
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setToken('account-a');
  api.get.mockImplementation(async path =>
    response(path === '/metric' ? [metric] : path === '/database' ? [{ id: 3, name: 'Database A' }] : impact),
  );
  api.post.mockResolvedValue(response({ result: [{ value: 'Private evaluation A' }] }));
  api.del.mockImplementation(async (_path, config) =>
    response({ metricId: 7, requestId: config.data.requestId, receiptId: 4, deleted: true, replayed: false }),
  );
});
afterEach(cleanup);
it('opens impact without deleting and refreshes metrics only after confirmed receipt', async () => {
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: `data.deleteItem ${metric.name}` }));
  await screen.findByRole('dialog', { name: '지표 삭제' });
  await screen.findByText('이 지표를 쓰는 곳이 없습니다. 삭제하면 지표 목록에서 사라집니다.');
  expect(api.del).not.toHaveBeenCalled();
  const reads = api.get.mock.calls.filter(([path]) => path === '/metric').length;
  fireEvent.click(screen.getByRole('button', { name: '지표 삭제' }));
  await waitFor(() => expect(api.get.mock.calls.filter(([path]) => path === '/metric').length).toBe(reads + 1));
  expect(api.del.mock.calls[0]).toEqual([
    '/metric/7',
    {
      data: {
        requestId: expect.any(String),
        expectedRevision: impact.revision,
        expectedActorId: 19,
        expectedOrganizationId: null,
      },
    },
  ]);
});
it('preserves unknown deletion across closing without list refresh or new impact read', async () => {
  api.del.mockRejectedValue(new Error('lost response'));
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: `data.deleteItem ${metric.name}` }));
  await screen.findByText('이 지표를 쓰는 곳이 없습니다. 삭제하면 지표 목록에서 사라집니다.');
  fireEvent.click(screen.getByRole('button', { name: '지표 삭제' }));
  await screen.findByText(/삭제 결과를 확인하지 못했습니다/);
  const count = api.get.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '닫기', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: `data.deleteItem ${metric.name}` }));
  expect(screen.getByRole('button', { name: '같은 요청으로 삭제 결과 확인' })).toBeTruthy();
  expect(api.get).toHaveBeenCalledTimes(count);
  expect(api.del).toHaveBeenCalledTimes(1);
});
it('hides old metrics, evaluation and form on account change and ignores old cache', async () => {
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: `metric.evaluateNamed ${metric.name}` }));
  await screen.findByText(/Private evaluation A/);
  fireEvent.click(screen.getByRole('button', { name: 'metric.add' }));
  fireEvent.change(screen.getByLabelText(/metric.form.name/), { target: { value: 'Private draft A' } });
  const pending = deferred();
  api.get.mockReturnValue(pending.promise);
  switchAccount();
  expect(screen.queryByText(metric.name)).toBeNull();
  expect(screen.queryByText(/Private evaluation A/)).toBeNull();
  expect(screen.queryByDisplayValue('Private draft A')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  pending.resolve(response([]));
  await waitFor(() => expect(api.get.mock.calls.filter(([path]) => path === '/metric')).toHaveLength(2));
});
it('ignores a late evaluation from the previous account', async () => {
  const pending = deferred();
  api.post.mockReturnValue(pending.promise);
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: `metric.evaluateNamed ${metric.name}` }));
  api.get.mockResolvedValue(response([]));
  switchAccount();
  await act(async () => pending.resolve(response({ result: [{ value: 'Late private result' }] })));
  expect(screen.queryByText(/Late private result/)).toBeNull();
  expect(api.error).not.toHaveBeenCalled();
});
it('rejects old in-flight list results after switching accounts', async () => {
  const pending = deferred();
  api.get.mockImplementation(path => (path === '/metric' ? pending.promise : Promise.resolve(response([]))));
  setup();
  api.get.mockResolvedValue(response([]));
  switchAccount();
  await act(async () => pending.resolve(response([metric])));
  expect(screen.queryByText(metric.name)).toBeNull();
});
it('hides stale metrics after a failed explicit cache refresh', async () => {
  const { client } = setup();
  await screen.findByText(metric.name);
  api.get.mockRejectedValue(new Error('offline'));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['metrics'] });
  });
  await screen.findByRole('button', { name: 'data.retry' });
  expect(screen.queryByText(metric.name)).toBeNull();
});
it('says that no metric is registered only once an empty list was read', async () => {
  const pending = deferred();
  api.get.mockImplementation(path => (path === '/metric' ? pending.promise : Promise.resolve(response([]))));
  const { client } = setup();
  expect(screen.queryByText('metric.empty')).toBeNull();
  await act(async () => pending.resolve(response([])));
  await screen.findByText('metric.empty');
  api.get.mockRejectedValue(new Error('timeout'));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['metrics'] });
  });
  await screen.findByRole('button', { name: 'data.retry' });
  expect(screen.queryByText('metric.empty')).toBeNull();
});
it('leads from an empty list to making a metric, or to adding data while there is none', async () => {
  api.get.mockImplementation(async path => response(path === '/database' ? [{ id: 3, name: 'Database A' }] : []));
  const { unmount } = setup();
  await screen.findByText('metric.emptyHint');
  fireEvent.click(screen.getByRole('button', { name: 'metric.addFirst' }));
  expect(screen.getByRole('dialog', { name: 'metric.add' })).toBeTruthy();
  unmount();

  api.get.mockResolvedValue(response([]));
  setup();
  await screen.findByText('metric.emptyNoData');
  expect(screen.getByRole('link', { name: 'data.addSource' }).getAttribute('href')).toBe('/data/source/create');
  expect(screen.queryByRole('button', { name: 'metric.addFirst' })).toBeNull();
});
it('does not read or mutate without a token', async () => {
  localStorage.clear();
  setup();
  await act(async () => Promise.resolve());
  expect(api.get).not.toHaveBeenCalled();
  expect(api.del).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: 'metric.add' }) as HTMLButtonElement).disabled).toBe(true);
});

it('drops unknown deletion on a new login and never exposes the old target to the new account', async () => {
  api.del.mockRejectedValue(new Error('response lost'));
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: `data.deleteItem ${metric.name}` }));
  await screen.findByText('이 지표를 쓰는 곳이 없습니다. 삭제하면 지표 목록에서 사라집니다.');
  fireEvent.click(screen.getByRole('button', { name: '지표 삭제' }));
  await screen.findByText(/삭제 결과를 확인하지 못했습니다/);
  api.get.mockResolvedValue(response([]));
  switchAccount();
  expect(screen.queryByText(new RegExp(metric.name))).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: '같은 요청으로 삭제 결과 확인' })).toBeNull();
  expect(api.del).toHaveBeenCalledTimes(1);
});
it('keeps form state on healthy same-actor refresh without refetch or mutation', async () => {
  const token = (iat: number) =>
    `header.${btoa(JSON.stringify({ accessKeyData: { id: 19, authVersion: 0 }, iat }))}.signature`;
  setToken(token(1));
  setup();
  await screen.findByText(metric.name);
  fireEvent.click(screen.getByRole('button', { name: 'metric.add' }));
  fireEvent.change(screen.getByLabelText(/metric.form.name/), { target: { value: 'Retained draft' } });
  const reads = api.get.mock.calls.length;
  act(() => {
    setToken(token(2), true);
    window.dispatchEvent(new StorageEvent('storage', { key: 'accessToken' }));
  });
  expect(screen.getByDisplayValue('Retained draft')).toBeTruthy();
  expect(api.get).toHaveBeenCalledTimes(reads);
  expect(api.post).not.toHaveBeenCalled();
  expect(api.del).not.toHaveBeenCalled();
});

const onDatabase = { schemaName: 'shop', tableName: 'orders' };
const companyApi = () => {
  api.get.mockImplementation(async (path, params) =>
    response(
      path === '/metric'
        ? [{ id: 8, name: '매출', tableName: 'shop.orders', definition: JSON.stringify({ sourceId: 5, ...onDatabase }) }]
        : path === '/bi/sources'
        ? [
            { id: 4, name: '파일', engine: 'duckdb' },
            { id: 5, name: '매장 DB', engine: 'pg', databaseMetrics: true },
          ]
        : path === '/bi/sources/5/tables'
        ? [{ schemaName: 'shop', tableName: 'empty' }, onDatabase]
        : path === '/bi/sources/5/tables/columns' && params.tableName === 'orders'
        ? {
            columns: [
              { name: 'branch', numeric: false, temporal: false },
              { name: 'amount', numeric: true, temporal: false },
              { name: 'paid_at', numeric: false, temporal: true },
            ],
          }
        : [],
    ),
  );
  api.post.mockImplementation(async (path, body) =>
    path === '/bi/metrics'
      ? response({ id: 9, definition: { sourceId: 5, ...onDatabase } })
      : response({
          label: '매출',
          unit: '원',
          decimalPlaces: 0,
          rows: body.by
            ? [
                { name: '2026-12-28', value: 1200 },
                { name: null, value: null },
                { name: 'infinity', value: 'NaN' },
              ]
            : [{ value: '9007199254740993' }],
          complete: !body.by,
          ...(body.by && { timeZone: 'UTC', timeZoneSet: body.per === 'day' }),
        }),
  );
};
const choose = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

it('makes a metric from a table and a column that are picked, and shows its value', async () => {
  companyApi();
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'metric.company.add' }));
  await screen.findByRole('option', { name: '매장 DB' });
  expect(screen.queryByRole('option', { name: '파일' })).toBeNull();
  choose(/company.source/, '5');
  await screen.findByRole('option', { name: 'shop.orders' });
  choose(/company.table/, '1');
  await screen.findByRole('option', { name: 'amount' });
  expect(screen.queryByRole('option', { name: 'branch' })).toBeNull();
  choose(/company.column/, 'amount');
  const make = screen.getByRole('button', { name: 'metric.form.create' }) as HTMLButtonElement;
  expect(make.disabled).toBe(true);
  choose(/form.name/, '새 매출');
  fireEvent.click(make);
  // Every digit of a value that a number cannot hold.
  await screen.findByText('9007199254740993 원');
  expect(api.post.mock.calls[0].slice(0, 2)).toEqual([
    '/bi/metrics',
    {
      sourceId: 5,
      ...onDatabase,
      label: '새 매출',
      aggregation: 'SUM',
      column: 'amount',
      unit: '',
      decimalPlaces: 0,
      numberNotation: 'plain',
    },
  ]);
  expect(api.post.mock.calls[1].slice(0, 2)).toEqual(['/bi/metrics/values', { id: 9 }]);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('reads a company metric by period on its own route, and says what the server refused', async () => {
  companyApi();
  setup();
  fireEvent.click(await screen.findByRole('button', { name: 'metric.evaluateNamed 매출' }));
  await screen.findByRole('option', { name: 'paid_at' });
  choose('metric.company.by', 'paid_at');
  await screen.findByText('1,200 원');
  expect(api.post.mock.calls.every(([path]) => path === '/bi/metrics/values')).toBe(true);
  expect(api.post.mock.lastCall?.[1]).toEqual({ id: 8, by: 'paid_at', per: 'week' });
  expect(screen.getAllByText('metric.company.none')).toHaveLength(2);
  expect(screen.getByText('metric.company.notNumber')).toBeTruthy();
  expect(screen.getByText('metric.company.cut')).toBeTruthy();
  expect(screen.getByText('metric.company.zoneUnset UTC')).toBeTruthy();
  choose('metric.company.per', 'day');
  await screen.findByText('metric.company.zone UTC');
  api.post.mockRejectedValue({
    response: { status: 504, data: { success: false, code: 504, data: { code: 'DATABASE_SLOW', message: '멈췄습니다.' } } },
  });
  choose('metric.company.per', 'month');
  await screen.findByText('멈췄습니다.');
  expect(screen.queryByText('1,200 원')).toBeNull();
});

it('says in the language of the screen that the administrator switched the kind of database off', async () => {
  const off = { code: 'SOURCE_TYPE_OFF', message: 'This data source type is not available in this environment.' };
  api.get.mockImplementation(async path => {
    if (path === '/bi/sources/5/tables') throw { response: { status: 403, data: { success: false, data: off } } };
    return response(path === '/bi/sources' ? [{ id: 5, name: '주문', databaseMetrics: true }] : []);
  });
  setup();
  fireEvent.click(await screen.findByRole('button', { name: 'metric.company.add' }));
  await screen.findByText('주문');
  choose(/company.source/, '5');

  expect((await screen.findByRole('alert')).textContent).toContain('metric.company.typeOff');
  expect(screen.queryByText(/not available/)).toBeNull();
});

it('says what each saved metric calculates as the form for a proposal does, in one request', async () => {
  const saved = (id: number, more: object, definition: object | null = {}) => ({
    id,
    name: `지표 ${id}`,
    aggregation: 'SUM',
    expression: '____',
    tableName: 'uploaded_data',
    columnLabel: '금액 · ____',
    definition: definition && JSON.stringify(definition),
    ...more,
  });
  api.get.mockResolvedValue(
    response([
      saved(1, {}),
      saved(2, { aggregation: 'COUNT', expression: 'count_rows', columnLabel: undefined }),
      saved(3, { aggregation: 'AVG', expression: 'amount', columnLabel: undefined }, { sourceId: 5, ...onDatabase }),
      saved(4, { aggregation: 'MAX' }),
      saved(5, { groupBy: 'branch' }, null),
      saved(6, { groupBy: '__', groupByLabel: '지점 · __' }, null),
    ]),
  );
  setup();
  const lines = (await screen.findAllByRole('listitem')).map(item => item.querySelectorAll('p')[1].textContent);
  expect(lines).toEqual([
    'metric.proposal.SUM 금액 · ____',
    expect.stringContaining('metric.proposal.COUNT'),
    'metric.proposal.inTable shop.orders',
    'metric.proposal.inTable uploaded_data',
    'metric.calc.by metric.proposal.inTable uploaded_data',
    'metric.calc.by metric.proposal.inTable uploaded_data',
  ]);
  expect(api.get.mock.calls.map(([path]) => path).sort()).toEqual(['/database', '/metric']);
});

describe('changing a metric', () => {
  const none = { count: 0, open: [] };
  const kinds = ['dashboardDefinitions', 'studioDocuments', 'exploreViews', 'exportJobs'];
  const definition = {
    sourceId: 4,
    tableName: 'uploaded_data',
    label: '매출',
    aggregation: 'SUM',
    column: '__',
    unit: '원',
    decimalPlaces: 1,
  };
  const row = { id: 8, name: '매출', description: '매출', databaseId: 4, aggregation: 'SUM', expression: '__' };
  const columns = [
    { name: '__', label: '금액', numeric: true },
    { name: '___', label: '할인액', numeric: true },
  ];
  const open = async (impact: object = {}) => {
    api.get.mockImplementation(async path =>
      response(
        path === '/metric'
          ? // Older than the impact: someone changed the name since the list was read.
            [{ ...row, definition: JSON.stringify({ ...definition, label: '옛 이름' }) }]
          : path === '/metric/8/change-impact'
          ? {
              revision: 'r1',
              definition,
              dependencies: kinds.map(kind => ({ kind, count: 0 })),
              formulas: 0,
              weekReports: 0,
              artifacts: { reading: none, unclear: none },
              ...impact,
            }
          : path === '/bi/sources/4/metric-making'
          ? { name: '매장', owner: 'kim', supported: true, canMake: true, columns }
          : [],
      ),
    );
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'metric.change.openNamed 매출' }));
    await screen.findByText('metric.change.impact');
  };
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'metric.change.save' }));

  it('starts from the metric as it is, and sends the change with what was shown', async () => {
    api.put.mockResolvedValue(response({ id: 8, definition: { ...definition, column: '___' } }));
    api.post.mockResolvedValue(
      response({ label: '매출', unit: '원', decimalPlaces: 1, rows: [{ value: 5 }], complete: true }),
    );
    await open();
    expect(screen.getByText('metric.change.unused')).toBeTruthy();
    expect(screen.getByDisplayValue('매출')).toBeTruthy();
    expect((screen.getByLabelText(/proposal.file/) as HTMLSelectElement).disabled).toBe(true);
    choose(/company.column/, '___');
    expect(screen.getByText('metric.change.willBe metric.proposal.SUM 할인액')).toBeTruthy();
    save();
    await screen.findByText('5.0 원');
    expect(api.put.mock.calls[0].slice(0, 2)).toEqual([
      '/bi/metrics/8',
      {
        sourceId: 4,
        label: '매출',
        aggregation: 'SUM',
        column: '___',
        unit: '원',
        decimalPlaces: 1,
        numberNotation: 'plain',
        expectedRevision: 'r1',
      },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the condition that the metric has, and says so', async () => {
    const where = [{ column: '___', only: ['완료'] }];
    api.put.mockResolvedValue(response({ id: 8, label: '매출 · 상태가 완료', definition: { ...definition, where } }));
    await open({ definition: { ...definition, where } });
    expect(screen.getByText('metric.change.condition 할인액이 완료')).toBeTruthy();
    expect(screen.getByText('metric.change.willBe metric.proposal.SUM 금액 · 할인액이 완료')).toBeTruthy();
    save();
    await screen.findByRole('heading', { name: 'metric.evalResult 매출 · 상태가 완료' });
    expect(api.put.mock.calls[0][1]).not.toHaveProperty('where');
  });

  it('leads to the file of the metric, which is replaced elsewhere', async () => {
    await open();
    expect(screen.getByRole('link', { name: 'data.replaceFile' }).getAttribute('href')).toBe(
      '/explore?sourceId=4#file-versions',
    );
  });

  it('asks for a column, and calls none missing, when rows were counted', async () => {
    await open({ definition: { ...definition, aggregation: 'COUNT', column: '*' } });
    choose(/company.aggregation/, 'SUM');
    expect((screen.getByLabelText(/company.column/) as HTMLSelectElement).value).toBe('');
    expect(screen.queryByText('metric.change.missing')).toBeNull();
  });

  it('says that a page split by a column of the old table fails, only while another table is chosen', async () => {
    const tables = ['orders', 'refunds'].map(tableName => ({ schemaName: 'public', tableName }));
    await open({ definition: { ...definition, ...tables[0] } });
    const answers = api.get.getMockImplementation();
    api.get.mockImplementation(async (path, ...rest) =>
      path === '/bi/sources/4/metric-making'
        ? response({ name: '매장', owner: 'kim', supported: true, canMake: true, columns: null })
        : path === '/bi/sources/4/tables'
        ? response(tables)
        : path === '/bi/sources/4/tables/columns'
        ? response({ columns: [{ name: '__', numeric: true, temporal: false }] })
        : answers(path, ...rest),
    );
    fireEvent.click(screen.getByRole('button', { name: 'metric.form.cancel' }));
    fireEvent.click(await screen.findByRole('button', { name: 'metric.change.openNamed 매출' }));
    await screen.findByText('public.refunds');
    expect(screen.queryByText('metric.change.otherTable')).toBeNull();
    choose(/company.table/, '1');
    expect(screen.getByText('metric.change.otherTable')).toBeTruthy();
    choose(/company.table/, '0');
    expect(screen.queryByText('metric.change.otherTable')).toBeNull();
  });

  it('says first what the change reaches', async () => {
    await open({
      dependencies: kinds.map(kind => ({ kind, count: kind === 'dashboardDefinitions' ? 1 : 0 })),
      weekReports: 2,
      artifacts: { reading: { count: 2, open: [{ id: 'abc', title: '주간 현황' }] }, unclear: none },
    });
    expect(screen.getByRole('link', { name: '주간 현황' })).toBeTruthy();
    for (const text of [/artifacts.reading/, /artifacts.hidden/, /change.dashboards/, /change.weekReports/])
      expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('metric.change.unused')).toBeNull();
  });

  it('keeps the form and says why when someone else changed the metric', async () => {
    api.put.mockRejectedValue({
      response: {
        status: 409,
        data: { success: false, code: 409, data: { code: 'METRIC_CHANGED', message: '그 사이 바뀌었습니다.' } },
      },
    });
    await open();
    save();
    await screen.findByText('그 사이 바뀌었습니다.');
    expect(screen.getByRole('dialog', { name: 'metric.change.title' })).toBeTruthy();
  });
});

it('shows the value of a metric on a file with its unit, and how a sheet and a page read it', async () => {
  const definition = JSON.stringify({ sourceId: 4, tableName: 'uploaded_data' });
  const columns = [{ name: '___', label: '결제일', temporal: true }];
  api.get.mockImplementation(async path =>
    response(
      path === '/metric'
        ? [{ id: 2, name: '매출', aggregation: 'SUM', expression: '__', definition }]
        : path === '/bi/sources/4/metric-making'
        ? { name: '매장', owner: 'kim', supported: true, canMake: true, columns }
        : [],
    ),
  );
  api.post.mockImplementation(async (_, { by }) =>
    response({
      label: '매출',
      unit: '원',
      decimalPlaces: 2,
      rows: by ? [{ name: '2026-12-28', value: 7 }] : [{ value: 1593 }],
      complete: true,
    }),
  );
  setup();
  fireEvent.click(await screen.findByRole('button', { name: 'metric.evaluateNamed 매출' }));
  await screen.findByText('1,593.00 원');
  expect(screen.getByText('metric.use 2 =METRIC(2) vanillameta.metric(2)')).toBeTruthy();
  await screen.findByRole('option', { name: '결제일' });
  choose('metric.company.by', '___');
  await screen.findByText('7.00 원');
  expect(
    screen.getByText(
      'metric.use 2 =METRIC(2, "___", "2026-12-28", "week") vanillameta.metric(2, { by: "___", per: "week" })',
    ),
  ).toBeTruthy();
});

describe('a proposed metric', () => {
  const link = (fields: object) =>
    '#' +
    new URLSearchParams({
      sourceId: '5',
      aggregation: 'SUM',
      column: 'amount',
      label: '새 매출',
      unit: '원',
      decimalPlaces: '2',
      ...fields,
    });
  const making = (answer: object | Error) => {
    const others = api.get.getMockImplementation();
    api.get.mockImplementation(async (path, ...rest) => {
      if (path !== '/bi/sources/5/metric-making') return others?.(path, ...rest);
      if (answer instanceof Error) throw answer;
      return response({ name: '매장', owner: 'kim', supported: true, canMake: true, columns: null, ...answer });
    });
  };
  const made = () => api.post.mock.calls.filter(([path]) => path === '/bi/metrics').map(([, body]) => body);
  const create = () => screen.getByRole('button', { name: 'metric.form.create' }) as HTMLButtonElement;

  it('fills in the form for a company database, and is made only when the button is pressed', async () => {
    companyApi();
    making({});
    setup(link(onDatabase));
    // The calculation in words is that of the form, not of the link.
    await screen.findByText('metric.proposal.willMake metric.proposal.inTable shop.orders');
    expect(screen.getByRole('dialog', { name: 'metric.proposal.title' })).toBeTruthy();
    expect(screen.getByDisplayValue('새 매출')).toBeTruthy();
    expect(made()).toEqual([]);
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(made()).toEqual([
      {
        sourceId: 5,
        ...onDatabase,
        label: '새 매출',
        aggregation: 'SUM',
        column: 'amount',
        unit: '원',
        decimalPlaces: 2,
        numberNotation: 'plain',
      },
    ]);
  });

  it('is made on an uploaded file, which has no table to pick', async () => {
    companyApi();
    making({
      columns: [{ name: 'amount', numeric: true }, { name: 'rate', numeric: true, nonAdditive: true }, { name: 'branch' }],
    });
    api.post.mockResolvedValue(response({ id: 9, definition: { sourceId: 5, tableName: 'uploaded_data' } }));
    setup(link({}));
    await screen.findByText('metric.proposal.willMake metric.proposal.SUM amount');
    expect(screen.queryByLabelText(/company.table/)).toBeNull();
    for (const name of ['rate', 'branch']) expect(screen.queryByRole('option', { name })).toBeNull();
    choose(/company.aggregation/, 'COUNT');
    await screen.findByText(/willMake metric.proposal.COUNT/);
    choose(/company.aggregation/, 'SUM');
    fireEvent.click(create());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(made()).toEqual([
      {
        sourceId: 5,
        label: '새 매출',
        aggregation: 'SUM',
        column: 'amount',
        unit: '원',
        decimalPlaces: 2,
        numberNotation: 'plain',
      },
    ]);
  });

  it('calls a column what people call it, for who makes the metric and for who may not', async () => {
    const columns = [
      { name: '___________', label: '금액 & 세금', numeric: true },
      { name: '____', label: '할인율 · ____', numeric: true },
    ];
    making({ columns });
    const { unmount } = setup(link({ column: '___________' }));
    await screen.findByText('metric.proposal.willMake metric.proposal.SUM 금액 & 세금');
    expect(screen.getByRole('option', { name: '할인율 · ____' })).toBeTruthy();
    unmount();
    making({ columns, canMake: false });
    setup(link({ column: '____' }));
    await screen.findByText(/metric.proposal.SUM 할인율 · ____/);
  });

  it('says which rows a proposed metric counts, and saves it with them', async () => {
    const where = [{ column: 'status', only: ['완료'] }];
    const fields = { column: 'amount', where: JSON.stringify(where) };
    const columns = [
      { name: 'amount', numeric: true },
      { name: 'status', label: '상태' },
    ];
    companyApi();
    making({ columns, canMake: false });
    const { unmount } = setup(link(fields));
    expect(await screen.findByText(/metric.proposal.SUM amount · 상태가 완료/)).toBeTruthy();
    unmount();
    making({ columns });
    setup(link(fields));
    await screen.findByText('metric.proposal.willMake metric.proposal.SUM amount · 상태가 완료');
    fireEvent.click(create());
    await waitFor(() => expect(made()).toHaveLength(1));
    expect(made()[0].where).toEqual(where);
  });

  it('says that the same calculation is saved already, shows it, and lets the person go on', async () => {
    companyApi();
    making({});
    const others = api.get.getMockImplementation();
    const same = {
      id: 8,
      label: '지난 매출',
      definition: { sourceId: 5, ...onDatabase, aggregation: 'SUM', column: 'amount' },
    };
    const where = [{ column: 'status', only: ['완료'] }];
    const conditioned = { id: 9, label: '완료 매출', definition: { ...same.definition, where } };
    api.get.mockImplementation(async (path, ...rest) =>
      path === '/bi/metrics' ? response([conditioned, same]) : others?.(path, ...rest),
    );
    const { unmount } = setup(link(onDatabase));
    await screen.findByText('metric.proposal.same 지난 매출');
    choose(/company.aggregation/, 'AVG');
    expect(screen.queryByText(/proposal.same/)).toBeNull();
    choose(/company.aggregation/, 'SUM');
    expect(create().disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'metric.proposal.show' }));
    await screen.findByText('9007199254740993 원');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(made()).toEqual([]);
    unmount();
    setup(link(onDatabase));
    await screen.findByText('metric.proposal.same 지난 매출');
    fireEvent.click(create());
    await waitFor(() => expect(made()).toHaveLength(1));
  });

  it('says that no metric can be saved on another kind of source, and gives no link to send', async () => {
    making({ supported: false, canMake: false, columns: [] });
    setup(link({ aggregation: 'COUNT', column: '' }).replace('column=&', ''));
    await screen.findByText('metric.proposal.unsupported 매장');
    expect(screen.queryByText(/askOwner/)).toBeNull();
    for (const name of ['metric.proposal.copy', 'metric.form.create'])
      expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it.each([
    ['table', { ...onDatabase, tableName: 'salaries' }],
    ['column', { ...onDatabase, column: 'branch' }],
  ])('puts nothing in the place of a %s that is not there', async (field, fields) => {
    companyApi();
    making({});
    setup(link(fields));
    await screen.findByText('metric.proposal.missing');
    expect(create().disabled).toBe(true);
    expect((screen.getByLabelText(new RegExp(`company.${field}`)) as HTMLSelectElement).value).toBe('');
    expect(screen.queryByText(/willMake/)).toBeNull();
  });

  it('tells a person without the right whom to ask, and gives the link to send', async () => {
    making({ canMake: false });
    setup(link(onDatabase));
    await screen.findByText('metric.proposal.askOwner kim');
    expect(screen.getByText('새 매출')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'metric.proposal.copy' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'metric.form.create' })).toBeNull();
  });

  it('says that the data cannot be opened, without a name of it', async () => {
    making(Object.assign(new Error('403'), { response: { status: 403, data: {} } }));
    setup(link(onDatabase));
    await screen.findByText('metric.proposal.denied');
    expect(screen.queryByRole('button', { name: 'metric.proposal.copy' })).toBeNull();
  });

  it.each([
    ['another calculation', { aggregation: 'MAX' }],
    ['no column', { column: '' }],
    ['a source that is no number', { sourceId: '5/../6' }],
    ['a schema without a table', { schemaName: 'shop' }],
    ['a name that is too long', { label: 'a'.repeat(101) }],
  ])('is not opened from a link with %s', async (_, fields) => {
    setup(link(fields));
    await screen.findByText('metric.proposal.broken');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.get.mock.calls.some(([path]) => path.startsWith('/bi/'))).toBe(false);
  });
});
