import { expect, it } from 'vitest';
import { drawable, finishedJson } from './answerDraft';

const SHEET = JSON.stringify({
  columns: ['항목 [a]', '값 "b" }'],
  rows: [
    ['첫 \\ 줄', 1],
    ['둘]', 2],
    ['셋', null],
  ],
});
const CHART = JSON.stringify({ chartType: 'pie', labels: ['가', '나'], series: [{ name: '값', data: [3, 4] }] }, null, 2);

/** What is drawn after each character of an answer that comes in one by one. */
const steps = (kind: 'sheet' | 'chart', text: string) =>
  text.split('').map((_, at) => drawable(kind, finishedJson(text.slice(0, at + 1)))) as (Record<string, any> | null)[];

it('draws a sheet row by row, only whole rows, and ends with the whole sheet', () => {
  const seen = steps('sheet', SHEET);
  expect(seen[5]).toBeNull();
  const counts = seen.filter(Boolean).map(sheet => sheet.rows.length);
  expect(counts.filter((count, at) => count !== counts[at - 1])).toEqual([0, 1, 2, 3]);
  expect(seen.filter(Boolean).every(sheet => sheet.rows.every((row: unknown[]) => row.length === 2))).toBe(true);
  expect(seen[seen.length - 1]).toEqual(JSON.parse(SHEET));
});

it('draws a chart only once a series has a number for every label', () => {
  const seen = steps('chart', CHART);
  const first = seen.findIndex(Boolean);
  expect(CHART.slice(0, first + 1)).toMatch(/4\s*\]$/);
  expect(seen[seen.length - 1]).toEqual(JSON.parse(CHART));
});

it('draws nothing from text that is not the JSON it should be', () => {
  expect(drawable('sheet', finishedJson('표입니다 {]} x'))).toBeNull();
  expect(drawable('chart', finishedJson('{"chartType":"radar","labels":[]}'))).toBeNull();
});
