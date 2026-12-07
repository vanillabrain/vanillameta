---
name: verify-vanillameta-upgrade
description: 운영 형태의 PostgreSQL 17 메타데이터 DB 를 이전 상태(지난 배포 커밋 등)에서 새 코드의 migrate-prod 로 올릴 때 기존 데이터가 그대로이고, 새 스키마가 빈 DB 부트스트랩과 같고, 다시 돌려도 멱등인지 실제 DB 로 증명한다. PostgreSQL migration 추가·수정, entity 변경, data-source.ts 의 migration 목록, 스키마 동기화, 업그레이드 안전성을 확인할 때 쓴다. Docker 빠른 시작 스택(NODE_ENV=dev)의 DB 는 대상이 아니다.
---

# verify-vanillameta-upgrade

사용자(운영자)가 만지는 면은 **`migrate-prod`**(`backend-api/src/database/migrate-prod.ts`)다. 빈 DB 에서는 entity 목록으로 스키마를 동기화하고 모든 migration 을 "이미 실행됨"으로 기록한다. 이미 migration 기록이 있는 DB 에서는 `runMigrations({ transaction: 'each' })` 로 아직 안 돈 migration 만 실행한다. 이 skill 은 **기존 DB 경로**를 증명한다.

`upgrade-check.sh` 는 macOS 기본 `/bin/bash`(3.2)에서도 돈다.

**전제**: macOS + Homebrew(`/opt/homebrew/opt/postgresql@17`, `/opt/homebrew/bin/node`)에서 확인했다. Linux 에서는 `VM_PG_BIN`, `VM_NODE` 를 지정하고 `lsof` 가 있어야 한다. CI 워크플로(아래 CI 절)가 Linux 에서 같은 스크립트를 돌린다. 2026-12-06 PR #513 의 run 47616339440(ubuntu-24.04, PostgreSQL 17.12 PGDG, Node 24)에서 새 migration 0개 경로가 PASS 했다. 새 migration 이 있는 경로(5 → 11)와 선언된 drop 경로(테이블·열 삭제)는 macOS 에서만 확인했다.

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

별도 서버가 없다. `upgrade-check.sh` 가 **임시 PostgreSQL 17 클러스터**를 만들고(`initdb`, 짧은 경로의 소켓 디렉터리, 포트 `VM_PG_PORT` 기본 55433) 세 DB(`vm_dev`, `vm_restored`, `vm_fresh`)를 만든다. 도커가 아니라 로컬 brew 바이너리다. 준비됨 = `pg_ctl -w start` 가 성공하고 `createdb` 가 끝났다.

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
4. 원본 체크섬(`checksum.py`)을 남기고 `pg_dump` → `vm_restored` 복원 → **복원본 == 원본**(데이터 체크섬) 확인. 이것이 어긋나면 이후 비교가 무의미하므로 여기서 멈춘다. 업그레이드 대상 `vm_upgrade` 는 복원본이 아니라 `vm_dev` 의 `createdb -T` 복사다. `pg_restore` 는 `CHECK (... = ANY (ARRAY[...]))` 식의 표기를 바꿔서, 복원본을 대상으로 쓰면 원본 빌드와 스키마 문자열이 달라져 drift 가 거짓 차이를 낸다(실제로 `artifact_comment_thread` 의 CHECK 2건에서 확인했다).
5. 새 코드의 `migrate-prod` → `vm_upgrade`. 새 migration 이 0개면 `INFO 새 migration 0개: 엔티티와 migration 일치만 확인` 을 찍고 통과한다(엔티티 변경 없이 migration 도 없는 PR 이 정상이다). 1개 이상이면 기록된 migration 수가 늘고 `ranMigrations` 가 늘어난 수와 같아야 한다. 같은 커밋(`DEV_CHECKOUT` 과 새 코드의 HEAD 가 같고 미커밋 변경도 없음)이면 비교할 차이가 없으므로 임시 클러스터를 띄우기 전에 FAIL 한다. 옛 migration 의 이름이 바뀌어 다시 도는 경우는 이 등식으로는 못 잡고, 6단계의 부트스트랩 기록 수 비교가 잡는다(업그레이드 DB 에 옛 이름과 새 이름이 둘 다 남아 하나 많아진다).
5a. `drops.py`: 이번 업그레이드가 지운 테이블·열이 `expected-drops.txt` 에 모두 선언돼 있고, 선언이 실제로 지워진 것인지 본다(아래 '선언된 drop' 절). 선언되지 않은 drop 이면 FAIL 하고 붙여 넣을 후보 줄을 보인다. 통과하면 허용된 drop 과 이전 상태의 행 수를 적는다. 그다음 체크섬은 허용된 drop 을 뺀 열(`kept-columns.json`)로 돈다.
6. `verify.py`: 선언된 drop 을 뺀 열 기준으로 **행·값이 달라진 테이블 없음**, **사라진 테이블 없음**(drops.py 의 안전망), 새 테이블 목록, 기존 테이블에 생긴 새 열과 그 열이 기존 행에서 갖는 값.
7. 새 코드로 빈 `vm_fresh` 부트스트랩 → 기록된 migration 수가 업그레이드 DB 와 같고, `drift.py vm_upgrade vm_fresh` 가 `TOTAL_DIFF 0`. `drift.py vm_dev vm_fresh` 의 차이는 참고용 INFO 로만 남긴다(실패 조건이 아니다).
8. **새 스키마 시드 게이트**: `vm_fresh` 를 `createdb -T` 로 복제한 `vm_newseed` 에 `seed.py` 와 `seed_fk.py` 를 돌린다. 둘 다 종료 코드 0 이어야 한다. 실패하면 "다음 PR 의 시드가 깨진다"는 뜻이므로 FAIL 이다.
9. **변이 대조(mutation control)**: 모든 `migrate-prod` 실행이 끝난 뒤 `vm_fresh` 를 `vm_neg` 로 복제하고, `migrations` 테이블에 열 `vm_neg_probe`, 인덱스 `vm_neg_probe_idx`, 체크 제약 `vm_neg_probe_ck` 를 하나씩 더한다. `drift.py vm_fresh vm_neg` 가 `## column`, `## index`, `## constraint` 각각 차이 1개, 합계 `TOTAL_DIFF 3` 을 잡아야 한다. 못 잡으면 drift 도구가 차이를 놓치는 것이므로 FAIL 이다.
10. 같은 `migrate-prod` 를 한 번 더 돌려 `ranMigrations` 가 0 이고 체크섬·migration 수가 불변인지 확인(멱등).

