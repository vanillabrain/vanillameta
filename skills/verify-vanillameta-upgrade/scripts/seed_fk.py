"""seed_fk.py <db>: 시드된 이전 상태 DB 의 모든 외래 키를 실제 부모 행으로 맞춘다(자식 i 번째 행 → 부모 i 번째 행).
끝에 고아 행을 센다. 고아가 남으면 종료 코드 1: 그 DB 를 pg_dump 하면 복원이 FK 위반으로 실패하기 때문이다."""
import os
import sys

if os.environ.get('VM_UPGRADE_SCRATCH') != '1':
    # 이 도구는 FK 트리거를 끄고(session_replication_role=replica) 행을 넣거나 외래 키 열을 UPDATE 한다.
    # pg.py 는 VM_PG_PORT 만 바꾸면 어느 서버에든 붙으므로, upgrade-check.sh 가 만든 임시 클러스터가 아니면 실행하지 않는다.
    sys.exit('upgrade-check.sh 가 띄운 임시 클러스터에서만 실행합니다(VM_UPGRADE_SCRATCH=1 이 설정되지 않음).')

import json

import pg

db = sys.argv[1]
FK = """
select c.conrelid::regclass::text, c.confrelid::regclass::text,
  (select string_agg(quote_ident(a.attname), ',' order by k.ord)
     from unnest(c.conkey) with ordinality k(attnum, ord)
     join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum),
  (select string_agg(quote_ident(a.attname), ',' order by k.ord)
     from unnest(c.confkey) with ordinality k(attnum, ord)
     join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum)
from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace
"""
fks = [line.split('\t') for line in pg.out(db, FK).split('\n') if line]


def orphans():
    found = {}
    for child, parent, child_cols, parent_cols in fks:
        match = ' and '.join(f'c.{a} = p.{b}' for a, b in zip(child_cols.split(','), parent_cols.split(',')))
        present = ' and '.join(f'c.{a} is not null' for a in child_cols.split(','))
        count = pg.out(
            db, f'select count(*) from {child} c where {present} and not exists (select 1 from {parent} p where {match})'
        )
        if count != '0':
            found[f'{child}->{parent}'] = int(count)
    return found


errors = {}
left = orphans()
for _ in range(4):
    if not left:
        break
    for child, parent, child_cols, parent_cols in fks:
        assign = ','.join('pr.' + x for x in parent_cols.split(','))
        sql = (
            'set session_replication_role = replica; '
            f'with pr as (select {parent_cols}, row_number() over (order by ctid) rn from {parent}), '
            f'cr as (select ctid ct, row_number() over (order by ctid) rn from {child}) '
            f'update {child} set ({child_cols}) = ROW({assign}) from cr join pr on pr.rn = cr.rn '
            f'where {child}.ctid = cr.ct'
        )
        result = pg.run(db, sql, check=False)
        if result.returncode:
            errors[f'{child}->{parent}'] = result.stderr.strip().split('\n')[0][:120]
    left = orphans()
print(json.dumps({'fks': len(fks), 'orphans_left': left, 'update_errors': errors}, ensure_ascii=False, indent=1))
sys.exit(1 if left else 0)
