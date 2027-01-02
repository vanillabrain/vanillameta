import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ko from '@/i18n/locales/ko';
import AiDashboardPanel from './AiDashboardPanel';
import { installRadixBrowserAPIs } from './dashboardTestUtils';

const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), sources: vi.fn() }));
vi.mock('@/helpers/apiHelper', () => ({ post: api.post, get: api.get }));
vi.mock('@/api/databaseService', () => ({ default: { selectDatabaseList: api.sources } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: any = {}) =>
      String(key.split('.').reduce((at: any, part) => at?.[part], ko) ?? options.defaultValue ?? key).replace(
        /{{(\w+)}}/g,
        (_, name) => options[name],
      ),
  }),
}));
vi.mock('@/widget/wrapper/WidgetViewer', () => ({ default: ({ title }: any) => <div>{title}</div> }));
installRadixBrowserAPIs();

const success = (data: any) => ({ data: { status: 'SUCCESS', data } });
const refusal = (message: string) => ({ response: { status: 400, data: { message } } });
const amount = (where?: any, more = {}) => ({
  label: '매출 합계',
  aggregation: 'SUM',
  column: '금액',
  unit: '원',
  decimalPlaces: 0,
  numberNotation: 'plain',
  ...more,
  ...(where ? { where } : {}),
});
const numbers = {
  key: 'total',
  measureKey: 'sales',
  chart: 'number',
  title: '매출',
};
const line = { key: 'daily', measureKey: 'sales', dimensionKey: 'day', chart: 'line', title: '날짜별 매출' };
/** What the server answers to a preview of the proposal. */
const compiled = (proposal: any, definitions: any = {}) => {
  const widgets = proposal.blocks.map(block => ({
    title: block.title,
    type: block.chart === 'line' ? 'CHART_LINE' : 'BOARD_NUMERIC',
    sql: 'SELECT 1',
    valueField: 'value',
    ...(block.chart === 'line' ? { categoryField: 'dimension' } : {}),
  }));
  const draft = { databaseId: 7, title: proposal.title, explanation: '', widgets };
  return {
    proposal,
    previewDigest: 'a'.repeat(64),
    draft,
    plan: {
      measures: proposal.measures.map(({ key, definition, reuse }) => ({
        key,
        identity: key,
        action: reuse ? 'reuse' : 'create',
        ...(reuse ? { metricId: reuse.metricId } : {}),
        definition: definition ?? definitions[key],
      })),
      dimensions: proposal.dimensions.map(one => ({ ...one, label: one.column, type: 'DATE' })),
    },
    preview: {
      draft,
      widgets: widgets.map(widget => ({ ...widget, fields: ['value', 'dimension'], datas: [{ value: 1, dimension: 'a' }] })),
    },
    columnLabels: {},
  };
};
const proposalOf = (measures: any[], blocks: any[] = [numbers]) => ({
  schemaVersion: 1,
  sourceId: 7,
  sourceRevision: 'v1',
  title: '매출 현황',
  measures,
  dimensions: blocks.some(({ dimensionKey }) => dimensionKey) ? [{ key: 'day', column: '주문일' }] : [],
  blocks,
});
const sales = (where?: any) => ({ key: 'sales', definition: amount(where) });
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const box = (name: RegExp) => screen.findByRole('checkbox', { name });
const previewed = () => api.post.mock.calls.map(([, body]) => body.proposal).filter(Boolean);

const open = (initialProposal?: any) =>
  render(
    <AiDashboardPanel open initialDatabaseId={7} initialProposal={initialProposal} onClose={vi.fn()} onSaved={vi.fn()} />,
  );
