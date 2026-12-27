import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ArtifactBody from './ArtifactBody';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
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

it.each(['사번', 'user_id', 'Order ID', 'Order Number', 'orderId', 'customerCode', '우편번호', 'No.'])(
  'leaves the numbers of %s as they are',
  name => {
    expect(draw('sheet', { columns: [name], rows: [[100234]] }).querySelector('td')?.textContent).toBe('100234');
  },
);
