# AI 아티팩트 버전 기록 — 설계

상태: 구현 완료, 병합 대기 (2026-12-08, 기준 develop 0b05cec5)

## 요구
- 수정할 때마다 이전 내용이 남는다.
- 화면에서 이전 버전을 열어 본다.
- 아티팩트를 삭제하면 이전 버전도 지워진다.
- 기존 데이터가 업그레이드 뒤에도 그대로 열린다.
- 공유받은 사람에게 보이는 범위가 팀 공유 규칙과 맞는다.
- 범위 밖: 이전 버전으로 되돌리기, 버전 비교, MCP 도구의 버전 조회.

## 데이터
새 테이블 `ai_artifact_version` 하나. `ai_artifact`는 바꾸지 않는다.

| 컬럼 | 형 | 비고 |
|---|---|---|
| artifactId | varchar(36) | PK |
| revision | int | PK |
| title | varchar(200) | |
| content | text | `ai_artifact.content`와 같은 `simple-json` |
| savedAt | varchar(32) | 그 버전이 저장된 때(덮어쓰기 전 `updatedAt`) |

- 최신 버전은 `ai_artifact`에만 있고, 이 테이블에는 **덮어쓴 이전 버전만** 있다. 그래서 기존 행의 backfill이 없다.
- 업그레이드 전에 덮어쓴 내용은 이미 없으므로 복구하지 않는다. 지금 내용은 다음 수정 때 이전 버전이 된다.
- `kind`는 만든 뒤 바뀌지 않아 저장하지 않는다.
- 아티팩트마다 **최근 100개**를 보관한다(2026-12-08 윤도선 선택). 넘으면 가장 오래된 것부터 지우고, 화면에 그렇게 적는다. 한 번 수정은 요청 한도(100KB) 안이므로 아티팩트당 약 10MB가 상한이다.
- PostgreSQL migration `1793630000000-add-ai-artifact-version`.

검토한 다른 모양: 최신까지 모든 버전을 이 테이블에 두기. 최신 내용의 주인이 두 곳이 되고 기존 행 backfill이 필요해 버렸다.

## 쓰기
내용을 바꾸는 곳은 `AiArtifactsService.update` 하나다(MCP `vm_update_artifact`. 화면은 편집하지 않는다).
- 지금의 조건부 UPDATE(`revision = expectedRevision`)가 한 행을 바꾼 뒤에만, 읽어 둔 이전 제목·내용을 넣는다.
- 같은 트랜잭션에서 100개를 넘긴 오래된 행을 지운다.
- 이 쓰기들은 한 트랜잭션이다. manager 없이 부르면 `delete`처럼 스스로 연다.

## 삭제
- `AiArtifactsService.delete`: 공유 행과 같은 manager로 버전 행을 지운다.
- `UserService.deleteUser`: 아티팩트 id를 모은 뒤 **아티팩트 행을 먼저** 지우고, 공유·버전 행을 id 묶음(500)으로 지운다. 이 순서라야 겹친 수정이 지운 뒤에 버전을 남기지 못한다.

## API (`/v1/ai-artifacts`)
| 요청 | 응답 |
|---|---|
| `GET /:id/versions` | `{ items: [{revision, title, savedAt}], limit: 100 }` 최신순. 내용은 싣지 않는다 |
| `GET /:id/versions/:revision` | `{ revision, title, kind, content, savedAt }` |

- route capability는 read.
- 접근 규칙은 `AiArtifactSharingService`의 것을 그대로 쓰고 다시 적지 않는다.
- 권한 없는 대상, 없는 버전(현재 revision 포함), 삭제된 아티팩트는 404.

## 누가 보는가
**소유자만**(2026-12-08 윤도선 선택). 이전 버전에는 공유 전에 지운 내용이 남아 있을 수 있다. 받은 사람은 지금처럼 최신 내용만 본다. 조직 관리자는 지금처럼 공유 목록만 보고 남의 내용은 열지 못한다.

## 화면 (`/ai-artifacts/:id`)
- 소유자에게 «버전 기록» 영역. 이전 버전이 없으면 없다고 적는다.
- 버전을 고르면 기존 `Body`로 그린다(HTML의 CSP meta가 이전 버전에도 적용된다). «이전 버전을 보는 중»과 «최신 보기»를 보인다.
- 삭제와 공유는 계속 최신 버전(아티팩트 자체)에 대한 것이다.

## 확인
- 서비스 단위 테스트(SQLite): 수정마다 이전 버전, 거절된 수정은 남기지 않음, 삭제·계정 삭제, 접근 규칙.
- PostgreSQL: migration, 수정과 삭제의 경합(CI `postgres-integration`).
- 업그레이드: 0b05cec5에서 만든 아티팩트가 새 코드에서 열리고 수정하면 버전이 생긴다. `upgrade-check`가 아티팩트를 심지 않으면 따로 확인한다.
- Docker 스택: MCP `vm_update_artifact`로 버전을 만들고 화면에서 연다.