/** A preview that is there when the panel opens, as after starter questions. */
const shown = async (proposal: any, definitions?: any) => {
  api.post.mockResolvedValueOnce(success(compiled(proposal, definitions)));
  open(proposal);
  await waitFor(() => expect(button('저장').disabled).toBe(false));
};
const ask = async (answer: any, question = '완료된 주문만 매출') => {
  open();
  await waitFor(() => expect(screen.getByRole('combobox', { name: '데이터 소스' }).textContent).toBe('주문'));
  api.post.mockResolvedValueOnce(success(answer));
  fireEvent.change(screen.getByLabelText('분석하거나 수정할 내용'), { target: { value: question } });
  fireEvent.click(button('미리보기 생성'));
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000001' });
  api.sources.mockResolvedValue(success([{ id: 7, name: '주문', engine: 'duckdb' }]));
  api.get.mockImplementation(async (url, { column }) =>
    success(
      url.endsWith('/starters')
        ? { starters: [], proposal: { blocks: [] } }
        : column
        ? {
            column,
            label: '주문상태',
            values: [
              { value: '완료', count: 1200 },
              { value: '취소', count: 30 },
            ],
            more: true,
          }
        : { columns: [{ column: '상태', label: '주문상태' }] },
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('asks which values a word means, and shows the numbers of those without asking the model again', async () => {
  const proposal = proposalOf([sales([{ column: '상태', only: [] }]), { key: 'all', definition: amount() }]);
  const choice = {
    id: 'c1',
    column: '상태',
    label: '주문상태',
    kind: 'only',
    word: '완료',
    values: ['결제완료', '배송완료', '취소'],
    selected: [],
    measureKeys: ['sales'],
  };
  await ask({ proposal, conditionChoices: [choice] });
  expect(await screen.findByText('주문상태 열의 «완료»: 고른 값만 셉니다')).toBeTruthy();
  expect(document.activeElement?.textContent).toBe('어떤 값을 말씀하셨나요?');
  expect((screen.getByLabelText('분석하거나 수정할 내용') as HTMLTextAreaElement).value).toBe('완료된 주문만 매출');
  expect(button('고른 값으로 미리보기').disabled).toBe(true);
  expect(button('저장').disabled).toBe(true);
  fireEvent.click(await box(/^결제완료/));
  fireEvent.click(await box(/^배송완료/));
  const chosen = proposalOf([sales([{ column: '상태', only: ['결제완료', '배송완료'] }]), proposal.measures[1]]);
  api.post
    .mockRejectedValueOnce(refusal('«상태» 열에 없는 값입니다: «결제완료». 값을 다시 골라 주세요.'))
    .mockResolvedValueOnce(success(compiled(chosen)));
  fireEvent.click(button('고른 값으로 미리보기'));
  expect(await screen.findByText(/열에 없는 값입니다/)).toBeTruthy();
  fireEvent.click(button('고른 값으로 미리보기'));
  await waitFor(() => expect(button('저장').disabled).toBe(false));
  expect(previewed()).toEqual([chosen, chosen]);
  expect(api.post.mock.calls.slice(1).map(([url]) => url)).toEqual([
    '/bi/analysis-proposals/preview',
    '/bi/analysis-proposals/preview',
  ]);
  expect(screen.queryByText('어떤 값을 말씀하셨나요?')).toBeNull();
  expect(screen.getAllByText('상태가 결제완료 또는 배송완료').length).toBeGreaterThan(0);
});

it('takes the choice away when the question is written again', async () => {
  const choice = { id: 'c1', column: '상태', label: '주문상태', kind: 'only', word: '완료', selected: [] };
  await ask({
    proposal: proposalOf([sales([{ column: '상태', only: [] }])]),
    conditionChoices: [{ ...choice, values: ['결제완료', '배송완료'], measureKeys: ['sales'] }],
  });
  expect(await screen.findByText('어떤 값을 말씀하셨나요?')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('분석하거나 수정할 내용'), { target: { value: '지점별 매출' } });
  expect(screen.queryByText('어떤 값을 말씀하셨나요?')).toBeNull();
});

it('ticks what the word already means, and leaves those out for an except', async () => {
  const proposal = proposalOf([sales([{ column: '상태', except: ['취소'] }])]);
  await ask({
    proposal,
    conditionChoices: [
      {
        id: 'c1',
        column: '상태',
        label: '상태',
        kind: 'except',
        word: '취소',
        values: ['취소', '부분취소', '완료'],
        selected: ['취소'],
        measureKeys: ['sales'],
      },
    ],
  });
  expect((await box(/^취소/)).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(await box(/^부분취소/));
  api.post.mockResolvedValueOnce(success(compiled(proposal)));
  fireEvent.click(button('고른 값으로 미리보기'));
  await waitFor(() => expect(previewed()).toHaveLength(1));
  expect(previewed()[0].measures[0].definition.where).toEqual([{ column: '상태', except: ['취소', '부분취소'] }]);
});

it('puts a condition on every metric of a preview and takes it off again', async () => {
  const proposal = proposalOf(
    [
      { key: 'sales', reuse: { metricId: 3, definitionVersion: 2 } },
      { key: 'rate', definition: amount(undefined, { label: '할인율', aggregation: 'RATIO_SUM' }) },
    ],
    [numbers, { ...numbers, key: 'rate', measureKey: 'rate', title: '할인율' }],
  );
  await shown(proposal, { sales: amount(undefined, { businessBasis: null }) });
  expect(screen.getAllByText('조건 없음')).toHaveLength(2);
  fireEvent.click(button('이 조건만 보기'));
  expect(screen.getByText(/할인율에는 걸지 않습니다/)).toBeTruthy();
  fireEvent.change(await screen.findByLabelText('조건을 걸 열'), { target: { value: '상태' } });
  fireEvent.click(await box(/^취소 \(30건\)/));
  expect(screen.getByText('많이 나온 값 50개만 보입니다.')).toBeTruthy();
  fireEvent.click(screen.getByRole('radio', { name: '고른 값 빼고' }));
  const conditioned = proposalOf([sales([{ column: '상태', except: ['취소'] }]), proposal.measures[1]], proposal.blocks);
  api.post.mockResolvedValueOnce(success(compiled(conditioned)));
  fireEvent.click(button('이 조건으로 보기'));
  await waitFor(() => expect(button(/^조건 빼기/)).toBeTruthy());
  expect(previewed()[1]).toEqual(conditioned);
  expect(screen.getAllByText('조건 없음')).toHaveLength(1);
  expect(screen.queryByLabelText('조건을 걸 열')).toBeNull();
  expect(api.post.mock.calls.every(([url]) => url === '/bi/analysis-proposals/preview')).toBe(true);
  api.post.mockResolvedValueOnce(success(compiled(proposalOf([sales(), proposal.measures[1]], proposal.blocks))));
  fireEvent.click(button('조건 빼기: 상태가 취소가 아닌 것'));
  await waitFor(() => expect(screen.getAllByText('조건 없음')).toHaveLength(2));
  expect(previewed()[2].measures[0]).toEqual(sales());
});

it('can still save what it shows when a condition is refused', async () => {
  await shown(proposalOf([sales()]));
  fireEvent.click(button('이 조건만 보기'));
  fireEvent.change(await screen.findByLabelText('조건을 걸 열'), { target: { value: '상태' } });
  fireEvent.click(await box(/^완료/));
  api.post.mockRejectedValueOnce(refusal('조건은 서로 다른 열로 1개에서 3개까지 걸 수 있습니다.'));
  fireEvent.click(button('이 조건으로 보기'));
  expect(await screen.findByText(/3개까지 걸 수 있습니다/)).toBeTruthy();
  await waitFor(() => expect(button('저장').disabled).toBe(false));
  api.post.mockResolvedValueOnce(success({ id: 21 }));
  fireEvent.click(button('저장'));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(3));
  expect(api.post.mock.calls[2][1].proposal).toEqual(proposalOf([sales()]));
});

it('says that a ratio cannot take a condition instead of offering one', async () => {
  await shown(proposalOf([{ key: 'sales', definition: amount(undefined, { aggregation: 'WEIGHTED_AVG' }) }]));
  expect(screen.getByText('비율, 가중평균, 계산 지표에는 조건을 걸 수 없습니다.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '이 조건만 보기' })).toBeNull();
});

it('says how a line groups its dates, and groups them by week', async () => {
  const proposal = proposalOf([sales()], [line, { ...line, key: 'monthly', timeGrain: 'month', title: '월 매출' }]);
  await shown(proposal);
  const grains = screen.getAllByLabelText('날짜 묶음') as HTMLSelectElement[];
  expect(grains.map(({ selectedOptions }) => selectedOptions[0].textContent)).toEqual(['일별', '월별']);
  api.post.mockResolvedValueOnce(success(compiled(proposal)));
  fireEvent.change(grains[0], { target: { value: 'week' } });
  await waitFor(() => expect(previewed()).toHaveLength(2));
  expect(previewed()[1].blocks).toEqual([{ ...line, timeGrain: 'week' }, proposal.blocks[1]]);
});

it('names the new grouping in a title that named the old one', async () => {
  const proposal = proposalOf([sales()], [{ ...line, timeGrain: 'week', title: '주별 매출' }]);
  await shown(proposal);
  api.post.mockResolvedValueOnce(success(compiled(proposal)));
  fireEvent.change(screen.getByLabelText('날짜 묶음'), { target: { value: 'month' } });
  await waitFor(() => expect(previewed()).toHaveLength(2));
  expect(previewed()[1].blocks).toEqual([{ ...line, timeGrain: 'month', title: '월별 매출' }]);
});
