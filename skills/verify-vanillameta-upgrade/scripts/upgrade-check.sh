#!/usr/bin/env bash
# upgrade-check.sh : 이전 상태의 메타데이터 DB 가 새 코드의 migrate-prod 로 올라갈 때 데이터와 스키마가 안전한지 증명한다.
#
#   1. 임시 PostgreSQL 17 클러스터를 띄운다(도커가 아니라 로컬 brew 바이너리, 이 스크립트가 만든 것만 종료).
#   2. DEV_CHECKOUT 의 migrate-prod 로 vm_dev 를 만들고 모든 테이블에 2행씩 시드한다(FK 를 실제 부모 행으로 맞춘다).
#   3. 원본 체크섬을 남기고 pg_dump → vm_restored 에 복원해 데이터 체크섬이 같은지 확인한다(복원 자체의 건전성).
#      업그레이드 대상 vm_upgrade 는 vm_dev 의 템플릿 복사다(복원본을 쓰면 CHECK 식 표기가 바뀌어 스키마 비교가 거짓 차이를 낸다).
#   4. STACK_CHECKOUT(새 코드)의 migrate-prod 로 vm_upgrade 를 올린다.
#   5. 새 migration 이 실행됐는지(0개도 허용). 그 migration 이 지운 테이블·열은 expected-drops.txt 에 선언돼 있어야 한다(drops.py).
#      선언되지 않은 drop 은 FAIL, 선언이 거짓이면 FAIL. 선언된 drop 을 뺀 열 기준으로 행·값이 하나도 안 변했는지 보고 새 테이블·새 열을 적는다.
#   6. 같은 새 코드로 빈 vm_fresh 를 부트스트랩해 같은 수의 migration 이 기록됐는지, vm_upgrade 와 스키마 차이가 0 인지 본다.
#      vm_dev 와 vm_fresh 의 차이는 참고용 INFO 로만 남긴다.
#   7. 새 스키마의 빈 복제(vm_newseed)를 seed.py·seed_fk.py 가 채울 수 있는지 본다. 못 채우면 다음 PR 의 시드가 깨진다.
#   8. 변이 대조: vm_fresh 복제(vm_neg)에 열·인덱스·제약을 하나씩 더하고, drift 가 각각 1개와 합계 3 으로 잡는지 본다.
#   9. 같은 migrate-prod 를 한 번 더 돌려 멱등인지 본다(체크섬·마이그레이션 수 불변).
#
#   upgrade-check.sh doctor   전제 조건만 읽기 전용으로 확인한다(클러스터를 만들지 않는다).
#
# 필수 환경변수
#   DEV_CHECKOUT     이전 상태를 만들 체크아웃(예: 지난 배포 커밋). backend-api/node_modules 가 있어야 한다.
#   VM_EVIDENCE_DIR  결과를 남길 디렉터리. 이 아래 upgrade/ 에 로그·체크섬·결과를 쓴다.
# 선택 환경변수
#   STACK_CHECKOUT   새 코드. 기본은 이 스크립트가 속한 저장소 루트.
#   VM_NODE          migrate-prod 를 돌릴 Node. 기본 /opt/homebrew/bin/node (기본 node 22 는 ESM 전용 `ai` 패키지를 못 읽는 경우가 있다)
#   VM_PG_BIN        기본 /opt/homebrew/opt/postgresql@17/bin (제품이 쓰는 PostgreSQL 17)
#   VM_PG_PORT       기본 55433
#   VM_EXPECTED_DROPS 의도한 drop 선언 파일. 기본은 이 skill 의 expected-drops.txt(자기 점검이 임시 파일을 가리킬 때 쓴다)
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
EXPECTED_DROPS=${VM_EXPECTED_DROPS:-$HERE/../expected-drops.txt}
STACK_CHECKOUT=${STACK_CHECKOUT:-$(git -C "$HERE" rev-parse --show-toplevel)}
: "${DEV_CHECKOUT:?DEV_CHECKOUT 가 필요합니다(이전 상태를 만들 체크아웃)}"
: "${VM_EVIDENCE_DIR:?VM_EVIDENCE_DIR 가 필요합니다}"
NODE=${VM_NODE:-/opt/homebrew/bin/node}
export VM_PG_BIN=${VM_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}
export VM_PG_PORT=${VM_PG_PORT:-55433}
export VM_PG_HOST=127.0.0.1 VM_PG_USER=postgres
WORK="$VM_EVIDENCE_DIR/upgrade"
unset NODE_OPTIONS

