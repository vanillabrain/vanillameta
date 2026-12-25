import { afterEach, expect, it } from 'vitest';
import { onPublicLink } from './publicLink';

afterEach(() => window.history.replaceState({}, '', '/'));

it.each([
  ['/share/ai-artifacts#token', true],
  ['/share/ai-artifacts/#token', true],
  ['/Share/AI-artifacts#token', true],
  ['/share/%61i-artifacts#token', true],
  ['/share/%E0%A4%A#token', true],
  ['/share/123', false],
  ['/ai-artifacts/1', false],
  ['/', false],
])('knows whether the address holds the token of a public link: %s', (address, expected) => {
  window.history.replaceState({}, '', address);
  expect(onPublicLink()).toBe(expected);
});
