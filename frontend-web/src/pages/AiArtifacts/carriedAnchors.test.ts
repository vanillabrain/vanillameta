import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { textAnchorAt } from '../Reports/reportAnchor';
import { carryAnchors, placeAsWritten } from './carriedAnchors';

const vectors: Vector[] = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../shared/carried-anchor-vectors.json'), 'utf8'),
);

type Vector = { name: string; was: string; now: string };
/** The words in «» are the ones a comment is about, and the ones it should be found at. */
const words = (marked: string) => {
  const text = marked.replace(/[«»]/g, '');
  const start = marked.indexOf('«');
  return { text, start, end: marked.indexOf('»') - 1 };
};

describe('carryAnchors', () => {
  it.each(vectors.map(vector => [vector.name, vector] as [string, Vector]))('%s', (_name, vector) => {
    const [was, now] = [words(vector.was), words(vector.now)];
    const [carried] = carryAnchors([textAnchorAt(was.text, was.start, was.end)], was.text, now.text);
    expect(carried).toEqual(now.start < 0 ? null : textAnchorAt(now.text, now.start, now.end));
  });
});

describe('placeAsWritten', () => {
  const text = '- 서울: 지연\n- 부산: 지연\n';
  const anchor = textAnchorAt(text, text.lastIndexOf('지연'), text.lastIndexOf('지연') + 2);
  it('finds the words where they were, and where all around them moved with them', () => {
    expect(placeAsWritten(anchor, text)).toEqual(anchor);
    expect(placeAsWritten(anchor, `머리말\n\n${text}`)).toMatchObject({ start: anchor.start + 5 });
  });
  it('does not choose between places, and does not take the same words of another row', () => {
    expect(placeAsWritten({ ...anchor, start: 0, prefix: '', suffix: '' }, text)).toBeNull();
    expect(placeAsWritten(anchor, '- 서울: 지연\n- 대구: 지연\n')).toBeNull();
  });
});
