import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ArtifactBody from './ArtifactBody';
import { withImages } from './shownImages';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const post = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', async load => ({ ...(await load<object>()), post }));
vi.mock('echarts-for-react', () => ({ default: () => <div /> }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const draw = (kind: 'sheet' | 'chart' | 'html', content: Record<string, unknown>) =>
  render(<ArtifactBody artifact={{ kind, content }} reader="member" title="Sales" />).container;
const sheet = (columns: number, value: string | number) =>
  draw('sheet', {
    columns: Array.from({ length: columns }, (_, index) => `c${index}`),
    rows: [Array.from({ length: columns }, () => value)],
  });

it('prints only the artifact and its title, also when the content cannot be drawn', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const area = draw('chart', { chartType: 'unknown' }).querySelector('[data-print-area]');
  expect(area?.contains(screen.getByRole('alert'))).toBe(true);
  expect(area?.textContent).toContain('Sales');
});

it('leaves the printing of a web page alone', () => {
  expect(draw('html', { html: '<p>x</p>' }).querySelector('[data-print-area]')).toBeNull();
});

it('turns the paper only for a table whose words do not fit next to each other', () => {
  const wide = (container: HTMLElement) => !!container.querySelector('[data-print-wide]');
  expect(wide(sheet(5, 1234))).toBe(false);
  expect(wide(sheet(3, 'many short words '.repeat(20)))).toBe(false);
  expect(wide(sheet(20, 1234))).toBe(true);
  expect(wide(sheet(6, 123456789012345))).toBe(true);
});

it('groups the digits of amounts, but not of years, ids and codes', () => {
  const area = draw('sheet', {
    columns: ['Number of orders', '회계', '주문번호', '2026년도 (원)', 'Paid', 'Note'],
    rows: [
      [11000, 2025, 100234, 12000000, 2000.5, '12000'],
      [null, 2026, 100235, 0, -5380, 7000],
    ],
  });
  const cells = Array.from(area.querySelectorAll('td')).map(cell => cell.textContent);
  expect(cells.slice(0, 6)).toEqual(['11,000', '2025', '100234', '12,000,000', '2,000.5', '12000']);
  expect(cells.slice(6)).toEqual(['', '2026', '100235', '0', '-5,380', '7000']);
});

it('shows what the formulas come to, groups them like the other amounts and keeps the formula at hand', async () => {
  const area = draw('sheet', {
    columns: ['Item', 'Cost'],
    rows: [
      ['Rent', 1200],
      ['Total', '=SUM(B2:B2)*2'],
      ['Share', '=B2/0'],
    ],
  });
  const texts = () => Array.from(area.querySelectorAll('td')).map(cell => cell.textContent);
  expect(texts()).toEqual(['Rent', '1,200', 'Total', '…', 'Share', '…']);
  expect(await screen.findByText('2,400')).toHaveAttribute('title', '=SUM(B2:B2)*2');
  expect(texts()).toEqual(['Rent', '1,200', 'Total', '2,400', 'Share', '#DIV/0!']);
});

it('sorts and filters only for the person who looks, with the total of every row below', async () => {
  const area = draw('sheet', {
    columns: ['Team', 'Cost'],
    rows: [
      ['Sales', 20],
      ['Support', 5],
      ['Sales', 10],
      ['Total', '=SUM(B2:B4)'],
    ],
  });
  await screen.findByText('35');
  const lines = () => Array.from(area.querySelectorAll('tbody tr')).map(row => row.textContent);
  const [team, cost] = screen.getAllByRole('button', { name: 'aiArtifact.sheet.viewMenu' });
  fireEvent.click(cost);
  fireEvent.click(await screen.findByRole('button', { name: 'aiArtifact.sheet.sortUp' }));
  expect(lines()).toEqual(['Support5', 'Sales10', 'Sales20', 'Total35']);
  fireEvent.click(cost);
  fireEvent.click(team);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Sales' }));
  expect(lines()).toEqual(['Support5', 'Total35']);
  expect(screen.getByRole('status')).toHaveTextContent('aiArtifact.sheet.filtered');
  fireEvent.click(screen.getByRole('button', { name: 'aiArtifact.sheet.showAll', hidden: true }));
  expect(lines()).toEqual(['Sales20', 'Support5', 'Sales10', 'Total35']);
});

it('lines up amounts with a currency like numbers, and groups their total', async () => {
  const area = draw('sheet', {
    columns: ['a', 'b'],
    rows: [
      ['₩3,000', '1개'],
      ['1,200원', 2],
      ['=SUM(A2:A3)', 3],
    ],
  });
  const total = await screen.findByText('4,200');
  expect(total).toHaveClass('text-right');
  expect(area.querySelector('tbody td')).toHaveClass('text-right');
  expect(screen.getByText('1개')).not.toHaveClass('text-right');
});

it('shortens what a division comes to, and nothing that was typed', async () => {
  const area = draw('sheet', {
    columns: ['a', 'b'],
    rows: [
      ['=2/3', 0.123456],
      ['=100000/3', 1],
      ['=1/30000', 1],
    ],
  });
  await screen.findByText('0.6667');
  expect(Array.from(area.querySelectorAll('tbody td')).map(cell => cell.textContent)).toEqual([
    '0.6667',
    '0.123456',
    '33,333.3333',
    '1',
    '0.00003333',
    '1',
  ]);
});

it('reads a company metric into a cell, and into the total', async () => {
  post.mockResolvedValue({
    data: { data: { label: '매출', unit: null, decimalPlaces: 0, rows: [{ value: 70 }], complete: true } },
  });
  draw('sheet', {
    columns: ['a', 'b'],
    rows: [
      ['now', '=METRIC(7)'],
      ['more', 5],
      ['sum', '=SUM(B2:B3)'],
    ],
  });
  expect(await screen.findByText('75')).toBeInTheDocument();
  expect(post.mock.calls.at(-1)?.[1]).toEqual({ id: 7 });
  expect(screen.getByText('aiArtifact.metrics.readAt')).toBeInTheDocument();
});

it('shows an error and no zero to someone without access to the metric', async () => {
  post.mockRejectedValue({ response: { status: 403 } });
  draw('sheet', {
    columns: ['a', 'b'],
    rows: [
      ['now', '=METRIC(7)'],
      ['sum', '=SUM(B2:B2)+5'],
    ],
  });
  expect(await screen.findAllByText('#N/A')).toHaveLength(2);
  expect(screen.getByText('aiArtifact.metrics.denied')).toBeInTheDocument();
});

it.each([
  ['after the sheet was made', '2026-12-01T00:00:00.000Z', 1],
  ['before the sheet was made', '2026-12-25T00:00:00.000Z', 0],
])('says next to a sheet that a calculation changed %s: %s', async (_when, madeAt, times) => {
  const calculationChangedAt = '2026-12-20T01:02:03.000Z';
  post.mockResolvedValue({
    data: {
      data: { label: '매출', unit: null, decimalPlaces: 0, rows: [{ value: 70 }], complete: true, calculationChangedAt },
    },
  });
  const content = { columns: ['a'], rows: [['=METRIC(7)'], ['=METRIC(7)+1']] };
  render(<ArtifactBody artifact={{ kind: 'sheet', content }} reader="member" madeAt={madeAt} />);
  expect(await screen.findByText('71')).toBeInTheDocument();
  expect(screen.queryAllByText('aiArtifact.metrics.calculationChanged')).toHaveLength(times);
});

it('says next to a page that a calculation changed after it was made', async () => {
  const values = { label: 'Revenue', unit: null, decimalPlaces: 0, rows: [{ value: 311 }], complete: true };
  post.mockResolvedValue({ data: { data: { ...values, calculationChangedAt: '2026-12-20T01:02:03.000Z' } } });
  vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'Connection-Allowlist': '()' } }));
  const artifact = { kind: 'html' as const, content: { html: '<p>x</p>' } };
  const { container } = render(<ArtifactBody artifact={artifact} reader="member" madeAt="2026-12-01T00:00:00.000Z" />);
  const source = container.querySelector('iframe')?.contentWindow as Window;
  vi.spyOn(source, 'postMessage').mockImplementation(() => undefined);
  act(
    () =>
      void window.dispatchEvent(new MessageEvent('message', { data: { metric: { ask: 1, id: 7 }, sealed: true }, source })),
  );
  expect(await screen.findByText('aiArtifact.metrics.calculationChanged')).toBeInTheDocument();
  vi.unstubAllGlobals();
});

