"""checksum.py <db> <columns.json>: 테이블마다 행 수와 md5 를 JSON 으로 stdout 에 낸다.
columns.json 이 없으면 이 DB 의 열 목록으로 만든다(이전 상태 DB 에서 한 번). 있으면 그 열만 해시한다.
업그레이드 뒤 DB 에 새 열이 생겨도 "원래 열 기준으로" 행·값이 같은지 비교할 수 있게 하려는 것이다."""
import json
import os
import sys

import pg

db, colfile = sys.argv[1], sys.argv[2]
if not os.path.exists(colfile):
    cols = {}
    sql = "select table_name, column_name from information_schema.columns where table_schema='public' order by table_name, ordinal_position"
    for line in pg.out(db, sql).split('\n'):
        table, col = line.split('\t')
        cols.setdefault(table, []).append(col)
    with open(colfile, 'w') as handle:
        json.dump(cols, handle)
with open(colfile) as handle:
    cols = json.load(handle)

result = {}
for table, names in sorted(cols.items()):
    if table == 'migrations':
        continue
    # row(...)::text 는 NULL 과 빈 문자열, 열 순서를 구분한다(concat_ws 는 NULL 을 건너뛰어 (NULL,'a') 와 ('a',NULL) 이 같아진다).
    row = 'row(' + ','.join('"%s"::text' % c for c in names) + ')::text'
    sql = (
        f'select count(*), coalesce(md5(string_agg(md5({row}), chr(30) '
        f"order by md5({row}))),'-') from \"{table}\""
    )
    result[table] = pg.out(db, sql).replace('\t', ' ')
json.dump(result, sys.stdout, ensure_ascii=False)
