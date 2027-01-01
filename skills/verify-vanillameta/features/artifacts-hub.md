# Artifact hub

## Sub-features
Unified list and grid, search, type filter, sort, archive, shared-with-me scope, file artifacts, and the ways in to
new work: `새로 만들기`, `대시보드 만들기`, and `더 보기` for files, reports, linked documents, AI connections and
organization analytics.

## How to get to it (user POV)
/dashboard after login.

## Driving it with Playwright
The first screen reads five lists: `GET /v1/dashboard/library?view=active`, `/v1/reports/library`,
`/v1/documents`, `/v1/artifacts/files` and `/v1/ai-artifacts`. All must return 200 with a bearer token.
UI: open /dashboard with at least two items, because search and the filters are hidden for one or none. Wait until
the rows are there, since typing while the lists still load can lose the search box. Assert the `내 아티팩트`,
`공유받음` and `보관함` tabs and the `목록` / `그리드` controls, search a title in `제목으로 찾기`, then
`검색 조건 초기화`, which appears only while a search or type filter is set.

For file artifacts, upload HTML, PDF, and PPTX through the hub dialog (`더 보기` > `파일 올리기`; each dashboard row
also has a menu, named `<title> · 더 보기`), then open the
new list row and prove the resulting detail at `/artifacts/files/<id>`.
HTML must render in an iframe with `sandbox=""` and no script side effects. PDF must expose an
`application/pdf` object and downloadable bytes; PPTX intentionally shows metadata and download
only. Then the share link, with its token from `POST /v1/artifacts/files/<id>/share`:

1. Signed out, `GET /v1/artifacts/shared/<token>` and `/content` return 200.
2. Replace the file (`POST /v1/artifacts/files/<id>/versions`, multipart `file` and `expectedVersion`; a
   stale version returns 409). The same link now serves version 2. Version 1 stays readable only to the
   owner, at `/v1/artifacts/files/<id>/versions/1/content`.
3. Create a link again: a file has one link, so the earlier token returns 404.
4. Revoke (`DELETE /v1/artifacts/files/<id>/share`): both API paths return 404. The page
   `/artifacts/shared/<token>` itself still loads with 200, so assert its text
   `공유 링크가 만료·회수·삭제되었거나 잘못되었습니다.`.

Refusals: content that does not match its type returns 400, and HTML over 5 MiB returns 413 (PDF and
PPTX allow 20 MiB).

## Gotchas
An organization-less user sees empty lists with 200 responses. Empty is a valid result; a 401/403 on the five lists is the failure. `공유받음` is the exception: without an organization `GET /v1/enterprise/deliveries/dashboard/received` returns 403.
Archiving covers dashboards only and needs an organization.
Lowering the owner's role to viewer or contributor closes their file links, and restoring the role does not reopen them. Create a new link after any role change.
Use the outer download link with `.first()` on PDF details because Chromium also exposes the
object's fallback link. A headless full-page screenshot may miss an HTML preview located below the
fold or a PDF plugin surface; scroll the iframe into view for a viewport capture and validate PDF
through MIME, object presence, downloaded bytes, and SHA-256.

