import React, { useState } from 'react';
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useCalculatedSheet } from './useCalculatedSheet';
import SheetBody from './SheetBody';

vi.mock('react-i18next', () => {
  const t = (key: string, args?: object) => (args ? `${key} ${JSON.stringify(args)}` : key);
  return { useTranslation: () => ({ t }) };
});
const post = vi.hoisted(() => vi.fn());
vi.mock('@/helpers/apiHelper', () => ({ get: vi.fn(), post }));
afterEach(cleanup);

it('tells of a sheet once, also when a new version has other columns', async () => {
  const told = vi.fn();
  const Screen = ({ content }: { content: Record<string, unknown> }) => {
    const [, setSeen] = useState<unknown>(null);
    return (
      <SheetBody
        content={content}
        signedIn
        onSeen={seen => {
          told(seen);
          // A loop would never end the test.
          if (told.mock.calls.length < 50) setSeen(seen);
        }}
      />
    );
  };
  const first = { columns: ['a'], rows: [[1]] };
  const second = { columns: ['a', 'b'], rows: [[1, 2]] };
  const { rerender } = render(<Screen content={first} />);
  rerender(<Screen content={second} />);
  await act(async () => void (await new Promise(resolve => setTimeout(resolve, 50))));
  expect(screen.getAllByRole('columnheader')).toHaveLength(2);
  expect(told.mock.calls.length).toBeLessThan(10);
});

it.each([
  ['9007199254740993', 'tooLong {"label":"번호","value":"9007199254740993"}'],
  ['NaN', 'notNumberIn {"label":"번호"}'],
])('puts no number in the place of a value that a cell cannot hold, and says why (%s)', async (value, note) => {
  post.mockResolvedValue({
    data: { data: { label: '번호', unit: null, decimalPlaces: 0, rows: [{ value }], complete: true } },
  });
  const content = { columns: ['a'], rows: [['=METRIC(7)'], ['=A2+1']] };
  const { result } = renderHook(() => useCalculatedSheet(content, true));
  await waitFor(() => expect(result.current.values).not.toBeNull());
  expect(JSON.stringify(result.current.values)).not.toMatch(/\d{5}/);
  expect(result.current.values?.[0][0]).toHaveProperty('error');
  expect(result.current.notes).toContain(`aiArtifact.metrics.${note}`);
});

it('shows the running week of the company, says whose today it is and names a week without a value', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-03T16:00:00Z') });
  const data = {
    label: '문의',
    unit: null,
    decimalPlaces: 0,
    rows: [{ name: '2027-01-04', value: 11 }],
    complete: true,
    byDate: true,
    companyTimeZone: 'Asia/Seoul',
  };
  post.mockResolvedValue({ data: { data } });
  const monday = 'TODAY()-WEEKDAY(TODAY(),3)';
  const content = {
    columns: ['주', '문의'],
    rows: [
      [`=TEXT(${monday},"yyyy-mm-dd")`, '=METRIC(7,"접수일",A2,"week")'],
      ['지난주', `=METRIC(7,"접수일",${monday}-7,"week")`],
    ],
  };
  const { result } = renderHook(() => useCalculatedSheet(content, true));
  await waitFor(() => expect(result.current.values).not.toBeNull());
  vi.useRealTimers();
  expect(result.current.values).toEqual([
    ['2027-01-04', 11],
    ['지난주', { error: '#N/A' }],
  ]);
  expect(result.current.notes).toEqual(
    expect.arrayContaining([
      'aiArtifact.metrics.today {"zone":"Asia/Seoul"}',
      'aiArtifact.metrics.noValue {"label":"문의","name":"2026-12-28"}',
    ]),
  );
});

it('tells which names of columns work when the one in the formula does not', async () => {
  const columns = ['접수일', '지점'];
  post.mockRejectedValue({ response: { status: 400, data: { success: false, data: { columns } } } });
  const content = { columns: ['a'], rows: [['=METRIC(7,"날짜","서울")']] };
  const { result } = renderHook(() => useCalculatedSheet(content, true));
  await waitFor(() => expect(result.current.notes).toHaveLength(1));
  expect(result.current.notes[0]).toContain('"columns":"접수일, 지점"');
});
