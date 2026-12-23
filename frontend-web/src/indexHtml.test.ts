import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

// The artifact frame policy is only one layer: this meta stops a frame from being pointed at an outside address.
// If it is lost, nothing fails in the app, so the test pins it.
it('restricts the app to same-origin and blob: frames from the shipped page', () => {
  const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
  const metas = Array.from(html.matchAll(/<meta\s[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi), match => match[0]);
  expect(metas).toHaveLength(1);
  expect(metas[0]).toContain(`content="frame-src 'self' blob:"`);
  expect(html.indexOf('<meta charset')).toBeLessThan(html.indexOf('Content-Security-Policy'));
});
