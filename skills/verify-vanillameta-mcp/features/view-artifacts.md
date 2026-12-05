# Open an artifact in the browser

## Sub-features
The viewer at `/ai-artifacts/<id>` shows a back link, the title as `h1`, a `Revision N` line, and a body per kind. `html` goes into a sandboxed iframe (`iframe[title="artifact"]`), `document` renders as an `article`, `sheet` as a table, `chart` as a canvas plus one table named `Chart values`. Only the owner can open an artifact. The hub at `/dashboard` lists a person's AI artifacts, at most 50, newest first, and each row links to the viewer. A signed-out visit goes to `/login?returnTo=<path>` and comes back after sign-in, only for `/ai-artifacts/<36-character uuid>`.

## How to get to it (user POV)
Two ways. The person clicks the link the AI host returned, signs in if needed, and reads the result. Or the person opens the header item `Artifacts` (`/dashboard`), sets the type filter `AI artifact`, and clicks a row whose visible text reads like `AI artifact · AI document · Version 2 · Owned`. The accessible name of the row link is the artifact title, so find it by `a[href^="/ai-artifacts/<id>"]` or by title, not by that text. The type filter is a native select named `Artifact type`, so a script uses `selectOption({ label: 'AI artifact' })`. The row link is `/ai-artifacts/<id>` followed by a query string that carries the hub filters for the back link. The back link returns to the hub with its filters. There is no delete, restore, share or archive action on an AI artifact, and the `Archived` and `Shared with me` views do not list AI artifacts. That is read from `ArtifactLibrary.tsx`, not driven. Deleting exists only over MCP.

## Driving it with Playwright
List the ids, then judge them in a real browser:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
JWT=$(curl -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
curl -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts"
env -u NODE_OPTIONS WEB=$VM_WEB_URL SHOTS=$VM_EVIDENCE_DIR/render ITEMS='[{"name":"doc","id":"<id>","kind":"document","title":"<title>","needle":"<text in the body>"}]' node scripts/verify/artifact-render-check.mjs
```

Run from the repository root. The script needs Playwright from `frontend-web/node_modules` and an installed Chromium (`cd frontend-web && npx playwright install chromium`). For `chart`, use `"needle":""`. The proof is `PASS` for the title, the kind-specific line, and `오류 알림 없음`, plus the screenshot.

A chart passes when the canvas holds more than 2000 coloured pixels. Axes and labels are grey. A chart with all values 0 gives about 330 and fails. An empty chart gives 0.

The hub path, in a browser with the English locale: sign in as `guest`, open `$VM_WEB_URL/dashboard`, choose `Artifact type` `AI artifact`, click a row, and expect the URL `/ai-artifacts/<id>`, the title as `h1`, `Revision N`, and the body.

## Gotchas
- A missing or foreign id shows `This artifact cannot be opened. It was deleted or you do not have access.` in a `role="alert"` and no title. A malformed id, one that is not a uuid, shows the same alert (driven live). While loading, a `role="status"` line shows `Loading artifact…`, read from source and not driven.
- The strings above are the English ones. The app falls back to Korean when the browser language is not English, and `artifact-render-check.mjs` sets no locale, so it uses the Chromium default. For the hub and the alert text set `localStorage` `i18nextLng` to `en` or run the browser with `locale: 'en-US'`.
- The html needle is read inside the iframe. Look at `iframe[title="artifact"]`.
- A chart page has exactly one table, `Chart values`, next to the canvas. The sheet check `locator('table')` is meant for sheets.
- A series drawn only in grey fails the chart check even with data.
- `GET /ai-artifacts` lists the first 50 items only.
