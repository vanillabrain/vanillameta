# Share an AI artifact with teammates

## Sub-features
The owner shares an AI artifact with active members of the same organization, at most 50 people per artifact. Only an owner whose role is `editor` or `admin` can add a share. Any owner can revoke one, and so can an organization admin. A recipient can read the artifact and sees `Shared by <owner>`, and can comment on it, but cannot share it, delete it, or see its earlier versions. Sharing over MCP and comments are in [team-share.md](team-share.md). Revoking deletes the share row, and the recipient's next read answers 404. A share stops opening, shown as `Suspended`, when the owner's or the recipient's account or membership changed after sharing. The owner shares it again to restore it. An organization admin can list every share in the organization with `GET /ai-artifacts/admin/shares` (screen `frontend-web/src/pages/Enterprise/AiArtifactShares.tsx`). Sources: `backend-api/src/ai-artifacts/ai-artifact-sharing.service.ts` and `frontend-web/src/pages/AiArtifacts/SharePanel.tsx`.

REST, with a login token: `GET /ai-artifacts/<id>/peers?q=<text>` finds teammates, `POST /ai-artifacts/<id>/shares` with `{"recipientId":<account id>}` shares, `GET /ai-artifacts/<id>/shares` lists, `DELETE /ai-artifacts/<id>/shares/<recipientId>` revokes, and `GET /ai-artifacts/shared` lists what was shared with the caller. A recipient who tries to share gets 404 when their role allows sharing (`editor`, `admin`), because only the owner can share. A `viewer` or `contributor` gets 403 with the code `ROLE_FORBIDDEN` before the ownership check (driven live for `viewer`) (`AiArtifactsController.share` needs the `share` capability in `backend-api/src/auth/route-capabilities.ts`). Sharing with yourself or a non-member answers 400 `같은 조직의 활성 구성원에게만 공유할 수 있습니다.` (driven live).

## How to get to it (user POV)
The owner opens the artifact, presses `Share with teammates` in the bar above the body, which opens a panel beside it, searches by name or team, and presses `Share` next to the person. The recipient opens `/dashboard`, picks `Shared with me` in the hub, and clicks the row. Both sides can come back to the same page. The owner presses `Revoke` to take the share back.

## Driving it with Playwright
A second organization member is required. `add-member.sh` creates `retshare` (password `Verify!@12abc`) and makes it an `editor` in `guest`'s organization. It prints the account id and is safe to run again:

```sh
skills/verify-vanillameta-mcp/add-member.sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) && TOKEN=$TOKEN env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL \
  SHOTS=$VM_EVIDENCE_DIR/share-history node skills/verify-vanillameta-mcp/share-history-check.mjs
```

`share-history-check.mjs` creates its own document over MCP and updates it once, then drives the browser. The sharing part: the owner sees `Not shared with anyone.`, types `retshare` in `Search by name or team`, presses `Search`, then `retshare Share`, and waits for `retshare Revoke`. `retshare` signs in in its own browser context, picks `Shared with me` on `/dashboard`, finds the row link `a[href^="/ai-artifacts/<id>"]`, opens it, and sees `Shared by guest` with no `Version history` and no `Delete artifact`. Over REST `retshare` reads 200 and its version list answers 404. After the owner presses `retshare Revoke`, `retshare` reads 404. The same run covers version history and deletion. If the run stops half way it deletes its artifact, which also removes the share. The proof is `RESULT: PASS=16 FAIL=0` and the screenshots `shared.png` and `shared-with-me.png`.

## Gotchas
- `add-member.sh` needs open signup, like `delete-account-check.sh`. A member cannot delete their own account, so `retshare` stays until the stack is recreated (`cleanup.sh`, then `launch.sh`).
- The `Share` and `Revoke` buttons are named `<userId> Share` and `<userId> Revoke`. A bare `Share` matches every row.
- The admin share list at `/organization` is not in this recipe and was not driven. `GET /ai-artifacts/admin/shares` as `guest` was driven and lists each share with owner, recipient and status.
- `Suspended` was read from source and not driven.
- Sign-in allows 20 requests a minute. Every helper signs in, so running several back to back can answer 429. Wait a minute and rerun.
