"""drops.py <work> <dev_db> <upgraded_db> <expected-drops.txt>

이 PR 의 migration 이 의도적으로 지우는 테이블·열을 expected-drops.txt 에서 읽고, 그 선언이 실제 업그레이드 결과와 맞는지 본다.
upgrade-check.sh 가 새 코드의 migrate-prod 를 마친 직후, 체크섬 전에 실행한다.

단계:
  a. 파일을 읽는다(형식이 틀리면 FAIL).
  b. 오타 가드: 모든 선언의 migration 이 업그레이드 DB 의 migration 목록에 있어야 한다.
  c. 활성 선언 = migration 이 이번 업그레이드에서 새로 실행된 것(업그레이드 목록 − 이전 상태 목록).
     비활성 선언은 INFO 로 센 뒤 무시한다. 비활성 선언으로는 아무것도 면제되지 않는다.
  d. 활성 선언의 테이블·열이 이전 상태(dev-columns.json)에 있어야 한다.
  e. 활성 선언은 실제로 사라져야 한다(거짓 선언 금지). 열만 선언했는데 테이블이 통째로 사라졌으면 테이블 선언을 요구한다.
  f. 이전 상태의 열·테이블에서 활성 선언을 뺀 것이 업그레이드 DB 에 모두 있어야 한다. 없는 것은 선언되지 않은 drop 이다.
  g. kept-columns.json(이전 상태에서 허용된 drop 을 뺀 열 목록)과 allowed-drops.json 을 쓰고, 허용된 drop 마다 이전 상태의 행 수를 적는다.

종료 코드: 0 통과, 1 실패(모든 실패 메시지는 "FAIL:" 로 시작한다).
"""
import json
import os
import re
import sys

import pg

IDENT = re.compile(r'^[A-Za-z0-9_]+$')
work, dev_db, upgraded_db, path = sys.argv[1:5]


def fail(message):
    print('FAIL: ' + message)
    sys.exit(1)


def parse(file_path):
    if not os.path.exists(file_path):
        fail(f'expected-drops 파일이 없음: {file_path}')
    entries, seen = [], set()
    with open(file_path, encoding='utf-8') as handle:
        for number, raw in enumerate(handle, 1):
            line = raw.strip()
            if not line or line.startswith('#'):
                continue
            where = f'{file_path}:{number}'
            body = line.split('#', 1)[0].split()
            if len(body) != 2:
                fail(f'{where}: 형식 오류. `<Migration> <table>` 또는 `<Migration> <table>.<column>` 이어야 한다(뒤에는 `# 이유` 만 붙는다): {line}')
            migration, target = body
            parts = target.split('.')
            if len(parts) > 2 or not all(IDENT.match(p) for p in [migration] + parts):
                fail(f'{where}: 식별자는 [A-Za-z0-9_] 만 쓸 수 있고 열은 한 단계만 가능하다: {line}')
            table, column = (parts[0], None) if len(parts) == 1 else (parts[0], parts[1])
            key = (migration, table, column)
            if key in seen:
                fail(f'{where}: 같은 선언이 두 번 있다: {line}')
            seen.add(key)
            entries.append({'migration': migration, 'table': table, 'column': column, 'where': where, 'line': line})
    return entries


def target_name(entry):
    return entry['table'] if entry['column'] is None else f"{entry['table']}.{entry['column']}"


def names(db):
    return {line for line in pg.out(db, 'select name from migrations').split('\n') if line}


def tables(db):
    return {line for line in pg.out(db, "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'").split('\n') if line}


def columns(db):
    result = {}
    for line in pg.out(db, "select table_name, column_name from information_schema.columns where table_schema='public'").split('\n'):
        if line:
            table, column = line.split('\t')
            result.setdefault(table, set()).add(column)
    return result


entries = parse(path)
upgraded_names = names(upgraded_db)
dev_names = names(dev_db)
ran = sorted(upgraded_names - dev_names)
print(f'이번 업그레이드에서 실행된 migration {len(ran)}개: {ran or "없음"}')

# b. 오타 가드
for entry in entries:
    if entry['migration'] not in upgraded_names:
        fail(f"{entry['where']}: migration `{entry['migration']}` 이 새 코드의 migration 목록에 없다(오타이거나 migration 을 지웠다). 선언을 고치거나 지운다")

# c. 활성 선언
active = [e for e in entries if e['migration'] in set(ran)]
inactive = len(entries) - len(active)
if inactive:
    print(f'INFO 비활성 선언 {inactive}개(이번 업그레이드에서 실행되지 않은 migration): 면제로 쓰지 않는다')

