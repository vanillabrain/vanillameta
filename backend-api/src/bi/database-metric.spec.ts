import { databaseFailure } from '../connection/database-read';
import { exactValue, hasDatabaseMetrics } from './database-metric';

describe('exactValue', () => {
  it.each([
    ['0.30', 2, 0.3],
    ['3.4666666666666667', 2, 3.466666666666667],
    ['-1234567.891', 0, -1234567.891],
    ['-0.001', 2, -0.001],
    ['123456789012.123457', 2, 123456789012.12346],
    ['9007199254740992', 0, 9007199254740992],
    // JavaScript would show ...992, and the last two would lose their cents.
    ['9007199254740993', 0, '9007199254740993'],
    ['-9007199254740993.00', 2, '-9007199254740993'],
    ['1234567890123456.7890', 2, '1234567890123456.789'],
    ['100000000000000000000000', 0, '100000000000000000000000'],
    ['1.5e+300', 0, 1.5e300],
  ])('%s at %i places', (text, places, expected) => {
    expect(exactValue(text, places)).toBe(expected);
  });

  it('keeps no value apart from zero, and refuses what is not a number', () => {
    expect(exactValue(null, 2)).toBeNull();
    expect(() => exactValue('NaN', 2)).toThrow('숫자가 아닙니다');
    expect(() => exactValue('Infinity', 2)).toThrow('숫자가 아닙니다');
  });
});

it('says what went wrong without the words of the driver', () => {
  const secret = 'connect ECONNREFUSED 10.1.2.3:5432 - select "salary" from "hr"';
  const { message } = databaseFailure(Object.assign(new Error(secret), { code: 'ECONNREFUSED' }));
  expect(message).toBe('회사 DB에서 값을 읽지 못했습니다. 연결 상태를 확인해 주세요.');
  // PostgreSQL, MySQL and MariaDB each stop a slow query in their own words.
  for (const stopped of [{ code: '57014' }, { errno: 3024 }, { errno: 1969 }])
    expect(databaseFailure({ ...stopped, message: secret }).message).toContain('10초');
});

it('does not take Redshift or a file for a database whose tables it can read', () => {
  expect(hasDatabaseMetrics({ engine: 'pg', type: 'postgres' })).toBe(true);
  expect(hasDatabaseMetrics({ engine: 'mysql2', type: 'maria' })).toBe(true);
  expect(hasDatabaseMetrics({ engine: 'pg', type: 'redshift' })).toBe(false);
  expect(hasDatabaseMetrics({ engine: 'duckdb', type: 'duckdb' })).toBe(false);
});
