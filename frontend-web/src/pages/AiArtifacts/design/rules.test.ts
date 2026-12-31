import { readFileSync } from 'fs';
import { expect, it } from 'vitest';
import * as server from '../../../../../backend-api/src/ai-artifacts/design/design-rules';
import { HTML_TAGS, SVG_TAGS } from '../slides/deck';
import * as web from './rules';

it('has the same limits, tags and fonts as the server', () => {
  const { DESIGN_LIMITS, DESIGN_TAGS, DESIGN_FONTS } = server;
  expect(web).toMatchObject({ DESIGN_LIMITS, DESIGN_TAGS, DESIGN_FONTS });
});

it('checks as the server does, to the letter', () => {
  // The first comment names the other file, and the two packages break their lines at other places.
  const plain = (text: string) => text.slice(text.indexOf('*/')).replace(/[\s,]/g, '');
  const server = readFileSync('../backend-api/src/ai-artifacts/design/design-rules.ts', 'utf8');
  const web = readFileSync('src/pages/AiArtifacts/design/rules.ts', 'utf8');
  expect(plain(web)).toBe(plain(server));
});

it('allows every tag that a slide may have', () => {
  const tags = web.DESIGN_TAGS.split(' ');
  expect(`${HTML_TAGS} ${SVG_TAGS}`.split(' ').filter(tag => !tags.includes(tag))).toEqual([]);
});