# dev-columns.json 은 information_schema.columns 로 만들어 뷰도 들어 있다. 지울 수 있는 것은 테이블과 그 열뿐이니 BASE TABLE 만 본다.
dev_base = tables(dev_db)
dev_columns = {t: c for t, c in json.load(open(f'{work}/dev-columns.json')).items() if t in dev_base}
dev_tables = set(dev_columns)
up_tables = tables(upgraded_db)
up_columns = columns(upgraded_db)
dropped_tables = {e['table'] for e in active if e['column'] is None}
dropped_columns = {(e['table'], e['column']) for e in active if e['column'] is not None}

for entry in active:
    table, column = entry['table'], entry['column']
    # d. 이전 상태에 있어야 한다
    if table not in dev_tables:
        fail(f"{entry['where']}: 테이블 {table} 이 이전 상태(vm_dev)에 없다: {entry['line']}")
    if column is not None and column not in dev_columns[table]:
        fail(f"{entry['where']}: 열 {table}.{column} 이 이전 상태(vm_dev)에 없다: {entry['line']}")
    # e. 실제로 사라져야 한다
    if column is None:
        if table in up_tables:
            fail(f"{entry['where']}: 테이블 {table} 을 선언했지만 업그레이드 뒤에도 있다(거짓 선언): {entry['line']}")
    else:
        if table not in up_tables:
            if table not in dropped_tables:
                fail(f"{entry['where']}: 열 {table}.{column} 의 테이블 {table} 이 통째로 사라졌다. 열 선언으로는 부족하니 `<Migration> {table}` 테이블 선언을 쓴다: {entry['line']}")
        elif column in up_columns.get(table, set()):
            fail(f"{entry['where']}: 열 {table}.{column} 을 선언했지만 업그레이드 뒤에도 있다(거짓 선언): {entry['line']}")

# f. 선언되지 않은 drop 찾기
missing_tables = []
missing_columns = []
kept = {}
for table, cols in dev_columns.items():
    if table in dropped_tables:
        continue
    kept[table] = [c for c in cols if (table, c) not in dropped_columns]
    if table not in up_tables:
        missing_tables.append(table)
        continue
    for column in kept[table]:
        if column not in up_columns.get(table, set()):
            missing_columns.append(f'{table}.{column}')
missing_tables.sort()
missing_columns.sort()

if missing_tables or missing_columns:
    targets = missing_tables + missing_columns
    print('FAIL: 선언되지 않은 drop 이 있다. 이 업그레이드에서 테이블이나 열이 사라졌는데 expected-drops.txt 에 선언이 없다.')
    print(f'  사라진 테이블({len(missing_tables)}): {missing_tables or "없음"}')
    print(f'  사라진 열({len(missing_columns)}): {missing_columns or "없음"}')
    print(f'  이번 업그레이드에서 실행된 migration: {ran or "없음"}')
    if not ran:
        print('  이번 업그레이드에서 실행된 migration 이 없는데 사라졌다. 선언으로 면제할 수 없다(migration 밖에서 생긴 손실이다). 엔티티 동기화나 migrate-prod 가 지웠는지 본다')
        print(f'  선언 파일: {path}')
        sys.exit(1)
    print('  의도한 삭제라면 expected-drops.txt 에 아래 줄을 넣는다(삭제한 migration 이름을 쓴다):')
    migrations_for_lines = ran
    for target in targets:
        for migration in migrations_for_lines:
            print(f'    {migration} {target}')
    if len(ran) > 1:
        print('  실행된 migration 이 여럿이라 어느 것이 지웠는지 확인해 한 줄만 고른다.')
    print(f'  선언 파일: {path}')
    sys.exit(1)

# g. 허용된 drop 의 행 수와 kept-columns.json, allowed-drops.json
allowed = []
for entry in active:
    table, column = entry['table'], entry['column']
    rows = int(pg.out(dev_db, f'select count(*) from "{table}"'))
    record = {'migration': entry['migration'], 'table': table, 'column': column, 'rows': rows}
    if column is None:
        print(f"ALLOWED {entry['migration']} 테이블 {table} 삭제: 이전 상태 행 {rows}개")
    else:
        nonnull = int(pg.out(dev_db, f'select count("{column}") from "{table}"'))
        record['nonNull'] = nonnull
        print(f"ALLOWED {entry['migration']} 열 {table}.{column} 삭제: 이전 상태 행 {rows}개 중 값이 있는 행(NULL 아님) {nonnull}개")
    allowed.append(record)

with open(f'{work}/kept-columns.json', 'w', encoding='utf-8') as handle:
    json.dump(kept, handle, ensure_ascii=False)
with open(f'{work}/allowed-drops.json', 'w', encoding='utf-8') as handle:
    json.dump(allowed, handle, ensure_ascii=False, indent=1)
print(f'OK 선언된 drop {len(allowed)}개가 실제로 지워졌고, 나머지 테이블·열은 모두 그대로다')