마지막에 `PASS: ...` 와 `upgrade/result.json` 이 나온다. 과정 중 하나라도 어긋나면 `FAIL: <이유>` 와 로그 위치가 나오고 비정상 종료한다.

## 선언된 drop (expected-drops.txt)

이 PR 의 migration 이 테이블이나 열을 정당하게 지우면 `skills/verify-vanillameta-upgrade/expected-drops.txt` 에 선언한다. 줄마다 하나다.

```
<MigrationName> <table>
<MigrationName> <table>.<column>    # 이유(선택)
```

`MigrationName` 은 migration 클래스 이름이다(`migrations` 테이블의 `name`). `scripts/drops.py` 가 체크섬보다 먼저 실행된다.

- **활성 선언**은 이번 업그레이드에서 새로 실행된 migration(업그레이드 목록 − 이전 상태 목록)의 선언뿐이다. 비활성 선언은 `INFO` 로 개수만 세고 무시한다. 이미 적용된 migration 의 선언으로는 아무것도 면제되지 않는다.
- **FAIL 조건**
  - 형식 오류: 필드가 둘이 아니거나, 식별자가 `[A-Za-z0-9_]+` 가 아니거나, 같은 선언이 두 번 있다.
  - 오타 가드: 선언의 migration 이 새 코드의 migration 목록에 없다. migration 을 코드에서 지웠으면 선언도 같은 PR 에서 지운다.
  - 활성 선언의 테이블·열이 이전 상태에 없다.
  - 거짓 선언: 선언한 것이 업그레이드 뒤에도 남아 있다.
  - 열만 선언했는데 그 열의 테이블이 통째로 사라졌다. 이때는 `<Migration> <table>` 테이블 선언을 쓴다.
  - **선언되지 않은 drop**: 이전 상태의 테이블·열이 사라졌는데 선언이 없다. 메시지는 사라진 `table` 과 `table.column` 을 모두 적고, 이번에 실행된 migration 과 붙여 넣을 후보 줄(`<Migration> table.column`)을 보인다. 실행된 migration 이 하나면 그 이름을, 여럿이면 후보를 모두 보인다. 실행된 migration 이 없는데 사라졌으면 선언으로 면제할 수 없으니 후보 줄 없이 «migration 밖에서 생긴 손실»로 실패한다.
