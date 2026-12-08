# Connect an AI host and choose permissions

## Sub-features
OAuth discovery at `/.well-known/oauth-protected-resource/v1/mcp` (at the origin root, not under `/v1`), which names the authorization server whose metadata the host reads next, the consent screen, approval, and the token exchange with PKCE. The consent screen shows one checkbox per requested permission. It preselects only the permissions the server calls a read (`scopeKinds` in the request). Every other permission, a write or a delete, sits in the write group and stays unticked until the person ticks it (`isWriteScope` in `frontend-web/src/pages/AiConnections/shared.tsx`). The request in this skill asks for `artifacts:read` and `artifacts:write`, so only the read permission starts ticked. `Approve connection` is disabled while no permission is ticked. After the request expired, `Approve connection`, `Cancel request` and the checkboxes are all disabled. `Cancel request` sends the host back to its callback without a grant. The request lives 5 minutes and is tied to the browser that started it by the cookie `vm_mcp_consent`. A signed-out person goes to `/login?returnTo=<approve path>` and comes back.

After approval the host exchanges the code at `/mcp-oauth/token` for an access token that lives 10 minutes. The page `/ai-connections` lists the connections and holds the revoke action, see `revoke-while-writing.md`.

From source, not driven live: the 5-minute request lifetime and the expiry alert, the `vm_mcp_consent` cookie tie, `Approve connection` being disabled without a ticked permission or after expiry, the `Cancel request` redirect (`access_denied`), `returnTo` on the approve page, and the authorization-server metadata. Driven live: the four consent-screen checks, the REST approval and token, and the read-only grant.

## How to get to it (user POV)
An AI host such as Claude Code opens the authorize URL in the browser. The person signs in to VanillaMeta, sees the permission list, and approves or cancels.

## Driving it with Playwright and curl
Consent screen, observed live. Run from the repository root:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/consent node skills/verify-vanillameta-mcp/consent-check.mjs
```

The proof is four PASS lines. The read permission is preselected, the write permission is not, the write group (`Allow write access`) shows its hint starting `Not selected by default`, and the person can tick the write permission. Open `consent-default.png` to confirm what the person sees.

Approval and token without a browser: `skills/verify-vanillameta-mcp/grant-token.sh` builds the authorize URL itself, approves the request over REST and exchanges the code. It never requests the discovery metadata, so a token from it does not prove discovery works. Pass the scopes as its argument to approve less. Expect the token to work for `tools/list` and the scopes to match the argument. Discovery is checked in step 2 of `scripts/verify/mcp-artifacts-e2e.sh`, which prints `metadata 에 artifacts 스코프` and `무인증 /v1/mcp 401`. Step 3 prints `연결 승인 → 인가 코드` and `토큰 교환`. Do not run the e2e script on a kept stack, it starts with `compose down -v`.

## Gotchas
- `consent-check.mjs` only observes. It never approves, so it leaves no grant. Both scripted approvals go through the REST endpoints and never click `Approve connection`. Only the frontend test `sends the write scope once the user ticks it` covers that click.
- The consent request fails without an organization and the page shows an error alert, so `consent-check.mjs` reports `FAIL: consent screen did not load`. The default install creates the organization `VanillaMeta` at startup and makes `guest` its admin (`BOOTSTRAP_ADMIN_USER_ID=guest`), so `guest` already belongs to one. Only a stack started with `BOOTSTRAP_ADMIN_USER_ID=` needs one created with `POST $VM_API_URL/enterprise/organizations` and `{"name":"Verification"}` as `guest`; `scripts/verify/mcp-artifacts-e2e.sh`, which `launch.sh` runs, and `grant-token.sh` check `GET /enterprise/context` first and create it only then.
- `consent-check.mjs` needs Playwright from `frontend-web/node_modules` and an installed Chromium.
- Access tokens last 10 minutes. A scripted token from an earlier run is useless.