it.each(['사번', 'user_id', 'Order ID', 'Order Number', 'orderId', 'customerCode', '우편번호', 'No.'])(
  'leaves the numbers of %s as they are',
  name => {
    expect(draw('sheet', { columns: [name], rows: [[100234]] }).querySelector('td')?.textContent).toBe('100234');
  },
);

it('takes no marked part from a page that has read a number, as the page could hide the number in it', async () => {
  const values = { label: 'Revenue', unit: null, decimalPlaces: 0, rows: [{ value: 311 }], complete: true };
  post.mockResolvedValue({ data: { data: values } });
  vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'Connection-Allowlist': '()' } }));
  const onSelect = vi.fn();
  const artifact = { kind: 'html' as const, content: { html: '<p>x</p>' } };
  const { container } = render(<ArtifactBody artifact={artifact} reader="member" title="Sales" onSelect={onSelect} />);
  const page = container.querySelector('iframe')?.contentWindow as Window;
  const given = vi.spyOn(page, 'postMessage').mockImplementation(() => undefined);
  const say = (data: unknown) =>
    act(async () => void window.dispatchEvent(new MessageEvent('message', { data, source: page })));
  const part = { text: 'Title', before: '', after: '' };
  await say({ selected: part });
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Title' }));
  await say({ metric: { ask: 1, id: 7 }, sealed: true });
  await vi.waitFor(() => expect(given).toHaveBeenCalledWith({ metricAnswer: { ask: 1, data: values } }, '*'));
  expect(onSelect).toHaveBeenLastCalledWith(null);
  onSelect.mockClear();
  await say({ selected: { ...part, text: 'Title 311' } });
  expect(onSelect).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('leaves the selection of the next page alone when an answer for the replaced page comes late', async () => {
  const values = { label: 'Revenue', unit: null, decimalPlaces: 0, rows: [{ value: 311 }], complete: true };
  let arrive: (response: unknown) => void = () => undefined;
  post.mockImplementation(() => new Promise(resolve => (arrive = resolve)));
  vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'Connection-Allowlist': '()' } }));
  const onSelect = vi.fn();
  const body = (html: string) => (
    <ArtifactBody
      artifact={{ kind: 'html' as const, content: { html } }}
      reader="member"
      title="Sales"
      onSelect={onSelect}
    />
  );
  const { container, rerender } = render(body('<p>old</p>'));
  const source = container.querySelector('iframe')?.contentWindow as Window;
  post.mockClear();
  await act(
    async () =>
      void window.dispatchEvent(new MessageEvent('message', { data: { metric: { ask: 1, id: 7 }, sealed: true }, source })),
  );
  await vi.waitFor(() => expect(post).toHaveBeenCalled());
  rerender(body('<p>new</p>'));
  onSelect.mockClear();
  await act(async () => arrive({ data: { data: values } }));
  expect(onSelect).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

