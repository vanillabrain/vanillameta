#!/usr/bin/env bash
# upgrade-check.sh : 이전 상태의 메타데이터 DB 가 새 코드의 migrate-prod 로 올라갈 때 데이터와 스키마가 안전한지 증명한다.
#
#   1. 임시 PostgreSQL 17 클러스터를 띄운다(도커가 아니라 로컬 brew 바이너리, 이 스크립트가 만든 것만 종료).
#   2. DEV_CHECKOUT 의 migrate-prod 로 vm_dev 를 만들고 모든 테이블에 2행씩 시드한다(FK 를 실제 부모 행으로 맞춘다).
#   3. 원본 체크섬을 남기고 pg_dump → vm_upgrade 에 복원해 같은 체크섬인지 확인한다(복원 자체의 건전성).
#   4. STACK_CHECKOUT(새 코드)의 migrate-prod 로 vm_upgrade 를 올린다.
#   5. 새 migration 만 실행됐는지, 원래 열 기준으로 행·값이 하나도 안 변했는지, 사라진 테이블이 없는지 보고 새 테이블·새 열을 적는다.
#   6. 같은 새 코드로 빈 vm_fresh 를 부트스트랩해 같은 수의 migration 이 기록됐는지, vm_upgrade 와 스키마 차이가 0 인지 본다(음성 대조: vm_dev 와는 0 보다 커야 한다).
#   7. 같은 migrate-prod 를 한 번 더 돌려 멱등인지 본다(체크섬·마이그레이션 수 불변).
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
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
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
  echo "INFO 이전 상태 $(git -C "$DEV_CHECKOUT" rev-parse --short HEAD)($(git -C "$DEV_CHECKOUT" branch --show-current)), 새 코드 $(git -C "$STACK_CHECKOUT" rev-parse --short HEAD)($(git -C "$STACK_CHECKOUT" branch --show-current)) 미커밋 $(git -C "$STACK_CHECKOUT" status --porcelain | wc -l | tr -d ' ')개"
  echo "INFO 이전 상태 체크아웃의 postgres migration: $(ls "$DEV_CHECKOUT/backend-api/src/migrations/postgres" | grep -c '\.ts$')개, 새 코드: $(ls "$STACK_CHECKOUT/backend-api/src/migrations/postgres" | grep -c '\.ts$')개"
  exit 0
fi
mkdir -p "$WORK"
rm -f "$WORK/result.json"   # 같은 증거 디렉터리를 다시 쓸 때 이전 PASS 가 남지 않게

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
for db in vm_dev vm_upgrade vm_fresh; do "$VM_PG_BIN/createdb" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres "$db"; done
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

step "원본 체크섬, pg_dump, vm_upgrade 에 복원 후 같은지"
rm -f "$WORK/dev-columns.json"
py checksum.py vm_dev "$WORK/dev-columns.json" >"$WORK/dev-sums.json"
"$VM_PG_BIN/pg_dump" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -Fc vm_dev -f "$WORK/dev.dump"
"$VM_PG_BIN/pg_restore" -h 127.0.0.1 -p "$VM_PG_PORT" -U postgres -d vm_upgrade --no-owner "$WORK/dev.dump" >"$WORK/restore.log" 2>&1 \
  || { tail -5 "$WORK/restore.log" >&2; fail "pg_restore 실패(시드의 FK 위반이면 seed_fk.py 결과를 확인)"; }
py checksum.py vm_upgrade "$WORK/dev-columns.json" >"$WORK/restored-sums.json"
cmp -s "$WORK/dev-sums.json" "$WORK/restored-sums.json" || fail "복원본이 원본과 다름(복원 자체가 건전하지 않아 업그레이드 비교가 무의미)"
echo "OK 복원본 == 원본(체크섬 동일, 테이블 $(tables vm_upgrade)개)"

