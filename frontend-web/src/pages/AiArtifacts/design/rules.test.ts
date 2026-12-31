import { expect, it } from 'vitest';
import serverText from '../../../../../backend-api/src/ai-artifacts/design/design-rules.ts?raw';
import * as server from '../../../../../backend-api/src/ai-artifacts/design/design-rules';
import { HTML_TAGS, SVG_TAGS } from '../slides/deck';
import * as web from './rules';
import webText from './rules.ts?raw';

it('has the same limits, tags and fonts as the server', () => {
  const { DESIGN_LIMITS, DESIGN_TAGS, DESIGN_FONTS } = server;
  expect(web).toMatchObject({ DESIGN_LIMITS, DESIGN_TAGS, DESIGN_FONTS });
});

it('checks as the server does, to the letter', () => {
  // The first comment names the other file, and the two packages break their lines at other places.
  const plain = (text: string) => text.slice(text.indexOf('*/')).replace(/[\s,]/g, '');
  expect(plain(webText)).toBe(plain(serverText));
});

it('allows every tag that a slide may have', () => {
  const tags = web.DESIGN_TAGS.split(' ');
  expect(`${HTML_TAGS} ${SVG_TAGS}`.split(' ').filter(tag => !tags.includes(tag))).toEqual([]);
});
