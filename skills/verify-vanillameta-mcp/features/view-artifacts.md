# Open an artifact in the browser

## Sub-features
The viewer at `/ai-artifacts/<id>` shows a back link, the title as `h1`, a `Version N` line, and a body per kind. `html` runs its own scripts in a frame inside a sandboxed iframe (`iframe[title="artifact"]`, `sandbox` with `allow-scripts allow-forms` and never `allow-same-origin`, so it cannot read the app or its storage). `frontend-web/public/artifact-frame.html` holds every isolation rule, the web server sends it with `Connection-Allowlist: ()`, and `frontend-web/index.html` limits the app's own frames to `'self'` and `blob:`. `document` renders as an `article`, `sheet` as a table, `chart` as a canvas plus one table named `Chart values`. The owner and the people it is shared with can open an artifact. One bar stays above the body. In it the owner has the `Version history` (`version-history.md`), `Comments` and `Share with teammates` (`sharing.md`) buttons. Each opens its region in one panel: beside the body from 1200 px, over it below that, and at the bottom on a phone. Only one region shows at a time, so a script presses the button before it looks for the region. The `Delete artifact` button shows only when the answer has `canDelete`, and an owner whose role cannot share sees the panel with `Your role cannot share this. You can still revoke.` A recipient sees `Shared by <owner>` and of the three only `Comments`. The hub at `/dashboard` lists a person's AI artifacts, at most 50, newest first, and each row links to the viewer. A signed-out visit goes to `/login?returnTo=<path>` and comes back after sign-in, only for `/ai-artifacts/<36-character uuid>`.

## How to get to it (user POV)
Two ways. The person clicks the link the AI host returned, signs in if needed, and reads the result. Or the person opens the header item `Artifacts` (`/dashboard`), sets the type filter `AI artifact`, and clicks a row whose visible text reads like `Document · Version 2 · Owned`. The accessible name of the row link is the artifact title, so find it by `a[href^="/ai-artifacts/<id>"]` or by title, not by that text. The type filter is a native select named `Artifact type`, so a script uses `selectOption({ label: 'AI artifact' })`. With no filter set the row link is plain `/ai-artifacts/<id>`. With a filter set it adds `?artifactReturn=<the hub state as JSON>`, and the back link `Artifacts` inside `main` returns to `/dashboard` with that filter, for example `?artifactKind=ai` (driven live). The header has a second link named `Artifacts`, so scope the back link to `main`. The `Shared with me` view of the hub lists AI artifacts shared with the person (driven live, `sharing.md`). Deleting works over MCP and with the `Delete artifact` button. There is no archive action on an AI artifact; restoring an earlier version is in `version-history.md`.

## Driving it with Playwright
List the ids, then judge them in a real browser:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
JWT=$(curl --max-time 30 -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts"
env -u NODE_OPTIONS WEB=$VM_WEB_URL SHOTS=$VM_EVIDENCE_DIR/render ITEMS='[{"name":"doc","id":"<id>","kind":"document","title":"<title>","needle":"<text in the body>"}]' node scripts/verify/artifact-render-check.mjs
```

Run from the repository root. The script needs Playwright from `frontend-web/node_modules` and an installed Chromium (`cd frontend-web && npx playwright install chromium`). For `chart`, use `"needle":""`. The proof is `PASS` for the title, the kind-specific line, and `오류 알림 없음`, plus the screenshot.

`skills/verify-vanillameta-mcp/html-script-check.mjs` checks the scripts of an html artifact against the real stack, in chromium, firefox and webkit. It makes the artifacts over MCP and shares them with `retshare`, then opens them by URL and by moving inside the app without a reload. Pass: the filter, a tab and the calculator form work, the artifact cannot reach the app page, localStorage or cookies, and none of the listed vectors reaches its local sink. The same vectors also run in a page without policies, where the six core vectors must reach their sinks. A vector that stays silent there too is reported as untested in that browser (`NOT_RUN`, or `untested` in the batch line), never as blocked. Installed Chrome reports the app stall during a 2 s busy loop, and fails above 200 ms. It needs `TOKEN` from `grant-token.sh` with `artifacts:read artifacts:write artifacts:share`, and `retshare` in the organization (`add-member.sh`). `CONTROL_ONLY=1` runs only the control pages, without the stack. It deletes its artifacts.

A chart passes when the canvas holds more than 2000 coloured pixels. Axes and labels are grey. A chart with all values 0 gives about 330 and fails. An empty chart gives 0.

The hub path, in a browser with the English locale: sign in as `guest`, open `$VM_WEB_URL/dashboard`, choose `Artifact type` `AI artifact`, click a row, and expect the URL `/ai-artifacts/<id>`, the title as `h1`, `Version N`, and the body.

## Gotchas
- A missing id, a deleted one, or one that is neither yours nor shared with you shows `This artifact cannot be opened. It was deleted or you do not have access.` in a `role="alert"` and no title. A malformed id, one that is not a uuid, shows the same alert (driven live). While loading, a `role="status"` line shows `Loading artifact…`, read from source and not driven.
- The strings above are the English ones. The app falls back to Korean when the browser language is not English, and `artifact-render-check.mjs` sets no locale, so it uses the Chromium default. For the hub and the alert text set `localStorage` `i18nextLng` to `en` or run the browser with `locale: 'en-US'`.
- The html needle is two frames deep: `frameLocator('iframe[title="artifact"]').frameLocator('iframe')`.
- `artifact-render-check.mjs` fails on any `role="alert"` on the page. The share panel, the version history and the delete button have their own alerts (`The sharing state could not be read.`, `Could not load the version history.`), so a failure there also fails the render check. Read the alert text before blaming the body.
- A chart page has exactly one table, `Chart values`, next to the canvas. The sheet check `locator('table')` is meant for sheets.
- A series drawn only in grey fails the chart check even with data.
- `GET /ai-artifacts` lists the first 50 items only.
