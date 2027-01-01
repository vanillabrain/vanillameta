# Studio dashboards

## Sub-features
Create from a file, sample or stored source, duplicate and resize blocks, add a saved Pivot, common filter, save, publish, remix.

## How to get to it (user POV)
Create at /studio/new (/dashboard > `대시보드 만들기` > `AI로 만들기`). Edit at /dashboard/<id>/studio.

## Driving it with Playwright
Needs a ready server DuckDB source. Creating on screen needs AI. Without AI, build the dashboard through
the API (all under `/v1`; `/bi` responses are inside `data`):

1. `POST /studio/samples {"sample":"commerce"}` returns `sourceId`. The source is deterministic, and
   asking again returns the same one.
2. `POST /bi/metrics {"sourceId","label":"순매출","aggregation":"SUM","column":"net_amount","unit":"USD","decimalPlaces":2,"numberNotation":"plain"}`.
3. `POST /bi/dashboards {"sourceId","metricId","chart":"number","title"}` makes one block.
4. `GET /bi/dashboards/<id>/editor`, then `POST` the same path with `expectedRevision`, `title` and
   `items`: the block it returned plus
   `{"key":"by-channel","kind":"metric","title","metricId","chart":"bar","dimension":"channel","unit":"USD","decimalPlaces":2,"numberNotation":"plain","width":12,"height":5}`.
   A report needs both blocks, and one `저장` in the Studio screen: this API save does not count for it.

Then drive `/dashboard/<id>/studio`:

- It shows 16,537.01 USD and `2/6 블록`.
- `공통 필터` > `필터 열 추가` `channel` > tick `organic` > `적용` shows 5,954.96 USD.
- `추가할 블록 정의` adds a copy of an existing block (`3/6 블록`). The only new kind of block comes from `저장 Pivot 추가`.
- `저장`, reload, and compare the filter, value and block count. A save with an old revision returns 409.
- `게시·공유` > `링크 공개` > `게시하기` gives `/published/<token>`. It opens signed out with the saved filter,
  and lasts 30 days when no expiry is set, or `PUBLICATION_DEFAULT_DAYS` when the server sets fewer.
- With `내 데이터로 복제 허용`, a signed-in reader makes a private copy: `내 데이터로 복제` > `매출·환불 샘플` >
  `매핑 확인` > `새 비공개 대시보드 만들기`. The reader needs the contributor role or higher; a viewer gets
  `복제가 허용되지 않았거나 …` and no mapping. Do this before the next step.
- After `게시 중지` > `중지 확인`, `GET /v1/studio/publications/<token>` returns 410, the page says the
  publication stopped, and the copy still opens.

## Gotchas
An organization is needed only when the server runs with `BOOTSTRAP_ADMIN_USER_ID`. Without a server
DuckDB source the journey cannot start. The older seeded SQLite
sources are not accepted by Studio's DuckDB path. Report missing prerequisites instead of weakening
the check. Verify 390/768/1440 widths for horizontal overflow.