fail() { echo "FAIL: $*" >&2; exit 1; }
step() { echo "--- $*"; }

command -v lsof >/dev/null 2>&1 || fail "lsof 가 필요합니다(포트 점유 확인)"
[ -x "$VM_PG_BIN/initdb" ] || fail "PostgreSQL 바이너리가 없음: $VM_PG_BIN (brew install postgresql@17)"
[ -x "$NODE" ] || fail "Node 가 없음: $NODE (VM_NODE 로 지정)"
for checkout in "$DEV_CHECKOUT" "$STACK_CHECKOUT"; do
  [ -d "$checkout/backend-api/node_modules" ] || fail "backend-api/node_modules 가 없음: $checkout"
done
if lsof -nP -iTCP:"$VM_PG_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  fail "포트 $VM_PG_PORT 를 다른 프로세스가 쓰고 있음. 종료하지 않는다. VM_PG_PORT 를 바꾼다"
fi

if [ "${1:-}" = doctor ]; then
  echo "OK PostgreSQL 바이너리: $("$VM_PG_BIN/postgres" --version)"
  echo "OK Node: $("$NODE" --version) ($NODE)"
  echo "OK node_modules: $DEV_CHECKOUT, $STACK_CHECKOUT"
  echo "OK 포트 $VM_PG_PORT 비어 있음"
  echo "INFO 이전 상태 $(git -C "$DEV_CHECKOUT" rev-parse --short HEAD)($(git -C "$DEV_CHECKOUT" branch --show-current)), 새 코드 $(git -C "$STACK_CHECKOUT" rev-parse --short HEAD)($(git -C "$STACK_CHECKOUT" branch --show-current)) 미커밋 $(git -C "$STACK_CHECKOUT" status --porcelain -- . ':!backend-api/yarn.lock' | wc -l | tr -d ' ')개"
  echo "INFO 이전 상태 체크아웃의 postgres migration: $(ls "$DEV_CHECKOUT/backend-api/src/migrations/postgres" | grep -c '\.ts$')개, 새 코드: $(ls "$STACK_CHECKOUT/backend-api/src/migrations/postgres" | grep -c '\.ts$')개"
  exit 0
fi
mkdir -p "$WORK"
rm -f "$WORK/result.json"   # 같은 증거 디렉터리를 다시 쓸 때 이전 PASS 가 남지 않게
DEV_HEAD=$(git -C "$DEV_CHECKOUT" rev-parse HEAD)
STACK_HEAD=$(git -C "$STACK_CHECKOUT" rev-parse HEAD)
if [ "$DEV_HEAD" = "$STACK_HEAD" ] && [ -z "$(git -C "$STACK_CHECKOUT" status --porcelain -- . ':!backend-api/yarn.lock')" ]; then  # npm ci 가 yarn.lock 을 다시 쓰므로 뺀다
  fail "이전 상태와 새 코드가 같은 커밋($(git -C "$STACK_CHECKOUT" rev-parse --short HEAD))이고 미커밋 변경도 없다. 비교할 차이가 없으므로 실행이 의미 없다. DEV_CHECKOUT 을 이전 배포 커밋으로 정한다"
fi

# 데이터 디렉터리와 소켓 디렉터리를 짧은 경로에 둔다(unix 소켓 경로는 103바이트 제한이라 긴 경로에서 시작이 실패한다).
DATA=$(mktemp -d /tmp/vmpgdata.XXXX)
SOCK=$(mktemp -d /tmp/vmpg.XXXX)
export VM_UPGRADE_SCRATCH=$DATA   # seed.py·seed_fk.py 는 접속한 서버의 data_directory 가 이것일 때만 쓴다
STARTED=0
cleanup() {
  status=$?
  if [ "$STARTED" = 1 ]; then "$VM_PG_BIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null 2>&1 || true; fi
  rm -rf "$DATA" "$SOCK"
  exit "$status"
}
trap cleanup EXIT
# set -e 로 멈추는 곳(시드·체크섬의 psql 오류 등)에서도 FAIL 과 로그 위치를 남긴다
trap 'echo "FAIL: 직전 단계가 실패함(위 오류 출력). 로그와 중간 결과: $WORK" >&2' ERR

