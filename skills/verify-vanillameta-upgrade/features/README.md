# 업그레이드 경로 기능 지도

이 디렉터리는 운영자가 기존 PostgreSQL 17 메타데이터 DB 를 새 코드로 올리는 동작을 검증하는 유지 대상 자료다.

## 기준 상태

- `upgrade-check.sh doctor` 가 전부 OK. `DEV_CHECKOUT`(이전 상태)보다 새 코드의 postgres migration 이 많다(예: 5 → 11).
- 각 recipe 는 새 임시 클러스터에서 시작한다. 이전 실행의 DB 를 재사용하지 않는다.
- 시드는 합성 데이터다.

| 기능 | 파일 | 전제 |
| --- | --- | --- |
| 기존 DB 업그레이드 | [upgrade-existing-db.md](upgrade-existing-db.md) | 기준 상태 |
| 빈 DB 부트스트랩 | [bootstrap-empty-db.md](bootstrap-empty-db.md) | 기준 상태 |

이 지도가 확인하지 않는 것: 실제 운영 데이터 규모·잠금 시간, 기존 이상 데이터, MySQL → PostgreSQL 이관, 롤백(`down()` 이 던진다), 새 코드로 앱을 띄운 뒤의 동작. NOT_RUN 으로 보고한다.
