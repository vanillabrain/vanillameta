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