step "임시 PostgreSQL 17 클러스터(포트 $VM_PG_PORT)"
"$VM_PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust -E UTF8 >"$WORK/initdb.log" 2>&1 || fail "initdb 실패($WORK/initdb.log)"
STARTED=1   # start 앞에서 표시한다: -w 가 타임아웃났지만 서버가 결국 뜬 경우에도 cleanup 이 stop 하게
"$VM_PG_BIN/pg_ctl" -D "$DATA" -o "-p $VM_PG_PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=$SOCK" -l "$WORK/pg.log" -w start >/dev/null \
  || fail "PostgreSQL 시작 실패($WORK/pg.log)"
for db in vm_dev vm_restored vm_fresh; do "$VM_PG_BIN/createdb" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres "$db"; done
echo "OK PostgreSQL $("$VM_PG_BIN/psql" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d vm_dev -tAc 'show server_version')"

# migrate <체크아웃> <DB> <로그 이름>
migrate() {
  local checkout=$1 db=$2 name=$3
  if ! (cd "$checkout/backend-api" &&
    NODE_ENV=prod DB_HOST=127.0.0.1 DB_PORT=$VM_PG_PORT DB_USERNAME=postgres DB_PASSWORD= DB_NAME=$db \
    "$NODE" --require ./scripts/typescript-api-compat.cjs -r ts-node/register -r tsconfig-paths/register src/database/migrate-prod.ts) \
    >"$WORK/migrate-$name.log" 2>&1; then
    tail -15 "$WORK/migrate-$name.log" | cut -c1-200 >&2
    fail "migrate-prod 실패: $name (전체 로그 $WORK/migrate-$name.log)"
  fi
  grep -vE '^query|^\s*$' "$WORK/migrate-$name.log" | tail -4 | cut -c1-200
}
py() { PYTHONDONTWRITEBYTECODE=1 python3 "$HERE/$1" "${@:2}"; }
tables() { "$VM_PG_BIN/psql" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d "$1" -tAc "select count(*) from information_schema.tables where table_schema='public' and table_type='BASE TABLE'"; }
migrations() { "$VM_PG_BIN/psql" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d "$1" -tAc 'select count(*) from migrations'; }
# migrate-prod 가 마지막 줄에 남기는 {"mode":...,"<key>":N} 에서 N
reported() { sed -n "s/.*\"$2\":\([0-9][0-9]*\).*/\1/p" "$WORK/migrate-$1.log" | tail -1; }

step "이전 상태 만들기: ${DEV_CHECKOUT##*/} $(git -C "$DEV_CHECKOUT" rev-parse --short HEAD)의 migrate-prod → vm_dev"
migrate "$DEV_CHECKOUT" vm_dev dev
echo "OK vm_dev: 테이블 $(tables vm_dev)개, 기록된 마이그레이션 $(migrations vm_dev)개"

step "모든 테이블에 2행씩 시드하고 FK 를 실제 부모 행으로 맞춘다"
py seed.py vm_dev | tee "$WORK/seed.json"
py seed_fk.py vm_dev | tee "$WORK/seed_fk.json"

step "원본 체크섬, pg_dump, 복원본(vm_restored)의 데이터가 같은지"
rm -f "$WORK/dev-columns.json"
py checksum.py vm_dev "$WORK/dev-columns.json" >"$WORK/dev-sums.json"
"$VM_PG_BIN/pg_dump" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -Fc vm_dev -f "$WORK/dev.dump"
"$VM_PG_BIN/pg_restore" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d vm_restored --no-owner "$WORK/dev.dump" >"$WORK/restore.log" 2>&1 \
  || { tail -5 "$WORK/restore.log" >&2; fail "pg_restore 실패(시드의 FK 위반이면 seed_fk.py 결과를 확인)"; }