- **통과 시**: 허용된 drop 마다 이전 상태(`vm_dev`)의 행 수를 적는다. 테이블은 행 수, 열은 행 수와 NULL 아닌 값 수다. 데이터 손실 규모는 사람이 판단한다. 결과 `result.json` 의 `allowedDrops` 에 `"M1 t.c; M1 t2"` 형식으로 남는다(없으면 빈 문자열).
- 체크섬은 `kept-columns.json` 기준이다. `dev-kept-sums.json`, `upgraded-sums.json`, 멱등 재실행 체크섬, `verify.py` 가 이 기준을 쓴다. `dev-sums.json` 과 `dev-columns.json` 은 복원 확인(`vm_restored`)에만 쓴다.
- 선언된 drop 은 **엔티티에서도 지운다.** 빈 DB 부트스트랩은 엔티티로 스키마를 만들므로, 엔티티를 두면 `drift.py vm_upgrade vm_fresh` 가 FAIL 한다.

위험(선언으로 다루는 범위 밖이거나 가려지는 것):

- `RENAME COLUMN` 을 열 삭제로 선언하면 옛 열에서 새 열로 옮긴 데이터 복사가 가려진다. 새 열의 값은 `verify.txt` 의 새 열 줄에 보이지만, 옛 값이 옮겨졌는지는 확인되지 않는다. 이름 변경은 사람이 옛 열과 대조한다.
- `ALTER COLUMN TYPE` 으로 값의 표기가 바뀌면(예: `::text` 표현 변화) 그 테이블이 "행·값 변경"으로 잡힌다. 이것은 열 삭제가 아니어서 선언으로 면제할 수 없다. 범위 밖이다.
- `DROP ... CASCADE` 는 뷰·함수 같은 의존 객체를 함께 지울 수 있다. `drift.py` 는 뷰·함수를 보지 않으므로 그 손실은 잡히지 않는다.
- 선언은 쌓인다. 적용이 끝난 migration 의 선언은 비활성으로 남고 개수만 INFO 에 나온다. 지우는 것은 선택이다.
- 선언한 migration 을 코드에서 지우면 오타 가드가 계속 FAIL 한다. 의도한 동작이다.

이 기능은 macOS 에서만 확인했다(로컬 brew PostgreSQL 17, 선언하지 않은 삭제, 일부만 선언, migration 이름 오타, 이미 적용된 migration 이름, 지우지 않은 것을 선언, 엔티티를 고치지 않음의 6가지 FAIL 과 두 가지 PASS 회귀. 형식 오류·중복 선언, 열만 선언했는데 테이블이 통째로 사라진 경우, 이전 상태에 없는 대상을 선언한 경우, 실행된 migration 없이 사라진 경우, 뷰를 빼는 거르기의 분기는 실행해 보지 않았다). CI(Linux)에서 삭제 경로는 아직 돌려 보지 않았다. `public` 스키마만 본다. 다른 스키마로 옮긴(`SET SCHEMA`) 테이블은 삭제로 잡힌다. 뷰는 검사 대상이 아니다.

## CI

- 워크플로: `.github/workflows/upgrade-check.yml`, 이름 **Upgrade check**.
- 실행: `pull_request` 전부, `push` 는 `main`·`develop`. 워크플로에 경로 필터는 없고, 작업 안에서 비교한다. `backend-api` 의 `*.spec.ts` 가 아닌 파일, 이 skill, 이 워크플로가 바뀌지 않았으면 건너뛰며 작업은 성공으로 끝난다.
- 기준: `pull_request` 는 병합 커밋의 첫 부모(`HEAD^1`), `push` 는 `github.event.before`. 새 브랜치 push(`before` 가 0)는 건너뛴다.
- 러너 `ubuntu-24.04`, 제한 20분. PostgreSQL 17 은 PGDG 저장소에서 설치하고 메인 클러스터는 만들지 않는다. 스크립트가 임시 클러스터를 따로 띄운다.
- 증거: 작업 아티팩트 **`upgrade-check-evidence`**(보관 7일). 안에 `upgrade/` 디렉터리가 통째로 들어 있다. 실패했으면 `FAIL:` 줄과 `upgrade/` 의 로그를 본다.

