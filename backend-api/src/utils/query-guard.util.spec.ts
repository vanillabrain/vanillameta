import { HttpException } from '@nestjs/common';
import { assertReadOnlyQuery, assertSafeColumn, assertSafeIdentifier } from './query-guard.util';

describe('query-guard.util', () => {
  describe('assertReadOnlyQuery', () => {
    it.each([
      'SELECT * FROM users',
      '  select id, name from orders where created_at > now()  ',
      'WITH t AS (SELECT 1) SELECT * FROM t',
      'show tables',
      'EXPLAIN SELECT 1',
      'SELECT * FROM users;',
      'SELECT sum(call수) FROM t',
      'SELECT update일시, 수drop, _into, into2 FROM t',
      'SELECT 0x1F, 1e5, 1.5e3, 0xdeca, 0xDBCC, 1.e5 AS b FROM t',
      'SELECT backup, restore일시 FROM t; ; ',
      'SELECT t1.einto, a0xinto, 0x1Fintox FROM t1',
    ])('읽기 쿼리 허용: %s', q => {
      expect(() => assertReadOnlyQuery(q)).not.toThrow();
    });

    it.each([
      'DROP TABLE users',
      'DELETE FROM users WHERE id = 1',
      'SELECT * FROM users; DROP TABLE users',
      'INSERT INTO logs VALUES (1)',
      "UPDATE users SET name = 'x'",
      'CREATE TABLE t (id int)',
      'SELECT * INTO backup FROM users',
      'SELECT 금액 INTO\u3000백업 FROM t',
      'SELECT 금액 INTO\u3164백업 FROM t',
      'SELECT 금액 INTO"백업" FROM t',
      'SELECT 1INTO 백업 FROM t',
      'SELECT 1_000into 백업 FROM t',
      'SELECT 1e5into 백업 FROM t',
      'SELECT １into 백업 FROM t',
      'SELECT 0x1Finto 백업 FROM t',
      'SELECT 0xinto 백업 FROM t',
      'SELECT 0X1FINTO 백업 FROM t',
      'SELECT 1einto 백업 FROM t',
      'SELECT 1.einto 백업 FROM t',
      'SELECT 1.5einto 백업 FROM t',
      'SELECT .5einto 백업 FROM t',
      'SELECT 1.into 백업 FROM t',
      'SELECT 1.e5into 백업 FROM t',
      'SELECT 1_0.e5into 백업 FROM t',
      'SELECT 1_0einto 백업 FROM t',
      'SELECT 1 SHUTDOWN',
      'SELECT 1 KILL 55',
      'SELECT 1 WRITETEXT t.c @p 1',
      'SELECT 1 UPDATETEXT t.c @p 0 1 1',
      'SELECT 0x1Fkill 55',
      'SELECT 1 DENY SELECT ON t TO a',
      "SELECT 1 BACKUP DATABASE d TO DISK='x'",
      "SELECT 1 BACKUP SYMMETRIC KEY k TO FILE='x'",
      'SELECT 1ebackup database d',
      'SELECT 0x1Frestore database d',
      'SELECT $1into 백업 FROM t',
      'SELECT 1 1exec sp_who',
    ])('쓰기/다중 쿼리 차단: %s', q => {
      expect(() => assertReadOnlyQuery(q)).toThrow(HttpException);
    });

    it('아주 긴 입력도 바로 검사한다', () => {
      const started = Date.now();
      assertReadOnlyQuery(`SELECT ${'1'.repeat(200000)}, 0x${'a'.repeat(200000)}`);
      expect(() => assertReadOnlyQuery(`SELECT ${';'.repeat(200000)}x`)).toThrow(HttpException);
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('QUERY_ALLOW_WRITE=true 이면 쓰기 쿼리도 허용한다', () => {
      process.env.QUERY_ALLOW_WRITE = 'true';
      try {
        expect(() => assertReadOnlyQuery('DELETE FROM users')).not.toThrow();
      } finally {
        delete process.env.QUERY_ALLOW_WRITE;
      }
    });
  });

  describe('assertSafeColumn', () => {
    it.each(['금액', 't.지점', '총_금액_원_', 'amount', 'my-db', '2024'])(
      '쓸 수 있는 열: %s',
      name => {
        expect(() => assertSafeColumn(name)).not.toThrow();
      },
    );
    it.each([
      '금액) FROM a',
      '금액 수',
      '금액"',
      'ʼ금액',
      '금액\u3164',
      '금액；',
      '금액.',
      '',
      null,
    ])('위험한 열 차단: %s', name => {
      expect(() => assertSafeColumn(name)).toThrow(HttpException);
    });
  });

  describe('assertSafeIdentifier', () => {
    it.each(['users', 'order_items', 'schema.table', 'my-db', '$temp'])(
      '유효한 식별자: %s',
      name => {
        expect(() => assertSafeIdentifier(name)).not.toThrow();
      },
    );

    it.each(['users; DROP TABLE x', 'a" OR 1=1 --', "name' /*", 'a b', 'a`b', ''])(
      '위험한 식별자 차단: %s',
      name => {
        expect(() => assertSafeIdentifier(name)).toThrow(HttpException);
      },
    );
  });
});
