import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  appliedLength,
  documentText,
  locate,
  locateAnchor,
  locateImage,
  textAnchorAt,
  textAnchorProblem,
  locateInDocument,
} from './report-anchor';
import { reportAnchor, suggestionCreateRequest, textAnchor } from './report-comment-contract';

/** Shared with frontend-web: the same file must drive both implementations. */
const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../../../shared/report-anchor-vectors.json'), 'utf8'),
);

describe('report anchor shared vectors', () => {
  it.each(vectors.documentText.map(v => [v.name, v]))('documentText: %s', (_, v: any) => {
    expect(documentText(v.blocks, v.body)).toBe(v.expected);
  });
  it.each(vectors.validate.map(v => [v.name, v]))('validate: %s', (_, v: any) => {
    expect(textAnchorProblem(v.anchor, v.text)).toBe(v.problem);
  });
  it.each(vectors.anchorAt.map(v => [v.name, v]))('anchorAt: %s', (_, v: any) => {
    const anchor = textAnchorAt(v.text, v.start, v.end);
    expect(anchor).toEqual(v.expected);
    expect(textAnchorProblem(anchor, v.text)).toBeNull();
  });
  it.each(vectors.locate.map(v => [v.name, v]))('locate: %s', (_, v: any) => {
    expect(locate(v.anchor, v.text)).toEqual(v.expected);
    expect(locateAnchor(v.anchor, v.text, null)).toEqual(v.expected);
  });
  it.each(vectors.locateImage.map(v => [v.name, v]))('locateImage: %s', (_, v: any) => {
    expect(locateImage(v.blockId, v.blocks)).toEqual(v.expected);
    expect(locateAnchor({ kind: 'image', blockId: v.blockId }, '', v.blocks)).toEqual(v.expected);
  });
  it('covers every outcome the design names', () => {
    const statuses = new Set(vectors.locate.map(v => v.expected.status));
    expect([...statuses].sort()).toEqual(['ambiguous', 'detached', 'exact', 'moved']);
  });
});

describe('report anchor limits', () => {
  it('rejects quotes over 2000 units and accepts exactly 2000', () => {
    const text = 'b'.repeat(2001);
    expect(
      textAnchorProblem(
        { kind: 'text', start: 0, end: 2001, quote: text, prefix: '', suffix: '' },
        text,
      ),
    ).toBe('quote-length');
    expect(
      textAnchorProblem(
        { kind: 'text', start: 1, end: 2001, quote: text.slice(1), prefix: 'b', suffix: '' },
        text,
      ),
    ).toBeNull();
    expect(
      textAnchor.safeParse({
        kind: 'text',
        start: 0,
        end: 2001,
        quote: text,
        prefix: '',
        suffix: '',
      }).success,
    ).toBe(false);
  });
  it('rejects lone surrogates and unknown anchor shapes at the schema', () => {
    for (const anchor of [
      { kind: 'text', start: 0, end: 1, quote: '\ud83d', prefix: '', suffix: '' },
      { kind: 'text', start: 0, end: 1, quote: 'x', prefix: '\ude00', suffix: '' },
      { kind: 'text', start: 0, end: 1, quote: '\u0000', prefix: '', suffix: '' },
      { kind: 'text', start: -1, end: 1, quote: 'x', prefix: '', suffix: '' },
      { kind: 'image', blockId: 'bad id' },
      { kind: 'whole', extra: true },
      { kind: 'kpi' },
    ])
      expect(reportAnchor.safeParse(anchor).success).toBe(false);
    expect(reportAnchor.safeParse({ kind: 'whole' }).success).toBe(true);
  });
  it('measures the document after a replacement in UTF-16 units', () => {
    const anchor = {
      kind: 'text' as const,
      start: 2,
      end: 4,
      quote: 'cd',
      prefix: 'ab',
      suffix: '',
    };
    expect(appliedLength('abcd', anchor, '😀😀😀')).toBe(8);
    expect(appliedLength('abcd', anchor, '')).toBe(2);
  });
  it('allows deletion but limits replacement and rationale size', () => {
    const base = {
      requestId: 'a2345678-1234-4234-8234-123456789abc',
      version: 1,
      anchor: { kind: 'text', start: 0, end: 1, quote: 'x', prefix: '', suffix: '' },
    };
    expect(suggestionCreateRequest.safeParse({ ...base, replacement: '' }).success).toBe(true);
    expect(
      suggestionCreateRequest.safeParse({ ...base, replacement: 'y'.repeat(20001) }).success,
    ).toBe(false);
    expect(
      suggestionCreateRequest.safeParse({ ...base, replacement: 'y', rationale: 'r'.repeat(2001) })
        .success,
    ).toBe(false);
    expect(
      suggestionCreateRequest.safeParse({ ...base, replacement: 'y', anchor: { kind: 'whole' } })
        .success,
    ).toBe(false);
  });
});

