import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiArtifactService } from '@/api/aiArtifactService';
import { dropDraft } from '../keptDrafts';
import type { SheetContent } from './sheetCells';
import SheetEditor from './SheetEditor';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, { name, value, column, row }: Record<string, unknown> = {}) =>
      [key.split('.').pop(), name, value, column, row].filter(part => part !== undefined).join(' '),
  }),
}));
vi.mock('@/api/aiArtifactService', () => ({ aiArtifactService: { update: vi.fn(), detail: vi.fn() } }));
const key = 'sheet-editor-test';
const costs = {
  columns: ['item', 'count', 'price', 'amount'],
  rows: [
    ['b', 2, 10, '=B2*C2'],
    ['a', 3, 5, '=B3*C3'],
    ['합계', null, null, '=SUM(D2:D3)'],
  ],
};
const onClose = vi.fn();
const open = (content: SheetContent = costs) => {
  const artifact = { id: 'one', kind: 'sheet', title: '비용', content, revision: 3, images: {} } as any;
  return render(
    <MemoryRouter>
      <SheetEditor artifact={artifact} keepAs={key} actions={null} onReload={async () => undefined} onClose={onClose} />
    </MemoryRouter>,
  );
};
const field = () => document.activeElement as HTMLTextAreaElement;
const press = (name: string, more = {}) => fireEvent.keyDown(field(), { key: name, ...more });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const cell = (at: string) => document.querySelector(`td[data-cell="${at}"]`) as HTMLElement;
const column = (index: number) =>
  Array.from(document.querySelectorAll(`td[data-cell$=":${index}"]`)).map(({ textContent }) => textContent);
const saved = () => vi.mocked(aiArtifactService.update).mock.calls.slice(-1)[0][3] as SheetContent;
const done = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'done' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
};
const pick = async (menu: string, item: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name: menu }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: item }));
  await waitFor(() => expect(field().tagName).toBe('TEXTAREA'));
};
const clipboard = () => {
  const held = { text: '' };
  return { getData: () => held.text, setData: (_type: string, text: string) => void (held.text = text) };
};

beforeEach(() => {
  let revision = 3;
  onClose.mockReset();
  vi.mocked(aiArtifactService.update)
    .mockReset()
    .mockImplementation(async () => (revision += 1));
});
afterEach(() => {
  cleanup();
  dropDraft(key);
});

it('takes what is typed into the chosen cell, calculates again and saves it', async () => {
  open();
  await waitFor(() => expect(column(3)).toEqual(['amount', '20', '15', '35']));
  press('ArrowRight');
  type('1,200');
  press('Enter');
  expect(cell('0:1').textContent).toBe('1,200');
  await waitFor(() => expect(column(3)).toEqual(['amount', '12,000', '15', '12,015']));
  // The cell below has the keyboard now.
  type('4');
  press('Tab');
  expect(field()).toHaveAccessibleName('cell C3 5');
  await done();
  expect(saved().rows.slice(0, 2)).toEqual([
    ['b', 1200, 10, '=B2*C2'],
    ['a', 4, 5, '=B3*C3'],
  ]);
});

it('leaves Enter to Korean input until the letters are done, and Escape drops what was typed', () => {
  open();
  type('가');
  press('Enter', { isComposing: true });
  expect(field()).toHaveValue('가');
  press('Escape');
  expect(cell('0:0').textContent).toBe('b');
});

it('stores a line typed above the table once, and undoes it in one step', async () => {
  open();
  const line = screen.getByRole('textbox', { name: 'formulaLine' });
  line.focus();
  fireEvent.change(line, { target: { value: 'c' } });
  fireEvent.keyDown(line, { key: 'Enter' });
  expect(cell('0:0').textContent).toBe('c');
  fireEvent.click(screen.getByRole('button', { name: 'undo' }));
  expect(cell('0:0').textContent).toBe('b');
  expect(screen.getByRole('button', { name: 'undo' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'redo' }));
  expect(cell('0:0').textContent).toBe('c');
});

