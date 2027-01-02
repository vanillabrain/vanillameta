import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { SQL_WORD_PART, columnName, isSqlWord, sqlTokens } from './column-name.util';

describe('columnName', () => {
  it.each([
    ['금액', '금액'],
    [' 총 금액(원) ', '총_금액_원_'],
    ['매출'.normalize('NFD'), '매출'],
    ['売上ー合計々', '売上ー合計々'],
    ['Año', 'Año'],
    ['𠮷野家', '𠮷野家'],
    ['2026년', '_2026년'],
    ['１분기', '_１분기'],
    ['total amount', 'total_amount'],
    ['1st', '_1st'],
    ['금\u200b액', '금_액'],
    ['금\u3000액', '금_액'],
    ['금액\u3164', '금액_'],
    ['고객ʼs “이름”', '고객_s__이름_'],
    ['매출"; DROP', '매출___DROP'],
    ['😀', '_'],
    ['  ', ''],
  ])('%s', (header, name) => {
    expect(columnName(header)).toBe(name);
    if (name) expect(isSqlWord(name)).toBe(true);
  });
});

it('splits SQL where a name ends', () => {
  const tokens = `SELECT sum(금액) AS "총 합",지점 FROM source WHERE 지점='강남 1'`.match(
    sqlTokens(String.raw`[^\s]`),
  );
  expect(tokens).toEqual(
    `SELECT|sum|(|금액|)|AS|"총 합"|,|지점|FROM|source|WHERE|지점|=|'강남 1'`.split('|'),
  );
});

describe('the engine', () => {
  let instance: DuckDBInstance;
  let connection: DuckDBConnection;
  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    connection = await instance.connect();
  });
  afterAll(() => {
    connection.closeSync();
    instance.closeSync();
  });

  it('reads every character that a name can have as a part of the name', async () => {
    const part = new RegExp(`^${SQL_WORD_PART}$`, 'u');
    const all: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      const character = String.fromCodePoint(code);
      if (part.test(character)) all.push(character);
    }
    expect(all.length).toBeGreaterThan(100000);
    for (let at = 0; at < all.length; at += 2000) {
      const name = `a${all.slice(at, at + 2000).join('')}`;
      const reader = await connection.runAndReadAll(`SELECT 1 AS ${name}`);
      expect(reader.columnNames()).toEqual([name]);
    }
  });
});