it('puts the pictures of a page into it before the frame gets it, and leaves an unknown address', () => {
  const page = '<img src="vm-image:0123456789abcdef"><i style="background:url(vm-image:ffffffffffffffff)">';
  expect(withImages(page, { '0123456789abcdef': 'data:image/png;base64,AAAA' })).toBe(
    '<img src="data:image/png;base64,AAAA"><i style="background:url(vm-image:ffffffffffffffff)">',
  );
});

const failed = { kind: 'TypeError', line: 4, message: 'Total 311 is wrong' };

it('offers to fix a page that failed, with what went wrong', async () => {
  const onFix = vi.fn();
  const artifact = { kind: 'html' as const, content: { html: '<p>x</p>' } };
  const { container, getByRole, queryByRole, rerender } = render(
    <ArtifactBody artifact={artifact} reader="member" onFix={onFix} />,
  );
  expect(queryByRole('status')).toBeNull();
  const source = container.querySelector('iframe')?.contentWindow as Window;
  await act(async () => void window.dispatchEvent(new MessageEvent('message', { data: { failed }, source })));
  getByRole('button', { name: 'aiArtifact.ai.fix' }).click();
  expect(onFix).toHaveBeenCalledWith(failed);
  rerender(<ArtifactBody artifact={artifact} reader="member" />);
  expect(getByRole('status')).toHaveTextContent('aiArtifact.pageFailed');
  expect(queryByRole('button')).toBeNull();
  rerender(<ArtifactBody artifact={{ ...artifact, content: { html: '<p>fixed</p>' } }} reader="member" />);
  expect(queryByRole('status')).toBeNull();
});

it('gives no word of a failure from a page that has read a number', async () => {
  const values = { label: 'Revenue', unit: null, decimalPlaces: 0, rows: [{ value: 311 }], complete: true };
  post.mockResolvedValue({ data: { data: values } });
  vi.stubGlobal('fetch', async () => new Response(null, { headers: { 'Connection-Allowlist': '()' } }));
  const onFix = vi.fn();
  const artifact = { kind: 'html' as const, content: { html: '<p>x</p>' } };
  const { container, getByRole } = render(<ArtifactBody artifact={artifact} reader="member" onFix={onFix} />);
  const source = container.querySelector('iframe')?.contentWindow as Window;
  const given = vi.spyOn(source, 'postMessage').mockImplementation(() => undefined);
  const say = (data: unknown) => act(async () => void window.dispatchEvent(new MessageEvent('message', { data, source })));
  await say({ metric: { ask: 1, id: 7 }, sealed: true });
  await vi.waitFor(() => expect(given).toHaveBeenCalledWith({ metricAnswer: { ask: 1, data: values } }, '*'));
  await say({ failed });
  getByRole('button', { name: 'aiArtifact.ai.fix' }).click();
  expect(onFix).toHaveBeenCalledWith(null);
  vi.unstubAllGlobals();
});
