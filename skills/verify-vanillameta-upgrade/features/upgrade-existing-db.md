# 기존 DB 업그레이드

이전 버전으로 운영 중인 DB 에 새 코드의 `migrate-prod` 를 실행하면 아직 안 돈 migration 만 실행되고, **원래 있던 열의** 기존 행·값은 그대로다(합성 시드 기준). 실제 운영 데이터 규모·이상 데이터는 이 지도가 다루지 않는다.

## Sub-features

- `migrate-new-only` 새 migration 이 있으면 기록이 늘고 새 것만 실행된다. 없으면(0개) 실행도 0 이다.
- `rows-preserved` 원래 열 기준으로 모든 기존 테이블의 행·값이 같다.
- `no-table-lost` 사라진 테이블이 없다.
- `new-tables` 새 테이블이 의도한 것뿐이다.
- `new-column-backfill` 새 열이 기존 행에서 기대한 값(기본값 또는 NULL)을 갖는다.
- `rerun-idempotent` 같은 `migrate-prod` 를 다시 돌리면 `ranMigrations:0` 이고, **원래 열 체크섬과 migration 개수**가 불변이다. 새 테이블·새 열 값과 drift 는 재실행에서 다시 검사하지 않는다.

## How to get to it (user POV)

- 운영자가 새 버전을 배포하기 전 `NODE_ENV=prod`, DB 접속 환경변수와 함께 `migrate-prod` 를 실행한다(`backend-api` 에서 `ts-node` 로 `src/database/migrate-prod.ts`).

## Driving it with upgrade-check.sh

Preconditions: 기준 상태.

- **Run.** `skills/verify-vanillameta-upgrade/scripts/upgrade-check.sh`. 종료 코드 0 과 `PASS: 업그레이드 경로 통과`.
- **migrate-new-only.** 새 migration 이 있으면 스크립트 출력 `OK 기록된 마이그레이션 A → B, 새로 실행 N개`. 스크립트가 `N = B − A`(`migrate-stack.log` 마지막 줄의 `ranMigrations`)를 확인하고, 어긋나면 FAIL 이다. 새 migration 이 0개면 `INFO 새 migration 0개: 엔티티와 migration 일치만 확인` 이 나오고, 그 경우 증명하는 것은 스키마 일치(부트스트랩 drift 0)뿐이다. 두 HEAD 가 같고 미커밋 변경도 없으면 스크립트가 그 실행 자체를 FAIL 한다. 이름이 바뀐 옛 migration 이 다시 도는 경우는 이 등식이 아니라 [빈 DB 부트스트랩](bootstrap-empty-db.md)의 기록 수 비교가 잡는다. 2026-12-06 실행은 이전 상태 `939ce223`(#508 직전 develop)에서 새 코드 `3f31054c` 로 **5 → 11·N=6** 이었다.
- **rows-preserved, no-table-lost.** `verify.txt` 첫 두 줄: `...행·값이 달라진 테이블: 없음`, `사라진 테이블: 없음`.
- **new-tables.** `verify.txt` 의 `새 테이블 N개: [...]` 가 그 사이 migration 이 추가한 것과 같다. 2026-12-06 실행(5 → 11)에서는 7개였다: `artifact_comment`, `artifact_comment_notification`, `artifact_comment_receipt`, `artifact_comment_thread`, `artifact_suggestion`, `dashboard_revision`, `mcp_oauth_refresh`. `verify.py` 는 이 목록을 **출력만** 하므로 사람이 대조한다(실패 처리하는 것은 행·값 변경과 테이블 유실뿐이다).
- **new-column-backfill.** `verify.txt` 의 `기존 테이블의 새 열 N개` 와 그 아래 `새 열 table.column: 행 2개, 값 ...` 줄. 기본값이 있는 열은 그 값(`값 ["0"]` 등), 널 허용 열은 `값 (전부 NULL)`, 빈 문자열은 `""` 로 따로 보인다. `행 0개` 라면 시드가 그 테이블에 못 넣은 것이라 그 열은 검증하지 못한 것이다. 값이 의도한 것인지는 사람이 migration 과 대조한다.
- **rerun-idempotent.** 스크립트의 마지막 단계 `OK 두 번째 실행에서 체크섬·마이그레이션 수 불변`.
- **Proof.** `upgrade/` 디렉터리 전체. 특히 `result.json`, `verify.txt`, `dev-sums.json` 과 `upgraded-sums.json`.

## Gotchas

- 비교는 **이전 상태의 열만** 대상으로 한다. 새 열이 생겨도 "원래 열 기준 같음"이 성립해야 한다. 열이나 테이블을 지우는 migration 은 `expected-drops.txt` 에 선언해야 통과한다. 선언되지 않으면 `drops.py` 가 FAIL 하고 붙여 넣을 줄을 보인다. 이름 변경(`RENAME`)을 삭제로 선언하면 옛 열의 값이 새 열로 옮겨졌는지는 보이지 않으므로 사람이 옛 열과 대조한다(SKILL.md '선언된 drop' 절).
- 시드 행이 0 인 테이블이 생기면(`seed.json` 의 `failed`) 그 테이블은 검증되지 않은 것이다. 보고서에 이름을 적는다.
- 새 migration 이 데이터 이동(`UPDATE`/백필)을 한다면 합성 시드로는 현실적인 경우를 덮지 못한다. 그 경우를 따로 시드해 이 skill 을 확장한다.
