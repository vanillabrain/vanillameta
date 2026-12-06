---
name: verify-vanillameta-upgrade
description: 운영 형태의 PostgreSQL 17 메타데이터 DB 를 이전 상태(지난 배포 커밋 등)에서 새 코드의 migrate-prod 로 올릴 때 기존 데이터가 그대로이고, 새 스키마가 빈 DB 부트스트랩과 같고, 다시 돌려도 멱등인지 실제 DB 로 증명한다. PostgreSQL migration 추가·수정, entity 변경, data-source.ts 의 migration 목록, 스키마 동기화, 업그레이드 안전성을 확인할 때 쓴다. Docker 빠른 시작 스택(NODE_ENV=dev)의 DB 는 대상이 아니다.
---

# verify-vanillameta-upgrade

사용자(운영자)가 만지는 면은 **`migrate-prod`**(`backend-api/src/database/migrate-prod.ts`)다. 빈 DB 에서는 entity 목록으로 스키마를 동기화하고 모든 migration 을 "이미 실행됨"으로 기록한다. 이미 migration 기록이 있는 DB 에서는 `runMigrations({ transaction: 'each' })` 로 아직 안 돈 migration 만 실행한다. 이 skill 은 **기존 DB 경로**를 증명한다.

`upgrade-check.sh` 는 macOS 기본 `/bin/bash`(3.2)에서도 돈다.

**전제**: macOS + Homebrew(`/opt/homebrew/opt/postgresql@17`, `/opt/homebrew/bin/node`)에서 확인했다. Linux·CI 에서는 `VM_PG_BIN`, `VM_NODE` 를 지정하고 `lsof` 가 있어야 하며 그 환경은 확인하지 않았다(NOT_RUN).

Docker 빠른 시작 스택은 `NODE_ENV=dev` 라 스키마를 동기화하고 migration 기록이 없다. 그 DB 는 운영에 승격할 수 없으므로 이 skill 의 대상이 아니다. 새 코드로 앱을 띄운 뒤의 동작은 `scripts/docker-e2e.sh` 와 `../verify-vanillameta-mcp` 가 본다.

## 시작 전에 정할 것

```sh
export DEV_CHECKOUT=<이전 상태의 체크아웃>          # 예: git worktree add --detach <경로> <지난 배포 커밋>, 그 안 backend-api 에서 npm ci --legacy-peer-deps
export VM_EVIDENCE_DIR="$HOME/.cache/vanillameta-verify/$(date +%Y%m%d-%H%M%S)"; mkdir -p "$VM_EVIDENCE_DIR"
# STACK_CHECKOUT 기본: 이 skill 이 있는 저장소(= 새 코드).  VM_NODE 기본: /opt/homebrew/bin/node
```

- `DEV_CHECKOUT` 은 운영 DB 가 지금 있는 상태(보통 지난 배포 커밋)다. 새 코드보다 postgres migration 이 적어야 한다. HEAD 와 migration 개수를 결과에 적는다.
- Node 는 26 을 쓴다. 기본 node 22 는 ESM 전용 `ai` 패키지를 읽지 못하는 경우가 있다. 이 저장소의 테스트 러너도 같은 이유로 Homebrew Node 26 이다.
- 제품이 PostgreSQL 17 이라 17 을 쓴다(`brew install postgresql@17`). SQLite 로 대신하지 않는다.

## Launch

별도 서버가 없다. `upgrade-check.sh` 가 **임시 PostgreSQL 17 클러스터**를 만들고(`initdb`, 짧은 경로의 소켓 디렉터리, 포트 `VM_PG_PORT` 기본 55433) 세 DB(`vm_dev`, `vm_upgrade`, `vm_fresh`)를 만든다. 도커가 아니라 로컬 brew 바이너리다. 준비됨 = `pg_ctl -w start` 가 성공하고 `createdb` 가 끝났다.

Teardown 은 스크립트가 종료할 때 자기 클러스터(`pg_ctl stop`)와 임시 디렉터리(`/tmp/vmpgdata.*`, `/tmp/vmpg.*`)만 지운다. 증거는 지우지 않는다.

