# AI 아티팩트 팀 공유와 화면 관리 — 설계

상태: 구현 완료, 병합 대기 (2026-12-08, 기준 develop 2b8bfc85)

## 요구
- editor 이상인 소유자가 같은 조직의 팀원에게 공유하고, 팀원은 화면에서 연다.
- 소유자와 관리자가 회수하면 바로 열리지 않는다.
- 소유자가 화면에서 삭제한다.
- 공유받은 사람은 고치거나 지울 수 없다(서버에서 거절).
- 범위 밖: 외부 공개 링크, 버전 기록(별도), 화면에서 내용 편집, MCP 도구의 공유받은 항목 노출(지금처럼 본인 것만).

## 데이터
새 테이블 `ai_artifact_share` — 행이 있으면 공유, 회수는 행 삭제.

| 컬럼 | 형 | 비고 |
|---|---|---|
| artifactId | varchar(36) | PK |
| recipientId | int | PK, 인덱스 |
| ownerAuthVersion | int | 공유한 때의 `user.authVersion` |
| recipientAuthVersion | int | 〃 |
| createdAt | varchar(32) | |

PostgreSQL migration `1793620000000-add-ai-artifact-share` 하나. 기존 테이블은 바꾸지 않는다. 운영 부팅이 엔터티에서 스키마를 만들므로 인덱스 이름은 migration과 엔터티가 같아야 한다.

조직은 행에 따로 두지 않고 `ai_artifact.organizationId`를 쓴다(만든 뒤 바뀌지 않는다).

## 읽기 규칙 (한 곳에만 둔다)
삭제되지 않은 아티팩트이고, 소유자 본인이거나 다음이 모두 참인 공유 행이 있다.
- 받는 사람: active, 아티팩트 조직의 구성원(`membership.organizationId` 일치 그리고 `isMemberRole(role)`), authVersion = recipientAuthVersion
- 소유자: active, 아티팩트 조직의 구성원(같은 판정), authVersion = ownerAuthVersion

`authVersion`은 비활성화·부서 이동·퇴사 때만 오른다. 그때 공유는 «중지» 상태가 되고 소유자가 다시 공유해야 열린다. 보고서 공유(`report-sharing.service.ts`)와 같은 방식이다.

## API (`/v1/ai-artifacts`)
| 요청 | 누가 | route capability |
|---|---|---|
| `GET /` | 본인 것(지금과 동일) | read |
| `GET /shared` | 공유받은 것 + 소유자 이름 | read |
| `GET /admin/shares` | 조직 관리자: 조직 안 공유 목록 | read + 서비스에서 admin 확인 |
| `GET /:id` | 소유자 또는 읽기 규칙을 통과한 사람. `ownership`, `ownerName`, `canShare`, `canDelete` 추가 | read |
| `GET /:id/shares` | 소유자: 받는 사람과 상태(active/suspended) | read |
| `GET /:id/peers?q&afterId` | 소유자: 같은 조직 구성원 검색(보고서 peers와 같은 형태) | read |
| `POST /:id/shares {recipientId}` | 소유자, 아티팩트 조직의 구성원. 다시 보내면 authVersion 갱신. 아티팩트당 50명 | share (editor·admin) |
| `DELETE /:id/shares/:recipientId` | 소유자 또는 아티팩트 조직의 `admin` | service |
| `DELETE /:id?revision=N` | 소유자. 공유 행도 함께 삭제 | write (MCP 삭제와 같은 등급) |

- `/shared`, `/admin/shares` 핸들러는 모든 `:id` 핸들러보다 먼저 선언하고 controller 테스트로 확인한다.
- 권한 없는 대상은 404(존재를 알리지 않는다). 받는 사람의 삭제·공유 시도도 404(viewer 등급의 POST는 guard가 먼저 403).
- 공유 행 삭제는 `AiArtifactsService.delete` 안에서 같은 manager로 한다(MCP 삭제도 같은 길). 공유 목록 두 곳은 삭제되지 않은 아티팩트만 join한다.
- 50명 한도는 «중지» 행까지 센다(회수하면 행이 지워진다).
- 공유·회수는 아티팩트 행을 `FOR UPDATE`로 잡고 한다(SQLite 제외). 한도, 같은 사람 중복, 삭제와의 경합이 여기서 정리된다. PostgreSQL 테스트 `ai-artifact-sharing.postgres.spec.ts`는 CI `postgres-integration`에서 돈다.
- `AiArtifactsService.list/get`은 MCP가 쓰므로 본인 전용 그대로 두고, 화면용 읽기는 별도 메서드로 둔다.
- 계정 삭제(`UserService.deleteUser`)는 그 사용자가 받은 행과 그 사용자 아티팩트의 행을 지운다(정리 목적. 삭제 가능한 계정은 구성원이 아니라 이미 열리지 않는다). 엔터티를 직접 나열하는 `user.service.spec.ts`(2곳), `account-session-writes.spec.ts`에 새 엔터티를 더한다.
- `ROUTE_CAPABILITIES`에 `AiArtifactsController.share|revokeShare|remove`를 넣고 스냅샷을 갱신한다.

## 화면
- 상세(`/ai-artifacts/:id`): 소유자에게 «공유» 영역(검색·추가·회수)과 «삭제»(확인 후). 받은 사람에게는 «○○ 님이 공유»만.
- 라이브러리 «공유받음»에 받은 AI 아티팩트를 넣는다.
- 조직 화면의 관리자 영역에 «AI 아티팩트 공유» 목록과 회수.
- 남이 만든 HTML을 여는 것이 되므로, `srcdoc` 앞에 CSP meta(`default-src 'none'; style-src 'unsafe-inline'; img-src data:`)를 넣어 외부 요청을 막는다. 지금의 iframe `csp` 속성은 브라우저가 지키는지 확인되지 않았다.

## 확인
- 서비스 단위 테스트(SQLite): 위 읽기 규칙의 조건 하나하나, 회수·삭제·계정 삭제.
- PostgreSQL migration·업그레이드 검사(CI `upgrade-check`).
- Docker 스택에서 실제 계정 3개(소유자·팀원·관리자)로 API와 화면.
