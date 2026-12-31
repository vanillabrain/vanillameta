import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { textAnchorAt } from '../Reports/reportAnchor';
import type { ArtifactCommentList } from './artifactCommentApi';
import { useCommentPlaces } from './useCommentPlaces';

afterEach(cleanup);

const rows = '- 서울: 지연\n- 부산: 지연\n';
const listed = (revision: number, text: string, row: string, status = 'exact') => {
  const at = text.indexOf('지연', text.indexOf(row));
  const anchor = textAnchorAt(text, at, at + 2);
  return { revision, threads: [{ id: 'one', anchor, location: { status } }] } as unknown as ArtifactCommentList;
};
type Props = { list: ArtifactCommentList | undefined; revision: number; saved: string; page: string };
const show = (initialProps: Props) =>
  renderHook(
    ({ list, revision, saved, page }: Props) => useCommentPlaces(list, { revision, markdown: saved }, page)?.get('one'),
    { initialProps },
  );

it('follows a comment through what is written and saved after the server answered', () => {
  const list = listed(1, rows, '서울');
  const { result, rerender } = show({ list, revision: 1, saved: rows, page: rows });
  expect(result.current).toMatchObject({ start: 6 });

  const longer = `- 대구: 지연\n${rows}`;
  rerender({ list, revision: 1, saved: rows, page: longer });
  expect(result.current).toMatchObject({ start: longer.indexOf('지연', 9) });
  rerender({ list, revision: 2, saved: longer, page: longer });
  expect(result.current).toMatchObject({ start: longer.indexOf('지연', 9) });

  rerender({ list, revision: 2, saved: longer, page: '- 대구: 지연\n- 부산: 지연\n' });
  expect(result.current).toBeNull();
  rerender({ list: listed(2, longer, '서울'), revision: 2, saved: longer, page: longer });
  expect(result.current).toMatchObject({ start: longer.indexOf('지연', 9) });
});

it('goes through each save, as the server does', () => {
  const list = listed(1, rows, '서울');
  const { result, rerender } = show({ list, revision: 1, saved: rows, page: rows });
  const changed = rows.replace('서울: 지연', '서울: 완료');
  rerender({ list, revision: 2, saved: changed, page: changed });
  expect(result.current).toBeNull();
  rerender({ list, revision: 3, saved: rows, page: rows });
  expect(result.current).toBeNull();
  rerender({ list: listed(3, rows, '서울'), revision: 3, saved: rows, page: rows });
  expect(result.current).toMatchObject({ start: 6 });
});

it('keeps the first text until the server has answered about the comments', () => {
  const longer = `- 대구: 지연\n${rows}`;
  const { result, rerender } = show({ list: undefined, revision: 1, saved: rows, page: rows });
  rerender({ list: undefined, revision: 2, saved: longer, page: longer });
  rerender({ list: listed(1, rows, '서울'), revision: 2, saved: longer, page: longer });
  expect(result.current).toMatchObject({ start: longer.indexOf('지연', 9) });
});

it('takes along an answer about an older revision that arrives after a save', () => {
  const longer = rows.replace('서울: 지연', '서울 본부: 지연');
  const first = listed(1, rows, '서울');
  const { result, rerender } = show({ list: first, revision: 1, saved: rows, page: rows });
  rerender({ list: first, revision: 2, saved: longer, page: longer });
  const place = result.current;
  expect(place).toMatchObject({ start: longer.indexOf('지연') });
  rerender({ list: listed(1, rows, '서울'), revision: 2, saved: longer, page: longer });
  expect(result.current).toEqual(place);
});

it('does not guess in a text that the server knows and this screen does not', () => {
  const list = listed(5, '- 서울: 지연\n- 대구: 완료\n', '서울');
  expect(show({ list, revision: 1, saved: rows, page: rows }).result.current).toBeNull();
});

it('has no place for words that are gone', () => {
  const list = listed(1, rows, '서울', 'detached');
  expect(show({ list, revision: 1, saved: rows, page: rows }).result.current).toBeNull();
});

it('keeps the place through many saves that the server has not answered for', () => {
  const list = listed(1, rows, '서울');
  const { result, rerender } = show({ list, revision: 1, saved: rows, page: rows });
  let saved = rows;
  for (let revision = 2; revision <= 200; revision += 1) {
    saved = `- 대구: 지연 ${revision}\n${saved}`;
    rerender({ list, revision, saved, page: saved });
  }
  expect(result.current).toMatchObject({ start: saved.indexOf('지연', saved.indexOf('서울')) });
});
