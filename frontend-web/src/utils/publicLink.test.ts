import { afterEach, describe, expect, it } from 'vitest';
import { addressWithoutKey, onPublicLink, pathWithoutKey } from './publicLink';

afterEach(() => window.history.replaceState({}, '', '/'));

describe('an address that is a key', () => {
  it.each([
    ['/share/ai-artifacts#key', '/share/:reference'],
    ['/share/ai-artifacts/#key', '/share/:reference/'],
    ['/Share/AI-artifacts#key', '/Share/:reference'],
    ['/share/%61i-artifacts#key', '/share/:reference'],
    ['/share/%E0%A4%A#key', '/share/:reference'],
    ['/share/key', '/share/:reference'],
    ['/embed/key?theme=key', '/embed/:reference'],
    ['/published/key', '/published/:reference'],
    ['/published/key/remix', '/published/:reference/remix'],
    ['/artifacts/shared/key', '/artifacts/shared/:reference'],
    ['/artifacts/%73hared/key', '/artifacts/shared/:reference'],
    ['/reuse/share/key', '/reuse/share/:reference'],
    ['/login?returnTo=%2Freuse%2Fshare%2Fkey', '/login'],
  ])('is known and leaves without the key: %s', (address, reported) => {
    window.history.replaceState({}, '', address);
    expect(onPublicLink()).toBe(true);
    expect(addressWithoutKey(window.location.href)).toBe(window.location.origin + reported);
    expect(pathWithoutKey(window.location.pathname)).toBe(reported);
  });
});

it.each(['/ai-artifacts/1', '/artifacts/files/1', '/dashboard/1/reuse', '/share', '/'])(
  'leaves the path of any other address as it is: %s',
  path => {
    window.history.replaceState({}, '', `${path}?returnTo=/dashboard#part`);
    expect(onPublicLink()).toBe(false);
    expect(addressWithoutKey(window.location.href)).toBe(window.location.origin + path);
  },
);

it('reports nothing for an empty referrer', () => {
  expect(addressWithoutKey('')).toBe('');
});
