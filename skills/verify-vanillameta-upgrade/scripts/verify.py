"""verify.py <work> <upgraded-db>

<work> 에 dev-kept-sums.json(이전 상태, 허용된 drop 을 뺀 열 기준), upgraded-sums.json(업그레이드 뒤),
kept-columns.json(같은 열 기준) 이 있어야 한다. drops.py 가 허용된 drop 을 뺀 목록을 kept-columns.json 으로 쓴다.
확인: ① 원래 열 기준으로 행·값이 달라진 테이블이 없는가 ② 사라진 테이블이 없는가 ③ 새 테이블 목록
④ 기록된 마이그레이션 수 ⑤ 기존 테이블에 생긴 새 열과 그 열이 기존 행에서 갖는 값.
②는 drops.py 가 먼저 잡는 것의 안전망이다(선언된 테이블은 kept-columns.json 에 없다).
①이나 ②가 어긋나면 종료 코드 1."""
import json
import sys

import pg

work, db = sys.argv[1], sys.argv[2]

before = json.load(open(f'{work}/dev-kept-sums.json'))
after = json.load(open(f'{work}/upgraded-sums.json'))
dev_columns = json.load(open(f'{work}/kept-columns.json'))
known = set(dev_columns)

changed = {t: (before[t], after[t]) for t in before if before[t] != after[t]}
tables = set(pg.out(db, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'").split('\n'))
lost = sorted(known - tables)
added = sorted(tables - known)

print(f'기존 테이블 {len(before)}개 중 원래 열 기준으로 행·값이 달라진 테이블: {changed or "없음"}')
print(f'사라진 테이블: {lost or "없음"}')
print(f'새 테이블 {len(added)}개: {added}')
print('기록된 마이그레이션 수:', pg.out(db, 'select count(*) from migrations'))
now = {}
for line in pg.out(db, "select table_name, column_name from information_schema.columns where table_schema='public'").split('\n'):
    table, column = line.split('\t')
    now.setdefault(table, set()).add(column)
new_columns = [(t, c) for t in sorted(known & tables) for c in sorted(now[t] - set(dev_columns[t]))]
print(f'기존 테이블의 새 열 {len(new_columns)}개')
for table, column in new_columns:
    count = pg.out(db, f'select count(*) from "{table}"')
    # json_agg 는 NULL 과 빈 문자열을 구분해 남긴다(null 과 "").
    values = json.loads(pg.out(db, f'select coalesce(json_agg(distinct "{column}"::text), \'[]\') from "{table}"'))
    shown = '(행 없음)' if count == '0' else ('(전부 NULL)' if values == [None] else json.dumps(values, ensure_ascii=False))
    print(f'새 열 {table}.{column}: 행 {count}개, 값 {shown}')
sys.exit(1 if changed or lost else 0)
