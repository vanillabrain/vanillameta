"""seed.py <db>: 이전 상태 DB 의 모든 테이블에 열 메타데이터로 만든 2행을 넣는다.
FK 트리거를 끈 채(session_replication_role=replica) 넣는다. 목적은 업그레이드 뒤에도 기존 행이 그대로인지 보는 것이지
유효한 업무 그래프를 만드는 것이 아니다. FK 를 실제 부모 행으로 맞추는 것은 seed_fk.py 가 한다."""
import os
import sys

if os.environ.get('VM_UPGRADE_SCRATCH') != '1':
    # 이 도구는 FK 트리거를 끄고(session_replication_role=replica) 행을 넣거나 외래 키 열을 UPDATE 한다.
    # pg.py 는 VM_PG_PORT 만 바꾸면 어느 서버에든 붙으므로, upgrade-check.sh 가 만든 임시 클러스터가 아니면 실행하지 않는다.
    sys.exit('upgrade-check.sh 가 띄운 임시 클러스터에서만 실행합니다(VM_UPGRADE_SCRATCH=1 이 설정되지 않음).')

import json

import pg

db = sys.argv[1]
rows = pg.out(
    db,
    """select c.table_name, c.column_name, c.data_type, coalesce(c.character_maximum_length,0), c.is_nullable,
              c.column_default is not null, c.is_generated, c.is_identity
       from information_schema.columns c
       join information_schema.tables t on t.table_name = c.table_name and t.table_schema = c.table_schema
       where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.table_name <> 'migrations'
       order by c.table_name, c.ordinal_position""",
).split('\n')

tables = {}
for line in rows:
    table, col, typ, length, nullable, has_default, generated, identity = line.split('\t')
    tables.setdefault(table, []).append(
        (col, typ, int(length), nullable == 'YES', has_default == 't', generated == 'ALWAYS', identity == 'YES')
    )


def value(col, typ, length, i):
    if typ in ('integer', 'bigint', 'smallint'):
        return str(i + 1)
    if typ in ('numeric', 'double precision', 'real'):
        return '1'
    if typ == 'boolean':
        return 'true'
    if typ.startswith('timestamp'):
        return 'now()'
    if typ == 'date':
        return 'current_date'
    if typ in ('json', 'jsonb'):
        return "'{}'"
    if typ == 'uuid':
        return 'gen_random_uuid()'
    text = f'{col[:6]}{i}'
    if length:
        text = text[:length]
    return "'" + text.replace("'", "''") + "'"


ok, failed = [], {}
for table, cols in tables.items():
    use = [c for c in cols if not c[3] and not c[4] and not c[5] and not c[6]]  # NOT NULL 이고 기본값 없는 열
    if not use:
        use = [c for c in cols if not c[5] and not c[6]][:1]
    names = ','.join('"%s"' % c[0] for c in use)
    for i in range(2):
        vals = ','.join(value(c[0], c[1], c[2], i) for c in use)
        result = pg.run(db, f'set session_replication_role=replica; insert into "{table}" ({names}) values ({vals});', check=False)
        if result.returncode:
            failed[table] = result.stderr.strip().split('\n')[0][:110]
            break
    else:
        ok.append(table)

print(json.dumps({'tables': len(tables), 'seeded': len(ok), 'failed': failed}, ensure_ascii=False, indent=1))
sys.exit(1 if failed else 0)