it('puts a table from a spreadsheet where the cell is, with amounts as numbers and codes as text', async () => {
  open({ columns: ['a'], rows: [['x']] });
  press('ArrowUp');
  const text = 'Region\tSales\tCode\nSeoul\t1,200\t007\nBusan\t\t008\n';
  fireEvent.paste(field(), { clipboardData: { getData: () => text } });
  await done();
  expect(saved()).toEqual({
    columns: ['Region', 'Sales', 'Code'],
    rows: [
      ['Seoul', 1200, '007'],
      ['Busan', null, '008'],
    ],
  });
});

it('copies a formula down with its references moved, and gives other programs the values', async () => {
  open({
    columns: ['n', 'double'],
    rows: [
      [1, '=A2*2'],
      [2, null],
      [3, null],
    ],
  });
  await waitFor(() => expect(column(1)).toEqual(['double', '2', '', '']));
  const clipboardData = clipboard();
  press('ArrowRight');
  fireEvent.copy(field(), { clipboardData });
  expect(clipboardData.getData()).toBe('2');
  press('ArrowDown');
  press('ArrowDown', { shiftKey: true });
  fireEvent.paste(field(), { clipboardData });
  await waitFor(() => expect(column(1)).toEqual(['double', '2', '4', '6']));
  await done();
  expect(saved().rows.map(row => row[1])).toEqual(['=A2*2', '=A3*2', '=A4*2']);
});

it('sorts for everyone with the total below, and says so when a formula would change', async () => {
  open();
  await waitFor(() => expect(column(3)[3]).toBe('35'));
  await pick('columnMenu item A', 'sortUp');
  await waitFor(() => expect(column(0)).toEqual(['item', 'a', 'b', '합계']));
  await waitFor(() => expect(column(3)).toEqual(['amount', '15', '20', '35']));
  await done();
  cleanup();
  dropDraft(key);
  open({
    columns: ['a', 'b'],
    rows: [
      [2, '=SUM(A2:A3)'],
      [1, null],
      [0, null],
    ],
  });
  await waitFor(() => expect(column(1)[1]).toBe('3'));
  await pick('columnMenu a A', 'sortUp');
  expect(await screen.findByRole('alert')).toHaveTextContent('sortTorn');
  expect(column(0)).toEqual(['a', '2', '1', '0']);
});

it('adds and removes rows with the totals following', async () => {
  open();
  await waitFor(() => expect(column(3)[3]).toBe('35'));
  await pick('rowMenu 3', 'rowBelow');
  type('c');
  press('Enter');
  await done();
  expect(saved().rows.map(row => row[3])).toEqual(['=B2*C2', '=B3*C3', null, '=SUM(D2:D4)']);
  expect(saved().rows[2][0]).toBe('c');
});

it('keeps what is being typed when Back in the browser takes the editor away', async () => {
  const { unmount } = open();
  type('typed');
  unmount();
  await waitFor(() => expect(saved().rows[0][0]).toBe('typed'));
});

it('cuts what the server would refuse, and says so', async () => {
  open();
  fireEvent.paste(field(), { clipboardData: { getData: () => 'x'.repeat(10_001) } });
  expect(screen.getByText(/^cellCut/)).toBeVisible();
  press('ArrowUp');
  fireEvent.paste(field(), { clipboardData: { getData: () => `\t${'n'.repeat(201)}` } });
  expect(screen.getByText(/^cellCut/)).toBeVisible();
  await done();
  expect(saved().rows[0][0]).toHaveLength(10_000);
  expect(saved().columns.slice(0, 2)).toEqual(['defaultColumn 1', 'n'.repeat(200)]);
});

it('does not save an order that gives a company metric away', async () => {
  open({
    columns: ['item', 'sales'],
    rows: [
      ['a', '=METRIC(1,"city","a")'],
      ['b', '=B2*2'],
    ],
  });
  await pick('columnMenu sales B', 'sortDown');
  expect(await screen.findByText('sortMetric')).toBeVisible();
  expect(column(0)).toEqual(['item', 'a', 'b']);
});
