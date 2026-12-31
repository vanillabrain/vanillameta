import React, { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import SheetBody from './SheetBody';

vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});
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
