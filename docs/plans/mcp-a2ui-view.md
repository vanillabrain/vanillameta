# MCP 화면(A2UI · MCP Apps) — 설계

상태: 첫 조각(`vm_get_artifact`) 병합됨(PR 534). 두 번째 조각(`vm_list_artifacts`) 구현, 병합 대기 (2026-12-09, 기준 develop 48ba6e68)

## 목표
MCP 클라이언트가 그릴 수 있으면, `vm_get_artifact`가 읽은 내 아티팩트를 화면으로도 보여 준다. 모델이 읽는 도구 결과(`content`)는 누구에게나 지금과 같다.

## 범위
- 도구는 `vm_get_artifact` 하나, 보여 주기만 한다(화면에서 오는 조작 없음).
- `document`는 본문을 그린다. `html`·`sheet`·`chart`는 제목과 «VanillaMeta에서 열어 보세요»만 둔다. `content.html`은 어느 갈래에도 들어가지 않는다.
- 범위 밖: 다른 도구, 표·차트 카탈로그, 화면 조작, MCP 2026-07-28.

## 두 갈래
화면은 순수 함수 하나(`backend-api/src/mcp-oauth/a2ui/screen.ts`)가 도구 결과에서 만든다.

| 클라이언트 | 서버가 하는 일 | 화면을 만드는 곳 |
|---|---|---|
| 요청에서 A2UI를 알림 | 성공 결과에 `_meta["org.a2ui/ui"]`를 더함 | 서버 |
| MCP Apps 앱 | 도구 정의에 `_meta.ui.resourceUri`, `ui://` 리소스 하나 | 화면 안(브라우저) |
| 둘 다 아님 | 도구 결과는 그대로 | 없음 |

- 화면 메시지는 `deleteSurface` 뒤 `createSurface`다. 같은 아티팩트를 다시 읽으면 `createSurface`만으로는 렌더러가 «이미 있음» 오류를 낸다.
- A2UI 선언: 요청의 `rendererCapabilities`(extensions 다음 `_meta.a2ui` 순서로 처음 비어 있지 않은 것)가 있으면 그 `"1.0"` 목록에 기본 카탈로그가 있을 때만, 없으면 `extensions["org.a2ui/ui"]` 항목이 있을 때만. 이 서버는 무상태라 `initialize`의 선언은 보지 못한다.
- 화면 생성은 결과를 만든 뒤 따로 한다. 실패하거나 `_meta`가 도구 결과 한도(256KiB)를 넘으면 화면만 빼고 성공 결과를 그대로 준다.

### 알리지 않은 클라이언트에게 달라지는 것
`artifacts:read` 연결이면 누구에게나 `initialize`의 `resources` 기능, `vm_get_artifact`의 `_meta`, `resources/list`의 항목 하나가 보인다. MCP Apps 지원 여부는 호출 때 알 수 없다. `tools/call` 결과는 바이트까지 같다.

## 안전
- A2UI 갈래는 남의 렌더러가 그린다. 사용자 글에 U+200B를 넣어 이미지·링크 문법·참조 정의·HTML 태그를 끊는다. 보장은 **이미지, HTML, 사용자 조작 없는 원격 요청이 없다**까지다. 맨 주소를 자동으로 링크로 만드는 렌더러에서는 눌러야 열리는 링크가 생길 수 있고, 주소 뒤의 글까지 링크에 들어갈 수 있다.
- 우리 화면은 글을 바꾸지 않는다. markdown 처리에서 HTML·이미지·링크를 끄고, 파일 안의 CSP로 외부 요청을 막는다. 호스트의 CSP에 기대지 않는다.
- 새 권한 경로가 없다. 리소스는 데이터가 없는 고정 파일이고, 데이터는 지금의 `tools/call` 검사를 그대로 거친다.

## 화면 파일
- 소스와 의존성은 `backend-api/mcp-view/`(별도 package.json·lock). 백엔드의 의존성 트리는 바뀌지 않는다.
- 결과물 `backend-api/dist/mcp-view/artifact.html` 한 파일. 커밋하지 않고 이미지 빌드 때 만든다(`Dockerfile.prod`는 파일이 없으면 빌드 실패).
- 파일이 없는 로컬 빌드에서는 경고를 남기고 MCP Apps 갈래만 끈다.
- 크기는 약 1.3MB다. 대부분 A2UI 기본 카탈로그와 그 의존성이며 줄이는 일은 이 조각 밖이다.
- 호스트가 호출을 취소하거나 연결하지 못하면 «결과를 표시할 수 없습니다.»를 보인다.

## 확인
- jest: 화면 함수, 서버(알리지 않은 결과 동일, 선언·카탈로그 불일치·오류, 리소스, 권한 없는 연결).
- `mcp-view`의 `node --test`: 실제 A2UI 처리기에 두 번 넣기, 적대 markdown을 markdown-it·marked·micromark-gfm에 넣기. CI backend job에서 빌드와 함께 돌린다.
- 실제 브라우저: 우리 시험 호스트에서 CSP 없는 대조 페이지까지 외부 요청 0.
- `Dockerfile.prod` 이미지에서 `resources/read`.
- 확인하지 못하는 것: 제3자 MCP Apps 호스트, A2UI를 직접 그리는 상용 클라이언트.

## 두 번째 조각: `vm_list_artifacts`
- 목록 화면은 surface `vm-artifacts` 하나다. 머리글 «최근 아티팩트 N개» 아래에 항목마다 제목, 그리고 종류·리비전·갱신 시각을 작은 글씨로 둔다. 비어 있으면 «아직 아티팩트가 없습니다.». 도구가 최근 갱신순 50개까지만 주므로 «최근»이라고 쓴다. surface 이름이 고정이라 A2UI 호스트에서 목록을 다시 부르면 앞의 목록 화면이 새 목록으로 바뀐다.
- 항목 하나라도 모양이 어긋나면 목록 전체를 «결과를 표시할 수 없습니다.»로 그린다. 일부만 그리면 빠진 항목을 모른 채 보게 된다.
- A2UI 갈래는 제목에만 폭 없는 공백을 넣는다. 종류·리비전·시각은 서버가 만든 값이다.
- MCP Apps 갈래: 도구마다 주소를 두되(`ui://vanillameta/screen/vm_list_artifacts`) 같은 화면 파일을 준다. 화면은 결과 모양(`items` 배열이 있으면 목록)으로 그릴 화면을 고른다. 파일을 둘로 나누면 1.3MB가 두 번 실린다.
- 화면에서 항목을 눌러 여는 조작은 넣지 않는다(2단계: 읽기 이동).
- 알리지 않은 클라이언트에게 더 보이는 것: `vm_list_artifacts`의 `_meta`, `resources/list`의 항목 하나. `tools/call` 결과는 그대로다.