py checksum.py vm_restored "$WORK/dev-columns.json" >"$WORK/restored-sums.json"
cmp -s "$WORK/dev-sums.json" "$WORK/restored-sums.json" || fail "복원본이 원본과 다름(복원 자체가 건전하지 않아 업그레이드 비교가 무의미)"
echo "OK 복원본 == 원본(데이터 체크섬 동일, 테이블 $(tables vm_restored)개)"
# 업그레이드 대상은 vm_dev 의 파일 단위 복사다. pg_restore 는 CHECK 식을 다시 써서(= ANY (ARRAY[...]) 형태가 바뀜)
# 원본 빌드(synchronize)와 스키마 문자열이 달라지므로, 복원본을 업그레이드 대상으로 쓰면 drift 가 거짓 차이를 낸다.
"$VM_PG_BIN/createdb" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -T vm_dev vm_upgrade
echo "INFO 업그레이드 대상 vm_upgrade 는 vm_dev 의 템플릿 복사다(pg_restore 는 CHECK 식의 표기를 바꿔 스키마 비교에 거짓 차이를 만든다)"

step "새 코드(${STACK_CHECKOUT##*/} $(git -C "$STACK_CHECKOUT" rev-parse --short HEAD))의 migrate-prod → vm_upgrade"
BEFORE_MIGRATIONS=$(migrations vm_upgrade)
migrate "$STACK_CHECKOUT" vm_upgrade stack
AFTER_MIGRATIONS=$(migrations vm_upgrade)
NEW_MIGRATIONS=$((AFTER_MIGRATIONS - BEFORE_MIGRATIONS))
[ "$(reported stack ranMigrations)" = "$NEW_MIGRATIONS" ] || fail "실행한 migration 수($(reported stack ranMigrations))가 늘어난 기록 수($NEW_MIGRATIONS)와 다름"
if [ "$NEW_MIGRATIONS" -gt 0 ]; then
  echo "OK 기록된 마이그레이션 $BEFORE_MIGRATIONS → $AFTER_MIGRATIONS, 새로 실행 $(reported stack ranMigrations)개"
else
  echo "INFO 새 migration 0개: 엔티티와 migration 일치만 확인"
fi

step "선언된 drop 확인(expected-drops.txt): 지워진 테이블·열이 모두 선언돼 있고, 선언은 실제로 지워진 것인지"
py drops.py "$WORK" vm_dev vm_upgrade "$EXPECTED_DROPS" | tee "$WORK/drops.txt" \
  || fail "선언되지 않았거나 거짓인 drop(위 출력, $WORK/drops.txt)"
