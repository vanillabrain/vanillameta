import { readFileSync } from 'node:fs';
import path from 'node:path';
import { addressOf, sheetValues } from './sheet-values';

const sheet = (rows: unknown[][], columns = ['a', 'b']) => ({
  kind: 'sheet',
  content: { columns, rows },
});

describe('the formulas of a sheet on the server', () => {
  it('gives what each formula comes to, by address', async () => {
    const found = await sheetValues(
      sheet([
        [2, '1,200'],
        ['007', '=A2*B2'],
        ['=1/0', '=SUM(B2:B3)'],
        ['=DATE(2026,12,31)', null],
      ]),
    );
    expect(found).toEqual({
      values: { B3: 2400, A4: '#DIV/0!', B4: 3600, A5: '2026-12-31' },
    });
  });

  it('starts nothing for a sheet without formulas and for other kinds', async () => {
    expect(await sheetValues(sheet([[1, '=']]))).toBeNull();
    expect(await sheetValues({ kind: 'document', content: { markdown: '=1' } })).toBeNull();
  });

  it('stops a formula that does not end or eats the memory, and then works on', async () => {
    const [endless, next] = await Promise.all([
      sheetValues(sheet([['=SUM(SEQUENCE(1048576,16384))', null]])),
      sheetValues(sheet([['=1+1', null]])),
    ]);
    expect(endless).toHaveProperty('valuesError');
    expect(next).toEqual({ values: { A2: 2 } });
  }, 20_000);

  it('gives no value of a sheet that reads company metrics', async () => {
    const found = await sheetValues(sheet([['=metric(7)', '=1+1']]));
    expect(found).toEqual({ valuesError: expect.stringContaining('company metrics') });
  });

  it('names the columns past Z', () => {
    expect([addressOf(0, 0), addressOf(3, 25), addressOf(9, 39)]).toEqual(['A2', 'Z5', 'AN11']);
  });

  // The screen and the server must never come to different numbers.
  it.each([
    ['sheet-cells.ts', 'sheetCells.ts'],
    ['sheet-calculate.ts', 'calculate.ts'],
    ['sheet-ranges.ts', 'ranges.ts'],
  ])('calculates as the screen does: %s', (here, there) => {
    const screen = path.join(__dirname, '../../../frontend-web/src/pages/AiArtifacts/sheet', there);
    const plain = (file: string) =>
      readFileSync(file, 'utf8')
        .replace(/^(import|export type (Cell|\{ Cell \}))[^;]*;$/gm, '')
        .replace(/\s+/g, '')
        .replace(/[,;](?=[)\]}])/g, '')
        // The two packages are formatted differently, and only in their parentheses.
        .replace(/[()]/g, '');
    expect(plain(path.join(__dirname, here))).toBe(plain(screen));
  });
});
