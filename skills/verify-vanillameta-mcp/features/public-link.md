# Open an AI artifact by a link, without an account

## Sub-features
The owner of an AI artifact makes one link per artifact, with an end date or without one. Making it needs the `admin` or `editor` grade. The address is shown once. Anyone who has it reads the kind, title and content without an account. The link keeps showing the revision that the owner published. A later save, by the owner or by a colleague with edit rights, shows on the link after the owner presses `Publish version N`, which keeps the address and the end date. Making a link again publishes the current revision on a new address and stops the earlier one. The owner and an organization admin can revoke it.

The link stops when it ends, is replaced or is revoked, when the artifact or the owner's account is deleted, and when the owner is deactivated, leaves the organization or gets a grade that may not publish. It does not open again by itself after a reactivation or when the grade comes back. The read rule is `openLinks` in `backend-api/src/ai-artifacts/ai-artifact-access.ts`. In the same file, `holdPublished` moves the published revision onto the link row at the first save after publishing, so the link does not depend on the version history.

The scripts of an html artifact run behind a link only where the browser itself keeps the page from connecting: Chromium 152 or later with the header `Connection-Allowlist: ()` on `/artifact-frame.html`. Every other browser draws the page with its scripts off and says so. Two things have to agree: the app reads the header from the server (`frontend-web/src/pages/AiArtifacts/ArtifactBody.tsx`), and the browser refuses a test request of the frame (`frontend-web/public/artifact-frame.html`).

REST, with a login token: `POST /ai-artifacts/<id>/link` with `{"expiresAt":<ISO date or null>,"expectedRevision":<number>}` answers `{token, expiresAt}`, `POST /ai-artifacts/<id>/link/publish` with `{"expectedRevision":<number>}` publishes that revision on the link that is out (409 when it is no longer the current one), `DELETE /ai-artifacts/<id>/link` revokes, `GET /ai-artifacts/<id>/shares` shows the state and the published revision in `link`, and `GET /ai-artifacts/admin/links` lists the links of the organization for an admin. Without any account: `GET /ai-artifact-link` with the header `X-Artifact-Link-Token`. Every failure of this read is the same 404. No MCP tool makes a link. No MCP tool publishes either. `vm_list_artifact_shares` shows the state and the published revision in `publicLink`.

## How to get to it (user POV)
The owner opens the artifact, presses `Share with teammates`, chooses the period under `Link outside the company`, and presses `Create link`, then `Copy link`. The other person opens the address, `$VM_WEB_URL/share/ai-artifacts#<token>`. An organization admin opens `/organization`, presses `AI 아티팩트 회사 밖 링크 열기`, and revokes a link there.

## Driving it with Playwright
```sh
skills/verify-vanillameta-mcp/add-member.sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/public-link \
  node skills/verify-vanillameta-mcp/public-link-check.mjs
```

`public-link-check.mjs` makes, republishes, replaces and revokes a link in the browser as `guest`, opens it in a context without a session, and looks for the token in every request of that visitor. It then checks the end date, the refused dates, the colleague `retshare`, the admin list, and one document, sheet and chart. The proof is `RESULT: PASS=31 FAIL=0` and the screenshots. It takes about 10 seconds and deletes its artifacts.

`html-script-check.mjs` (see [view-artifacts.md](view-artifacts.md)) opens its artifacts by link too. Chromium has to pass the whole list of vectors there. Firefox and WebKit have to run nothing.

## Gotchas
- The token stands after the `#`, so it is in no server log. The visitor's page starts neither Sentry nor Google Analytics, because both report the whole address.
- A deployment that does not send `Connection-Allowlist: ()` for `/artifact-frame.html` runs no scripts behind links, in Chrome too. `frontend-web/serverless.yml` (static hosting) cannot send it.
- After a revoke, a page that is already open keeps its content until it is loaded again.
- Changing the grade of the owner was driven live over `PATCH /enterprise/members/<id>`. It is not in the check, because a run that stops half way would leave `retshare` without its grade.
