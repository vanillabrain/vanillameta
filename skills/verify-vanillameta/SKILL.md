---
name: verify-vanillameta
description: Drive the VanillaMeta web app and API to prove artifact, report, document, and dashboard behavior. Use when verifying VanillaMeta changes, release readiness, or audit evidence.
---

# verify-vanillameta

Primary surface is the web app at http://127.0.0.1:3000 with the Nest API at http://127.0.0.1:4000/v1.
Keep the page and API on the same loopback spelling where possible. Local development accepts
both `localhost` and `127.0.0.1` as browser origins; use `127.0.0.1` consistently for UI
evidence and verify the actual sign-in response rather than inferring failure from the login toast.

## Launch

```sh
# first shell
export CLOUDWATCH_METRICS_ENABLED=false   # otherwise a local run can send metrics to your AWS account
cd backend-api && npm run seed            # SQLite metadata
NODE_ENV=local node --require ./scripts/typescript-api-compat.cjs ./node_modules/@nestjs/cli/bin/nest.js start
# second shell
cd frontend-web && npm run dev -- --host 127.0.0.1 --port 3000
```

That is `npm run start:local` without `--watch`. In the 2027-01-02 run, watch mode restarted the API about 30 times in 4 minutes with
no source change, and the screens under test showed connection errors.

Seed before the first start. A server started on an empty database adds only `admin` / `admin123`, and
a seed after that reports success without adding `guest`. For a run that must not touch earlier data,
export `SQLITE_PATH` with a new file in the shell before the seed and the start. The seed does not read it from `.env.local`.

Ready when `curl --max-time 30 -sf http://127.0.0.1:4000/v1/health` returns JSON whose `status` is `ok` and `curl --max-time 30 -s http://127.0.0.1:3000/` returns the app HTML. Launch takes about 60 seconds on a cold start.

Teardown: stop only the processes this run started. Stopping the `npm` or `nest` command can leave its server
running, so check `lsof -nP -iTCP:4000 -iTCP:3000 -sTCP:LISTEN`, confirm with `ps` that the process runs from this
checkout, and stop it too. Uploaded files stay in `backend-api/uploads`. Evidence survives.

## Doctor

```sh
curl --max-time 30 -sf http://127.0.0.1:4000/v1/health
curl --max-time 30 -sf -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/
curl --max-time 30 -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:4000/v1/login/signin \
  -H 'content-type: application/json' -d '{"userId":"guest","password":"Admin!@12"}'
```

The first two must succeed and the sign-in must print 201. A 401 means the database was started before
it was seeded: seed and start again with a new `SQLITE_PATH`. A UI wedged on the login screen with a healthy API is not ready: check `/v1/documents` with a fresh token before driving.

## Drive

API:

```sh
TOKEN=$(curl --max-time 30 -s -X POST http://127.0.0.1:4000/v1/login/signin -H 'content-type: application/json' \
  -d '{"userId":"guest","password":"Admin!@12"}' | python3 -c 'import json,sys;print(json.load(sys.stdin)["accessToken"])')
curl --max-time 30 -s http://127.0.0.1:4000/v1/documents/integrations -H "authorization: Bearer $TOKEN"
```

UI: Playwright is installed in `frontend-web`. Use `chromium.launch()`, `getByLabel(/User ID/i)`, `getByLabel(/Password/i)`, `getByRole('button', { name: /^Login$/ })`.
The other labels follow the browser language, and this map quotes the Korean ones: open the page with
`newContext({ locale: 'ko-KR' })`.
Keep returned access and enrollment tokens out of evidence files.

Organization journeys need two accounts (all under `/v1`, bearer token of the account named):

1. `guest`: `POST /enterprise/organizations {"name"}`.
2. Second account: `POST /login/signup {"userId","password","email"}` that the login screen
   accepts, which is stricter than the API: an ID of 5 to 19 letters and digits, and a password of 8 or more
   characters with upper and lower case, a digit and a symbol. Sign in, then
   `POST /enterprise/enrollment {"organizationId"}` for its `enrollmentCode`.
3. `guest`: `POST /enterprise/members {"userId","team","role","expectedVersion","enrollmentCode"}`.
   `expectedVersion` is `organization.version` from `GET /enterprise/context`.
4. To change a role: `PATCH /enterprise/members/<numeric id> {"team","role","active","expectedVersion"}`.
   Each change raises the version, so take it from the last answer (`organizationVersion`) or read the context again.

## Evidence

Use a fresh run directory under `phase2-evidence/verify-<date>/`. For each independent result save a readable PNG of the observed state. For a CLI/API-only result capture the sanitized terminal result and retain its structured output. For a journey start continuous video before the first action and stop after the observable outcome. Use a fresh browser profile with synthetic data. Keep passwords, tokens and authorization query strings outside the recording. Capture separate safe segments if credentials interrupt a journey and label the gap.
Link the PNGs and playable video in the report alongside the case, build, environment and actual outcome. Check the images open and play or decode the video after closing the recorder. Retain failed attempts separately. If media is missing, distinguish the behavioral result from incomplete evidence.
Prove the action and the resulting state. Record HTTP status and response body, not just
"it worked". Capture 390, 768, and 1440 widths and compare `document.documentElement.scrollWidth`
with `clientWidth`; a full-page screenshot alone can hide horizontal overflow because it expands
to the document width.

## Cleanup

Follow the teardown under [Launch](#launch). Keep the evidence directory.

## Helpers

From the repository root, with the frontend Playwright dependencies and Chromium installed, record the public help journey using a new evidence directory:

```sh
skills/verify-vanillameta/scripts/record-first-chart.cjs https://docs.vanillameta.net/ "../phase2-evidence/verify-$(date +%F)/guide-$(date +%H%M%S)"
```

Use an absolute evidence directory when running from a nested worktree. The recorder launches and closes a fresh browser, opens the contents, follows the tutorial link, decodes both PNGs and matches their bytes to this checkout. Keep the four PNGs, WebM and JSON together.

Store a two-version document without a provider account, for the [documents](features/documents.md) journey. It prints the document id:

```sh
skills/verify-vanillameta/scripts/store-document.py <database file the server uses> <owner numeric user id> <organization id>
```

The file is `backend-api/sqlite.db` unless `SQLITE_PATH` names another. Both ids are in the owner's `GET /v1/enterprise/context` (`membership.userId`, `organization.id`). Use it on a local test database only.

## Gotchas

- `127.0.0.1` and `localhost` are different browser origins. The local API accepts both, but a network/CORS failure must be reported as such; only a 401 means credential mismatch.
- With this launch the seeded `guest` account starts without an organization. Create one before testing sharing or enterprise views. A server started with `BOOTSTRAP_ADMIN_USER_ID`, as the Docker quickstart is, already has one: read `GET /v1/enterprise/context` first.
- Sign-in is limited to 20 requests a minute, successful ones included; the next returns 429. Sign in once per account and reuse the token.
- An account has one refresh cookie. Signing in again with `curl` makes the browser's next refresh return 401, so give the browser its own sign-in after the API ones.
- Studio requires a server DuckDB source. `POST /v1/studio/samples {"sample":"commerce"}` creates the deterministic 37-order sales/refund source.
- A private report needs both a numeric KPI block and a chart block from the same Studio dashboard. Its saved version remains readable to a recipient after the owner's data changes; revoking access returns 403.
- Google/Microsoft/Sheets OAuth credentials are external blockers when absent. A stored document version fixture can still verify list, detail, share, recipient read, and revoke without claiming live OAuth success.