**알려진 한계**: 선언되지 않은 테이블·열 삭제는 FAIL 하고, 선언된 삭제는 허용 목록(`expected-drops.txt`)으로 통과한다. 허용된 삭제가 데이터를 잃는지는 자동으로 판정하지 않는다. 행 수만 적으니 사람이 판단한다. 이 증명 범위는 **기준 커밋의 `migrate-prod` 로 만든 DB** 이며, 실제 운영 DB 의 migration 이력과 데이터는 아니다. 업그레이드 대상은 vm_dev 의 템플릿 복사라서, pg_restore 로 만든 DB 에 migration 을 올리는 경로와 복원본의 스키마 충실도는 확인하지 않는다(복원본은 데이터 체크섬만 비교한다).

## Evidence

`$VM_EVIDENCE_DIR/upgrade/` 에 남는다: `result.json`, `drops.txt`, `allowed-drops.json`, `kept-columns.json`, `dev-kept-sums.json`, `verify.txt`, `drift-upgrade-vs-fresh.txt`, `drift-dev-vs-fresh.txt`(참고), `drift-mutation-control.txt`, `seed-newseed.json`, `seed_fk-newseed.json`, `dev-sums.json`·`dev-columns.json`(복원 확인용)·`upgraded-sums.json`·`upgraded-sums-again.json`, `seed.json`, `seed_fk.json`, 각 단계의 `migrate-*.log`, `mutation-control-ddl.log`, `dev.dump`.

`result.json` 은 문자열만 있는 평면 객체다. 키: `devCheckout`, `stackCheckout`(두 HEAD), `postgres`, `devTables`, `upgradedTables`, `freshTables`, `migrationsBefore`, `migrationsAfter`, `newMigrations`, `allowedDrops`(선언된 drop, 없으면 빈 문자열), `devVsFreshDiff`(참고용), `mutationControl`(3 이어야 함), `result`.

- 결과를 적을 때 **두 체크아웃의 HEAD**, postgres migration 개수(이전 → 이후), 테이블 수(이전 → 이후), 새 테이블 이름, 변이 대조 값(3)을 함께 적는다.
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
- **비교의 한계**: 시드는 NOT NULL 이고 기본값 없는 열만 채우므로, nullable 열의 값을 변환하는 migration 은 검증되지 않는다. 선언되지 않은 테이블·열 삭제는 `drops.py` 가 체크섬 전에 FAIL 시킨다. 선언된 삭제는 남은 열 기준으로 비교한다. 사라진 테이블 보고(`verify.py`)는 `drops.py` 가 놓칠 때의 안전망이다. `drift.py` 는 열·인덱스·제약만 비교하고 트리거·함수·뷰·시퀀스·확장은 보지 않는다.
- **이 skill 이 증명하지 않는 것**: 실제 운영 데이터 규모와 잠금 시간, 새 제약에 걸리는 기존 이상 데이터, MySQL → PostgreSQL 이관, 동시 접속 중의 업그레이드, 앱을 새 코드로 띄운 뒤의 동작. NOT_RUN 으로 보고한다.

## Helpers

| 파일 | 호출 |
| --- | --- |
| `scripts/upgrade-check.sh` | `upgrade-check.sh [doctor]` (환경변수는 파일 머리 주석) |
| `scripts/seed.py` | `seed.py <db>` 모든 테이블에 2행. **단독 실행은 거부된다**: FK 트리거를 끄고 행을 넣으므로, 접속한 서버의 `data_directory` 가 `upgrade-check.sh` 가 만든 임시 디렉터리(`VM_UPGRADE_SCRATCH`)와 같을 때만 쓴다 |
| `scripts/seed_fk.py` | `seed_fk.py <db>` 외래 키를 실제 부모 행으로, 고아 0. `seed.py` 와 같은 이유로 임시 클러스터에서만 돈다 |
| `scripts/checksum.py` | `checksum.py <db> <columns.json>` 테이블별 행 수·md5 (JSON). 해시는 `row(...)::text` 라 NULL·빈 문자열·열 순서를 구분한다 |
| `scripts/drops.py` | `drops.py <work> <dev_db> <upgraded_db> <expected-drops.txt>` 선언 검사. `kept-columns.json`·`allowed-drops.json` 을 쓴다 |
| `expected-drops.txt` | 의도한 테이블·열 삭제 선언. 형식은 파일 머리 주석 |
| `scripts/verify.py` | `verify.py <work> <db>` |
| `scripts/drift.py` | `drift.py <dbA> <dbB>` 열·인덱스·제약 차이, 마지막 줄 `TOTAL_DIFF <n>` |
| `scripts/pg.py` | 위 python 도구의 공통 접속(`VM_PG_BIN`, `VM_PG_PORT` 등) |
