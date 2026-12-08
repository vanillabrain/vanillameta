"""drift.py <dbA> <dbB>: 두 DB 의 스키마 차이(열, 인덱스, 제약)를 센다. 마지막 줄 `TOTAL_DIFF <n>`, n>0 이면 종료 코드 1.
업그레이드된 DB 와 빈 DB 를 부트스트랩한 DB 를 비교해 0 이어야 하고, 이전 상태 DB 와 부트스트랩 DB 를 비교한 음성 대조는 0 보다 커야
(그렇지 않으면 이 비교가 차이를 못 보는 것이다)."""
import sys

import pg

QUERIES = {
    'column': "select table_name, column_name, data_type, coalesce(character_maximum_length::text,''), "
    "coalesce(numeric_precision::text,''), coalesce(numeric_scale::text,''), is_nullable, "
    "coalesce(column_default,'') from information_schema.columns where table_schema='public'",
    'index': "select tablename, indexname, indexdef from pg_indexes where schemaname='public'",
    'constraint': "select conrelid::regclass::text, conname, contype, pg_get_constraintdef(oid) from pg_constraint "
    "where connamespace='public'::regnamespace",
}


def rows(db, sql):
    return {line for line in pg.out(db, sql, sep='|').split('\n') if line}


a, b = sys.argv[1], sys.argv[2]
total = 0
for kind, sql in QUERIES.items():
    left, right = rows(a, sql), rows(b, sql)
    only_a, only_b = sorted(left - right), sorted(right - left)
    total += len(only_a) + len(only_b)
    print(f'## {kind}: {a} {len(left)}개, {b} {len(right)}개, 차이 {len(only_a) + len(only_b)}개')
    for row in only_a[:40]:
        print(f'  - {a} 에만: {row[:230]}')
    for row in only_b[:40]:
        print(f'  + {b} 에만: {row[:230]}')
print('TOTAL_DIFF', total)
sys.exit(1 if total else 0)