ALLOWED_DROPS=$(python3 -c '
import json, sys
print("; ".join(d["migration"] + " " + d["table"] + ("" if d["column"] is None else "." + d["column"]) for d in json.load(open(sys.argv[1]))))
' "$WORK/allowed-drops.json")
py checksum.py vm_dev "$WORK/kept-columns.json" >"$WORK/dev-kept-sums.json"

step "기존 행·값이 그대로인지(선언된 drop 제외), 사라진 테이블이 없는지, 새 테이블은 무엇인지"
py checksum.py vm_upgrade "$WORK/kept-columns.json" >"$WORK/upgraded-sums.json"
py verify.py "$WORK" vm_upgrade | tee "$WORK/verify.txt" || fail "업그레이드가 기존 행을 바꾸거나 테이블을 잃음(위 출력)"

step "빈 DB 부트스트랩(vm_fresh)과 스키마 비교"
migrate "$STACK_CHECKOUT" vm_fresh fresh
[ "$(reported fresh recordedMigrations)" = "$AFTER_MIGRATIONS" ] || fail "빈 DB 부트스트랩이 기록한 migration 수($(reported fresh recordedMigrations))가 업그레이드 DB($AFTER_MIGRATIONS)와 다름"
py drift.py vm_upgrade vm_fresh | tee "$WORK/drift-upgrade-vs-fresh.txt" | grep -E '^##|TOTAL_DIFF' || true
grep -q '^TOTAL_DIFF 0$' "$WORK/drift-upgrade-vs-fresh.txt" || fail "업그레이드된 DB 와 빈 DB 부트스트랩의 스키마가 다름($WORK/drift-upgrade-vs-fresh.txt)"
py drift.py vm_dev vm_fresh >"$WORK/drift-dev-vs-fresh.txt" || true
DEV_DIFF=$(sed -n 's/^TOTAL_DIFF //p' "$WORK/drift-dev-vs-fresh.txt")
echo "INFO 이전 상태 대 빈 DB 부트스트랩 차이 ${DEV_DIFF:-?}개(참고용. 실패 조건이 아니다. 변이 대조가 비교 도구를 검사한다)"

step "새 스키마 시드 게이트: 빈 DB 복제(vm_newseed)에 seed.py·seed_fk.py"
"$VM_PG_BIN/createdb" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -T vm_fresh vm_newseed
py seed.py vm_newseed >"$WORK/seed-newseed.json" \
  || fail "새 스키마를 seed.py 가 채우지 못함. 다음 PR 의 시드가 깨진다(로그 $WORK/seed-newseed.json)"
py seed_fk.py vm_newseed >"$WORK/seed_fk-newseed.json" \
  || fail "새 스키마의 외래 키를 seed_fk.py 가 맞추지 못함. 다음 PR 의 시드가 깨진다(로그 $WORK/seed_fk-newseed.json)"
echo "OK 새 스키마 시드 통과(seed.py·seed_fk.py 종료 코드 0)"

step "변이 대조: vm_fresh 복제(vm_neg)에 열·인덱스·제약을 하나씩 더해 drift 가 잡는지"
"$VM_PG_BIN/createdb" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -T vm_fresh vm_neg
"$VM_PG_BIN/psql" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d vm_neg -q -v ON_ERROR_STOP=1 -c \
  "alter table migrations add column vm_neg_probe int; create index vm_neg_probe_idx on migrations(vm_neg_probe); alter table migrations add constraint vm_neg_probe_ck check (vm_neg_probe > 0);" \
  >"$WORK/mutation-control-ddl.log" 2>&1 || fail "변이 대조 DDL 실패($WORK/mutation-control-ddl.log)"
py drift.py vm_fresh vm_neg >"$WORK/drift-mutation-control.txt" || true
for kind in column index constraint; do
  grep -qE "^## $kind: .*차이 1개\$" "$WORK/drift-mutation-control.txt" \
    || fail "변이 대조 실패: $kind 차이가 1개로 잡히지 않음($WORK/drift-mutation-control.txt)"
done
MUTATION=$(sed -n 's/^TOTAL_DIFF //p' "$WORK/drift-mutation-control.txt")
[ "$MUTATION" = "3" ] || fail "변이 대조 실패: 합계 차이 $MUTATION (기대 3). drift 가 변이를 놓친다($WORK/drift-mutation-control.txt)"
echo "OK 변이 대조: 열·인덱스·제약 각 1, 합계 3"

step "멱등성: 같은 migrate-prod 를 한 번 더"
migrate "$STACK_CHECKOUT" vm_upgrade stack-again
py checksum.py vm_upgrade "$WORK/kept-columns.json" >"$WORK/upgraded-sums-again.json"
cmp -s "$WORK/upgraded-sums.json" "$WORK/upgraded-sums-again.json" || fail "두 번째 실행이 데이터를 바꿈"
[ "$(migrations vm_upgrade)" = "$AFTER_MIGRATIONS" ] || fail "두 번째 실행이 마이그레이션 기록을 바꿈"
[ "$(reported stack-again ranMigrations)" = "0" ] || fail "두 번째 실행이 migration 을 다시 실행함($(reported stack-again ranMigrations)개)"
echo "OK 두 번째 실행에서 체크섬·마이그레이션 수 불변"

cat >"$WORK/result.json" <<EOF
{"devCheckout":"$(git -C "$DEV_CHECKOUT" rev-parse --short HEAD)","stackCheckout":"$(git -C "$STACK_CHECKOUT" rev-parse --short HEAD)","postgres":"17","devTables":"$(tables vm_dev)","upgradedTables":"$(tables vm_upgrade)","freshTables":"$(tables vm_fresh)","migrationsBefore":"$BEFORE_MIGRATIONS","migrationsAfter":"$AFTER_MIGRATIONS","newMigrations":"$NEW_MIGRATIONS","allowedDrops":"$ALLOWED_DROPS","devVsFreshDiff":"${DEV_DIFF:-}","mutationControl":"$MUTATION","result":"PASS"}
EOF
echo "PASS: 업그레이드 경로 통과. 결과: $WORK/result.json"