## Doctor

```sh
skills/verify-vanillameta-upgrade/scripts/upgrade-check.sh doctor
```

읽기 전용이다. PostgreSQL 바이너리 버전, Node 버전, 두 체크아웃의 `node_modules`, 포트가 비어 있는지, 두 체크아웃의 HEAD·브랜치·postgres migration 개수를 보여 준다. 어느 하나라도 없으면 비정상 종료한다. 포트를 다른 프로세스가 쓰면 그 프로세스를 죽이지 말고 `VM_PG_PORT` 를 바꾼다.

## Drive

```sh
skills/verify-vanillameta-upgrade/scripts/upgrade-check.sh
```

단계(출력의 `---` 줄):

1. 임시 PostgreSQL 17.
2. 이전 상태: `DEV_CHECKOUT` 의 `migrate-prod` → `vm_dev`.
3. 100개가 넘는 모든 테이블에 2행씩 시드(`seed.py`)하고 외래 키를 실제 부모 행으로 맞춘다(`seed_fk.py`, 고아 0).
4. 원본 체크섬(`checksum.py`)을 남기고 `pg_dump` → `vm_upgrade` 복원 → **복원본 == 원본** 확인. 이것이 어긋나면 이후 비교가 무의미하므로 여기서 멈춘다.
5. 새 코드의 `migrate-prod` → `vm_upgrade`. 기록된 migration 수가 늘고, `ranMigrations` 가 늘어난 수와 같다(스크립트가 확인). 옛 migration 의 이름이 바뀌어 다시 도는 경우는 이 등식으로는 못 잡고, 7단계의 부트스트랩 기록 수 비교가 잡는다(업그레이드 DB 에 옛 이름과 새 이름이 둘 다 남아 하나 많아진다).
6. `verify.py`: 원래 열 기준으로 **행·값이 달라진 테이블 없음**, **사라진 테이블 없음**, 새 테이블 목록, 기존 테이블에 생긴 새 열과 그 열이 기존 행에서 갖는 값.
7. 새 코드로 빈 `vm_fresh` 부트스트랩 → 기록된 migration 수가 업그레이드 DB 와 같고, `drift.py vm_upgrade vm_fresh` 가 `TOTAL_DIFF 0`. **음성 대조**: `drift.py vm_dev vm_fresh` 는 0 보다 커야 한다(0 이면 이 비교가 차이를 못 보는 것이라 실패 처리).
8. 같은 `migrate-prod` 를 한 번 더 돌려 `ranMigrations` 가 0 이고 체크섬·migration 수가 불변인지 확인(멱등).

마지막에 `PASS: ...` 와 `upgrade/result.json` 이 나온다. 과정 중 하나라도 어긋나면 `FAIL: <이유>` 와 로그 위치가 나오고 비정상 종료한다.

## Evidence

`$VM_EVIDENCE_DIR/upgrade/` 에 남는다: `result.json`(HEAD 두 개, 테이블·migration 수, 음성 대조 값), `verify.txt`, `drift-upgrade-vs-fresh.txt`, `drift-dev-vs-fresh.txt`, `dev-sums.json`·`upgraded-sums.json`·`upgraded-sums-again.json`, `seed.json`, `seed_fk.json`, 각 단계의 `migrate-*.log`, `dev.dump`.

- 결과를 적을 때 **두 체크아웃의 HEAD**, postgres migration 개수(이전 → 이후), 테이블 수(이전 → 이후), 새 테이블 이름, 음성 대조 값을 함께 적는다.
- "마이그레이션이 성공했다"만으로는 증거가 아니다. 기존 행이 그대로임(체크섬)과 빈 DB 와 같은 스키마(drift 0)가 증거다.
- 시드 데이터는 합성이다(열 이름 기반 값). 운영 데이터가 아니다. 이 사실을 결과에 적는다.

## Cleanup

스크립트가 종료할 때 스스로 한다. 비정상 종료(Ctrl-C 포함)에서도 `trap` 이 같은 정리를 한다. 그래도 남았는지 확인한다:

```sh
lsof -nP -iTCP:${VM_PG_PORT:-55433} -sTCP:LISTEN || echo "클러스터 종료됨"; ls -d /tmp/vmpg* 2>/dev/null || echo "임시 디렉터리 없음"
```

남은 클러스터가 **내 것인지**(포트와 `postmaster.pid` 위치) 확인한 뒤에만 `pg_ctl -D <그 디렉터리> -m fast stop` 으로 끈다. 프로세스 이름으로 죽이지 않는다.

## 알아 둘 함정

- **소켓 경로 제한**: unix 소켓 경로는 103바이트까지다. 긴 스크래치 경로에 소켓을 두면 PostgreSQL 이 시작하지 못한다. 스크립트가 `/tmp` 아래 짧은 경로를 쓴다.
- **시드와 FK**: 시드는 FK 트리거를 끄고 넣으므로, `seed_fk.py` 가 외래 키를 맞추지 않으면 `pg_dump` 복원이 FK 위반으로 실패한다(한 번 겪었다). `seed_fk.py` 의 `update_errors` 에 고유 제약 위반이 한 건(`template_item->template`) 보이는 것은 고아가 0 이면 문제가 아니다.
- **새 열의 값은 사람이 판단한다**: `verify.py` 는 기존 테이블에 생긴 새 열을 모두 찾아 기존 행의 값을 적기만 한다. 그 값(기본값 또는 NULL)이 의도한 것인지는 migration 을 보고 판단한다.
- **마이그레이션은 되돌릴 수 없다**: 모든 `down()` 이 던진다. 롤백은 업그레이드 전 `pg_dump` 백업으로 복원하는 것이다. 이 skill 은 롤백을 검증하지 않는다.
- **비교의 한계**: 시드는 NOT NULL 이고 기본값 없는 열만 채우므로, nullable 열의 값을 변환하는 migration 은 검증되지 않는다. 테이블이나 열을 지우는 migration 은 `verify.py` 까지 가지 못하고 `checksum.py` 가 psql 오류로 멈춘다(`FAIL: 직전 단계가 실패함` 과 psql 오류가 남는다). 사라진 테이블 보고는 테이블을 지우지 않는 경우의 안전망이다. `drift.py` 는 열·인덱스·제약만 비교하고 트리거·함수·뷰·시퀀스·확장은 보지 않는다.
- **이 skill 이 증명하지 않는 것**: 실제 운영 데이터 규모와 잠금 시간, 새 제약에 걸리는 기존 이상 데이터, MySQL → PostgreSQL 이관, 동시 접속 중의 업그레이드, 앱을 새 코드로 띄운 뒤의 동작. NOT_RUN 으로 보고한다.

## Helpers

| 파일 | 호출 |
| --- | --- |
| `scripts/upgrade-check.sh` | `upgrade-check.sh [doctor]` (환경변수는 파일 머리 주석) |
| `scripts/seed.py` | `seed.py <db>` 모든 테이블에 2행. **단독 실행은 거부된다**: FK 트리거를 끄고 행을 넣으므로, 접속한 서버의 `data_directory` 가 `upgrade-check.sh` 가 만든 임시 디렉터리(`VM_UPGRADE_SCRATCH`)와 같을 때만 쓴다 |
| `scripts/seed_fk.py` | `seed_fk.py <db>` 외래 키를 실제 부모 행으로, 고아 0. `seed.py` 와 같은 이유로 임시 클러스터에서만 돈다 |
| `scripts/checksum.py` | `checksum.py <db> <columns.json>` 테이블별 행 수·md5 (JSON). 해시는 `row(...)::text` 라 NULL·빈 문자열·열 순서를 구분한다 |
| `scripts/verify.py` | `verify.py <work> <db>` |
| `scripts/drift.py` | `drift.py <dbA> <dbB>` 열·인덱스·제약 차이, 마지막 줄 `TOTAL_DIFF <n>` |
| `scripts/pg.py` | 위 python 도구의 공통 접속(`VM_PG_BIN`, `VM_PG_PORT` 등) |