step "새 코드(${STACK_CHECKOUT##*/} $(git -C "$STACK_CHECKOUT" rev-parse --short HEAD))의 migrate-prod → vm_upgrade"
BEFORE_MIGRATIONS=$(migrations vm_upgrade)
migrate "$STACK_CHECKOUT" vm_upgrade stack
AFTER_MIGRATIONS=$(migrations vm_upgrade)
[ "$AFTER_MIGRATIONS" -gt "$BEFORE_MIGRATIONS" ] || fail "새로 기록된 migration 이 없음(이전 상태와 새 코드의 migration 이 같은지 확인)"
[ "$(reported stack ranMigrations)" = "$((AFTER_MIGRATIONS - BEFORE_MIGRATIONS))" ] || fail "실행한 migration 수($(reported stack ranMigrations))가 늘어난 기록 수($((AFTER_MIGRATIONS - BEFORE_MIGRATIONS)))와 다름"
echo "OK 기록된 마이그레이션 $BEFORE_MIGRATIONS → $AFTER_MIGRATIONS, 새로 실행 $(reported stack ranMigrations)개"

step "기존 행·값이 그대로인지, 사라진 테이블이 없는지, 새 테이블은 무엇인지"
py checksum.py vm_upgrade "$WORK/dev-columns.json" >"$WORK/upgraded-sums.json"
py verify.py "$WORK" vm_upgrade | tee "$WORK/verify.txt" || fail "업그레이드가 기존 행을 바꾸거나 테이블을 잃음(위 출력)"

step "빈 DB 부트스트랩(vm_fresh)과 스키마 비교"
migrate "$STACK_CHECKOUT" vm_fresh fresh
[ "$(reported fresh recordedMigrations)" = "$AFTER_MIGRATIONS" ] || fail "빈 DB 부트스트랩이 기록한 migration 수($(reported fresh recordedMigrations))가 업그레이드 DB($AFTER_MIGRATIONS)와 다름"
py drift.py vm_upgrade vm_fresh | tee "$WORK/drift-upgrade-vs-fresh.txt" | grep -E '^##|TOTAL_DIFF' || true
grep -q '^TOTAL_DIFF 0$' "$WORK/drift-upgrade-vs-fresh.txt" || fail "업그레이드된 DB 와 빈 DB 부트스트랩의 스키마가 다름($WORK/drift-upgrade-vs-fresh.txt)"
py drift.py vm_dev vm_fresh >"$WORK/drift-dev-vs-fresh.txt" || true
NEG=$(sed -n 's/^TOTAL_DIFF //p' "$WORK/drift-dev-vs-fresh.txt")
[ "${NEG:-0}" -gt 0 ] || fail "음성 대조 실패: 이전 상태와 부트스트랩 DB 의 차이가 0 으로 나옴(이 비교가 차이를 못 봄)"
echo "OK 업그레이드 DB == 빈 DB 부트스트랩(차이 0), 음성 대조 차이 $NEG"

step "멱등성: 같은 migrate-prod 를 한 번 더"
migrate "$STACK_CHECKOUT" vm_upgrade stack-again
py checksum.py vm_upgrade "$WORK/dev-columns.json" >"$WORK/upgraded-sums-again.json"
cmp -s "$WORK/upgraded-sums.json" "$WORK/upgraded-sums-again.json" || fail "두 번째 실행이 데이터를 바꿈"
[ "$(migrations vm_upgrade)" = "$AFTER_MIGRATIONS" ] || fail "두 번째 실행이 마이그레이션 기록을 바꿈"
[ "$(reported stack-again ranMigrations)" = "0" ] || fail "두 번째 실행이 migration 을 다시 실행함($(reported stack-again ranMigrations)개)"
echo "OK 두 번째 실행에서 체크섬·마이그레이션 수 불변"

cat >"$WORK/result.json" <<EOF
{"devCheckout":"$(git -C "$DEV_CHECKOUT" rev-parse --short HEAD)","stackCheckout":"$(git -C "$STACK_CHECKOUT" rev-parse --short HEAD)","postgres":"17","devTables":"$(tables vm_dev)","upgradedTables":"$(tables vm_upgrade)","freshTables":"$(tables vm_fresh)","migrationsBefore":"$BEFORE_MIGRATIONS","migrationsAfter":"$AFTER_MIGRATIONS","negativeControlDiff":"$NEG","result":"PASS"}
EOF
echo "PASS: 업그레이드 경로 통과. 결과: $WORK/result.json"
