# Document connections

## Sub-features
Google document versions, AI summary with cost consent, Microsoft document read and private save, Google Sheets to DuckDB source, document sharing.

## How to get to it (user POV)
/documents, /documents/<id>, /documents/sheets, /documents/microsoft.

## Driving it with Playwright
GET /v1/documents and /v1/documents/integrations with a token. Live connect needs OAuth client settings; without them the integrations endpoint returns
`{"googleDocs":false,"microsoft":false,"sheets":false}`, and
`GET /v1/documents/sheets/authorization?verifier=<43 to 128 letters, digits, - or _>` and the same path under
`microsoft` return 503. Without a valid `verifier` they return 400 first.

Without a provider, store a document with [store-document.py](../SKILL.md#helpers) for an owner in an
organization, then:

1. /documents/<id> shows 18,204.15. Choosing version 1 under `보관 버전` shows 16,537.01
   (`GET /v1/documents/<id>/versions/1`).
2. `받는 사람 ID` takes the numeric user id of a member of the same organization. `초대`, then the recipient's
   `GET /v1/documents/<id>` returns 200 with `role` `recipient`.
3. `회수`: the recipient gets 404 (a report returns 403), and the owner still reads it.
4. `POST /v1/documents/<id>/summary {}` returns 400 `SUMMARY_CONSENT_REQUIRED`. A request with consent
   makes a paid model call.

## Gotchas
Google and Microsoft need client IDs, secrets, and registered callbacks. Sheets needs its own
OAuth client. Missing settings are a blocked prerequisite, not a failure of the page. Label live OAuth as
blocked rather than treating the stored document as provider success.

