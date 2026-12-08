# 빈 DB 부트스트랩

새로 만든 빈 DB 에서 `migrate-prod` 는 entity 목록으로 스키마를 만들고 모든 migration 을 실행된 것으로 기록한다. 그 결과가 업그레이드된 DB 와 같아야 한다.

## Sub-features

- `bootstrap-schema` 빈 DB 에서 스키마가 만들어진다.
- `bootstrap-records` 모든 migration 이 기록된다(다음 실행이 재실행하지 않도록).
- `schema-equal` 업그레이드된 DB 와 열·인덱스·제약이 같다(`TOTAL_DIFF 0`).
- `mutation-control` drift 도구가 열·인덱스·제약 변이를 하나씩 잡는다(각 1, 합계 3). 이것이 drift 비교 자체의 음성 대조다.
- `new-schema-seedable` 새 스키마의 빈 복제 DB 를 `seed.py`·`seed_fk.py` 가 채운다. 못 채우면 다음 PR 의 시드가 깨진다.

## How to get to it (user POV)

- 새 환경에서 처음 `migrate-prod` 를 실행한다. 또는 새 migration 을 추가했는데 entity 목록(`data-source.ts`)에 새 entity 를 안 넣으면 부트스트랩 쪽이 업그레이드와 달라진다.

## Driving it with upgrade-check.sh

Preconditions: 기준 상태.

- **Run.** `upgrade-check.sh`(업그레이드 지도와 같은 실행).
- **bootstrap-schema, bootstrap-records.** `migrate-fresh.log` 의 마지막 줄이 `{"mode":"bootstrapped","recordedMigrations":N}` 이고, 스크립트가 N 이 업그레이드 DB 의 migration 수(`migrationsAfter`)와 같은지 확인한다. `result.json` 의 `freshTables` 는 `upgradedTables` 와 같아야 한다. 2026-12-06 실행은 `devTables` 107 → `upgradedTables`·`freshTables` 114 였다. `verify.txt` 의 기존 행 비교는 `migrations` 테이블을 빼서 106 이다.
- **schema-equal.** `drift-upgrade-vs-fresh.txt` 마지막 줄 `TOTAL_DIFF 0` 과 세 종류(`column`, `index`, `constraint`) 모두 차이 0. 이 비교는 `public` 의 열 속성·인덱스·제약만 본다(트리거·함수·뷰·시퀀스·확장은 보지 않으므로 "DB 전체 동등"이 아니다).
- **mutation-control.** `drift-mutation-control.txt` 의 `## column`, `## index`, `## constraint` 줄이 각각 `차이 1개`, 마지막 줄 `TOTAL_DIFF 3`. `result.json` 의 `mutationControl` 은 `3`. 이 값이 3 이 아니면 스크립트가 FAIL 한다.
- **new-schema-seedable.** `seed-newseed.json` 과 `seed_fk-newseed.json` 이 있고 스크립트가 FAIL 없이 지나갔다. 실패하면 메시지가 "다음 PR 의 시드가 깨진다"로 시작한다.
- **drift 참고값.** `drift-dev-vs-fresh.txt` 의 `TOTAL_DIFF` 는 이전 상태와 부트스트랩의 차이다(2026-12-06 실행: 133). 실패 조건이 아니며 `result.json` 의 `devVsFreshDiff` 에 적힌다. 이 값이 0 이라도 실패하지 않는다. 비교 도구의 검사는 변이 대조가 맡는다.
- **Proof.** 두 drift 파일, `drift-mutation-control.txt`, `seed-newseed.json` 과 `result.json`.

## Gotchas

- `mcp-oauth.entities.ts` 처럼 `*.entity` glob 에 걸리지 않는 entity 파일을 새로 만들면 `data-source.ts` 의 entity 목록에 명시해야 한다. 빼먹으면 이 지도의 `schema-equal` 이 실패한다(업그레이드 DB 에는 migration 이 만들고 부트스트랩에는 없다).
- 원시 SQL 의 camelCase 식별자는 PostgreSQL 에서 소문자로 접힌다. migration SQL 에서 반드시 따옴표로 감싼다. 안 그러면 업그레이드와 부트스트랩의 열 이름이 달라 drift 가 잡힌다.
