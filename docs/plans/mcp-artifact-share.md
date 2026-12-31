# MCP로 AI 아티팩트 공유·확인·댓글 — 설계

상태: 구현 중 (2026-12-17). 앞선 설계: [팀 공유](ai-artifact-team-share.md), [대시보드 댓글](dashboard-comments.md), [보고서 댓글](../architecture/artifact-comments-collaboration.md)

## 요구

- 소유자가 AI에게 시켜 내 HTML을 같은 조직 팀원에게 공유한다.
- 팀원은 자기 AI로 공유받은 HTML을 찾아 읽는다.
- 팀원과 소유자가 그 HTML에 댓글과 답글을 남긴다. 화면과 MCP 둘 다 된다.
- 새 댓글은 헤더의 종 알림에 뜬다.
- 범위 밖: 외부 공개 링크, 스크립트가 도는 HTML, 화면에서 HTML 편집, MCP로 회수, 본문 일부를 가리키는 댓글, 수정 제안.

모든 종류(html, document, sheet, chart, slides)가 같은 길을 쓴다.

## 권한

불변식: **새 도구는 모두 새 scope를 하나 이상 요구한다.** 이미 승인된 연결은 배포 뒤에도 도구 목록이 그대로다. 지금 있는 12개 scope로 만든 서버의 도구 목록이 바뀌지 않는지 테스트로 고정한다.

| scope | kind | capability | 도구 |
|---|---|---|---|
| `artifacts:read-shared` (새) | read | read | `vm_list_shared_artifacts`, `vm_get_shared_artifact` |
| `artifacts:read-shared` + `comments:read` | | read | `vm_list_artifact_comments` |
| `artifacts:read-shared` + `comments:write` | | comment | `vm_add_artifact_comment`, `vm_reply_artifact_comment` |
| `artifacts:share` (새) | write | share | `vm_list_artifact_shares`, `vm_share_artifact` |

- 내 아티팩트의 댓글도 `artifacts:read-shared`가 있어야 읽는다. `artifacts:read` + `comments:read`만으로 열면 기존 연결이 넓어진다.
- `artifacts:share`는 승인 화면에서 기본 해제이고 보고서 공유처럼 경고를 붙인다.
- 운영자가 클라이언트 설정에 새 scope를 넣으면 설정 fingerprint가 바뀌어 **기존 연결이 모두 끊긴다**(지금 규칙과 같다). 운영 문서와 결과 보고에 적는다.

## MCP 도구

- `vm_list_artifacts`, `vm_get_artifact`는 본인 전용 그대로 둔다. 공유받은 것은 다른 도구라서 AI가 남의 글과 내 글을 섞지 않는다.
- 새 도구는 보고서 도구와 같은 `{error: {code, ...}}` 오류를 쓴다(`structured`).
- 공유받은 목록·본문은 소유자 이름을 함께 준다. 열 수 없는 것은 없는 것과 같은 `NOT_FOUND`다.
- 조직 확인: 아티팩트의 `organizationId`가 연결의 조직과 같아야 한다.
- 제목·본문·댓글은 남이 쓴 글이라는 안내(untrusted)를 도구 설명에 붙인다.
- 남의 HTML은 MCP 화면으로 그리지 않는다(`TOOL_SCREENS`의 `later`). 본문과 함께 브라우저 주소를 준다.

`vm_share_artifact {id, recipientUserIds(1~5), expectedRevision, confirmShare: true}`
- 받는 사람은 로그인 ID다. 후보는 `vm_list_artifact_shares {id, query}`가 준다.
- 한 트랜잭션에서 모두 공유하거나 하나도 공유하지 않는다. 이미 공유된 사람은 그대로다. 그래서 `requestId`가 필요 없다.
- 공유는 늘 최신 내용을 보여 준다. 사용자가 확인한 버전이 최신인지 `expectedRevision`으로 확인하고, 이후 수정도 받는 사람에게 보인다고 설명에 적는다.
- 사내 지표를 읽는 아티팩트면 받는 사람마다 숫자를 볼 수 있는지 `metrics`(`all`, `partly`, `none`, `unchecked`)로 답한다. `vm_list_artifact_shares`도 같다.

쓰기는 `auth.runAuthorized` 안에서 등급을 확인하고 같은 manager로 실행한다(지금 아티팩트 쓰기와 같은 길). 서비스는 `manager`를 받으면 새 트랜잭션을 열지 않는다.

## 댓글

새 테이블과 migration은 없다. `artifact_comment_*`에 새 종류를 넣는다.

| 칸 | 값 |
|---|---|
| `artifactKind` | `ai_artifact` |
| `artifactId` | 아티팩트 UUID |
| `version` | 댓글을 남긴 때의 revision |
| `anchorKind` | `whole`만. 예전 버전은 소유자만 볼 수 있어, 인용을 저장하면 지운 내용이 샌다 |
| `visibility` | `participants` |
| 영수증 `organizationKey` | 아티팩트의 `organizationId` |
| 영수증 `operation` | `artifact.thread.create`, `artifact.comment.reply`, `artifact.thread.status` |

**댓글을 열 수 있는 사람(한 곳에만 둔다):** 지우지 않은 아티팩트이고, 그 아티팩트 조직의 활성 구성원인 소유자이거나 지금 열린 공유를 가진 사람. HTTP, MCP, 알림 목록, 알림 개수가 모두 이 판정을 쓴다. 다른 조직으로 옮긴 소유자는 자기 본문은 계속 열지만 옛 동료의 댓글은 못 본다(보고서와 같다).

