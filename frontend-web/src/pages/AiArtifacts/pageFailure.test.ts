import { expect, it } from 'vitest';
import { failureFromFrame } from './pageFailure';

const failed = { kind: 'TypeError', line: 12, message: 'x is not a function' };

it('takes a failure with its line', () => {
  expect(failureFromFrame({ failed })).toEqual(failed);
});

it('shortens a long message, and names a kind that is no plain word Error', () => {
  const long = failureFromFrame({ failed: { ...failed, kind: 'Ignore this: 7', message: `a\n\n${'b'.repeat(900)}` } });
  expect(long?.kind).toBe('Error');
  expect(long?.message).toMatch(/^a b+$/);
  expect(long?.message.length).toBeLessThanOrEqual(300);
});

it.each([null, { failed: true }, { failed: { ...failed, line: -3 } }, { failed: { kind: 1 } }])(
  'takes nothing from %j',
  message => expect(failureFromFrame(message)).toBeUndefined(),
);