describe('locateInDocument', () => {
  /** The words in «» are the ones a comment is about, and the ones it should be found at. */
  const words = (marked: string) => {
    const text = marked.replace(/[«»]/g, '');
    const start = marked.indexOf('«');
    return { text, start, end: marked.indexOf('»') - 1 };
  };
  it.each([
    ['a list, its row deleted', '- 서울: «검토 필요»\n- 부산: 검토 필요\n', '- 부산: 검토 필요\n'],
    ['a table, its row deleted', '| 서울 | «지연» |\n| 부산 | 지연 |\n', '| 부산 | 지연 |\n'],
    [
      'a list, a row added above',
      '- 서울: «검토 필요»\n- 부산: 검토 필요\n',
      '- 대구: 검토 필요\n- 서울: «검토 필요»\n- 부산: 검토 필요\n',
    ],
    [
      'a table, a row added above',
      '| 서울 | «지연» |\n| 부산 | 지연 |\n',
      '| 대구 | 지연 |\n| 서울 | «지연» |\n| 부산 | 지연 |\n',
    ],
    [
      'a list, its rows swapped',
      '- 서울: «검토 필요»\n- 부산: 검토 필요\n',
      '- 부산: 검토 필요\n- 서울: «검토 필요»\n',
    ],
    [
      'a numbered list, a row added above',
      '1. 서울: «검토 필요»\n2. 부산: 검토 필요\n',
      '1. 대구: 검토 필요\n2. 서울: «검토 필요»\n3. 부산: 검토 필요\n',
    ],
    [
      'a list, a row in the middle deleted',
      '- 서울: 지연\n- 제주: «지연»\n- 광주: 끝난 일입니다\n',
      '- 서울: 지연\n- 광주: 끝난 일입니다\n',
    ],
    [
      'rows that end alike, its row deleted',
      '서울 매출 상태: 검토 필요\n\n대전시 매출 상태: «검토 필요»\n',
      '서울 매출 상태: 검토 필요\n',
    ],
    [
      'a sentence, a word before it changed',
      '이번 주 매출은 «검토 필요» 상태이며 다음 주에 다시 봅니다.\n',
      '지난 주 매출은 «검토 필요» 상태이며 다음 주에 다시 봅니다.\n',
    ],
    [
      'a sentence, what follows changed',
      '이번 주 매출은 «검토 필요» 상태입니다.\n',
      '새 문단\n\n이번 주 매출은 «검토 필요»합니다.\n',
    ],
    ['a document of one line, a line added above', '# «목표»', '머리말\n\n# «목표»'],
    [
      'a long quote, all around it changed',
      '가 «다음 주까지 서울 지점의 매출을 다시 확인합니다» 나',
      '다 «다음 주까지 서울 지점의 매출을 다시 확인합니다» 라',
    ],
  ])('%s', (_name, was, now) => {
    const [before, after] = [words(was), words(now)];
    const location = locateInDocument(
      textAnchorAt(before.text, before.start, before.end),
      after.text,
    );
    if (after.start < 0) expect(location).toEqual({ status: 'detached' });
    else expect(location).toMatchObject({ start: after.start, end: after.end });
  });
  it('does not choose between places that are alike all around', () => {
    const { text, start, end } = words(
      '- 검토\n- «검토»\n- 검토\n- 검토\n- 검토\n- 검토\n- 검토\n- 검토\n- 검토\n',
    );
    expect(locateInDocument(textAnchorAt(text, start, end), `- 새 줄\n${text}`).status).not.toBe(
      'exact',
    );
  });
});