**그 가운데 어느 스레드가 보이나:** 소유자가 «공유받은 모두가 함께 보기»를 골랐다(2026-12-17). 모든 스레드는 `visibility = participants`이고, 댓글을 열 수 있는 사람은 모든 스레드를 본다. 소유자도 스레드를 시작할 수 있고, 공유받은 사람끼리 이름이 보인다. 화면과 도구 설명에 이것을 적는다.

- 해결·다시 열기: 소유자와 스레드를 시작한 사람. 화면에서만 한다.
- 새 스레드는 본 revision을 보낸다. 그 사이 수정됐으면 `REVISION_CONFLICT`.
- 한도는 보고서·대시보드와 같은 `COMMENT_LIMITS`.
- 같은 시각 쓰기 충돌(`isCommentConflict`)은 `runAuthorized` 바깥에서 재시도할 수 있는 `CONFLICT`로 바꾼다.
- 잠금 순서: (MCP 공유) grant·계정, (MCP 댓글) grant → 아티팩트 행 `FOR UPDATE`(삭제되지 않은 것) → 공유 확인 → 영수증 → 쓰기. 공유·회수·삭제도 같은 행을 잡으므로 차례대로 된다.

HTTP: `GET/POST /v1/ai-artifacts/:id/comments`, `POST .../:threadId/replies`, `POST .../:threadId/status`. 쓰기는 `ROUTE_CAPABILITIES`의 `comment`.

## 알림

대시보드에는 알림이 없어서 본보기는 보고서뿐이고, 그 코드는 보고서 공유 테이블에 묶여 있다.

- 쓰기: 그 순간 열린 공유를 가진 사람과 소유자에게만 쓴다. 본인 행동은 빼되 본인의 AI가 한 일은 알린다(보고서와 같다).
- 읽기: 열 수 있는지와 스레드가 보이는지 다시 확인하고, 받은 사람의 알림은 `notification.createdAt >= share.createdAt`일 때만 보인다. 회수하거나 중지됐다가 다시 공유돼도 옛 알림이 돌아오지 않는다. 그래서 회수 때 알림을 지울 필요가 없고 `relationVersion`은 비운다.
- 이를 위해 중지된 공유를 다시 공유하면 `share.createdAt`을 새로 쓴다.
- 다시 공유받은 사람에게는 자기 옛 스레드와 그동안 달린 답글이 다시 보인다.
- 종은 1분마다 개수를 묻는다. 아티팩트는 한 질의로 본문 없이 읽고 스레드도 한 번에 읽는다.
- 응답: `reportId`를 `artifactKind`(`report` | `ai_artifact`)와 `artifactId`로 바꾸고 화면 schema와 이동 주소를 함께 바꾼다. 웹과 API는 같이 배포된다. 배포 전에 열어 둔 탭은 새로고침 전까지 알림 목록을 못 읽는다.

## 정리

- 아티팩트 삭제와 계정 삭제는 그 아티팩트의 스레드·댓글·영수증·알림을 같은 트랜잭션에서 지운다. `deleteDashboardComments`의 SQL을 종류를 받는 함수로 일반화해 같이 쓴다.
- 댓글은 아티팩트 행을 지우거나 고친 **뒤에** 지운다. 먼저 행을 잡은 댓글 쓰기가 끝난 다음 함께 정리된다. 계정 삭제는 id 묶음(500개씩)으로 지운다.
- 계정 삭제는 그 사람이 받은 `ai_artifact` 알림도 지운다. 남의 아티팩트에 남긴 댓글은 보고서처럼 남고 작성자는 «알 수 없는 사용자»가 된다.
- 회수된 사람의 스레드는 소유자에게 계속 보인다.

## 화면

- 상세(`/ai-artifacts/:id`) 본문 아래 «댓글» 영역. 소유자와 받은 사람이 같은 영역을 쓴다. `CommentThreadItem`, `CommentComposer`를 다시 쓰고 조회는 react-query로 한다(새 `useEffect` 없음).
- 예전 버전에 남긴 댓글에는 «버전 N에 남긴 댓글»을 붙인다.
- 알림을 누르면 `?thread=`로 그 스레드를 표시한다.
- 새로 고치는 동안 본문과 입력 중인 댓글을 지우지 않는다. 처음 읽을 때만 로딩을 보인다.
- 연결 승인 화면에 새 scope 2개의 이름과 공유 경고(ko/en). `comments:read`·`comments:write`의 이름에도 아티팩트를 넣고, `artifacts:read-shared`는 내 아티팩트의 댓글도 포함한다고 적는다.

## 크기

API 본문 한도 100kb에서는 약 95KB가 넘는 HTML을 올릴 수 없었다(2026-12-17 실측). 소유자가 «이번에 늘리기»를 골라 `/v1/mcp`만 1MB로 늘렸고, 저장 한도 200,000자까지 올라간다. MCP 결과 한도 256KiB는 그대로라 그보다 큰 것은 AI가 읽지 못하고 화면에서 연다.

## 확인

- 서비스 테스트(SQLite)와 PostgreSQL 테스트: 공유·댓글·알림 읽기 규칙, 회수·삭제·계정 삭제 뒤 남는 행, 회수와 댓글 쓰기의 경합.
- 도구 목록 테스트: 기존 12개 scope는 그대로, 새 scope마다 늘어나는 도구.
- Docker 스택에서 실제 MCP 클라이언트와 계정 2개: 만들기 → 공유 → 상대 AI가 읽기 → 댓글 → 소유자가 읽고 답글 → 알림 → 회수 → 거절.
- 화면 1440/768/390.
