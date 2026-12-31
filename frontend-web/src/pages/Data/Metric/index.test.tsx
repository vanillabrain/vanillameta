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
      [key, args?.name ?? args?.zone ?? args?.calculation ?? args?.table ?? args?.column ?? args?.owner]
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
  await screen.findByRole('dialog', { name: '지표 삭제 영향' });
  await screen.findByText('현재 확인한 사용처가 없습니다. 삭제한 지표는 사용 목록에서 제외됩니다.');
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
  await screen.findByText('현재 확인한 사용처가 없습니다. 삭제한 지표는 사용 목록에서 제외됩니다.');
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
  await screen.findByRole('button', { name: '목록 다시 읽기' });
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
  await screen.findByRole('button', { name: '목록 다시 읽기' });
  expect(screen.queryByText('metric.empty')).toBeNull();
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
  await screen.findByText('현재 확인한 사용처가 없습니다. 삭제한 지표는 사용 목록에서 제외됩니다.');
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

it('says what each saved metric calculates as the form for a proposal does, in one request', async () => {
  const saved = (id: number, more: object, definition: object | null = {}) => ({
    id,
    name: `지표 ${id}`,
    aggregation: 'SUM',
    expression: '____',
    tableName: 'uploaded_data',
    columnLabel: '금액',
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
      saved(6, { groupBy: '__', groupByLabel: '지점' }, null),
    ]),
  );
  setup();
  const lines = (await screen.findAllByRole('listitem')).map(item => item.querySelectorAll('p')[1].textContent);
  expect(lines).toEqual([
    'metric.proposal.SUM 금액 · ____',
    expect.stringContaining('metric.proposal.COUNT'),
    'metric.proposal.inTable shop.orders',
    'MAX(금액 · ____) FROM uploaded_data',
    'SUM(금액 · ____) FROM uploaded_data GROUP BY branch',
    'SUM(금액 · ____) FROM uploaded_data GROUP BY 지점 · __',
  ]);
  expect(api.get.mock.calls.map(([path]) => path).sort()).toEqual(['/database', '/metric']);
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
      { name: '____', label: '할인율', numeric: true },
    ];
    making({ columns });
    const { unmount } = setup(link({ column: '___________' }));
    await screen.findByText('metric.proposal.willMake metric.proposal.SUM 금액 & 세금 · ___________');
    expect(screen.getByRole('option', { name: '할인율 · ____' })).toBeTruthy();
    unmount();
    making({ columns, canMake: false });
    setup(link({ column: '____' }));
    await screen.findByText(/metric.proposal.SUM 할인율 · ____/);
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
