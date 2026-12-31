# Share over MCP and talk in comments

## Sub-features
With `artifacts:share`, the owner's AI looks up teammates (`vm_list_artifact_shares`) and shares (`vm_share_artifact`) by login ID, one to five people at once. Everyone named is shared or nobody is. For an artifact that shows company metrics, both tools say in `metrics` whether each person can see the numbers: `all`, `partly`, `none`, or `unchecked` when that could not be checked. They never say which metric. With `artifacts:read-shared`, a recipient's AI lists (`vm_list_shared_artifacts`) and reads (`vm_get_shared_artifact`) what teammates shared, but cannot update, delete or share it. `artifacts:read-shared` together with `comments:read` adds `vm_list_artifact_comments`, and together with `comments:write` adds `vm_add_artifact_comment` and `vm_reply_artifact_comment`. `comments:resolve` with it adds `vm_resolve_artifact_comment`, for the owner and the person who started the thread. The comment tools also work on the caller's own artifacts.

The owner and everyone the artifact is shared with see every comment and who wrote it. The artifact screen shows the same conversation in the panel that `Comments` opens. The button also counts the open threads. The bell in the header tells the owner about new threads and replies, and tells people who wrote in a thread about later replies. It opens the artifact at that thread. Only the owner and the person who started a thread can resolve it. Revoking is on screen only. Sources: `backend-api/src/mcp-oauth/mcp-artifact.service.ts`, `backend-api/src/ai-artifacts/ai-artifact-comment.service.ts` and `frontend-web/src/pages/AiArtifacts/ArtifactComments.tsx`.

## How to get to it (user POV)
Each person connects their own AI host and ticks the new permissions on the consent screen. The owner asks their AI to share. The recipient asks their AI to show what was shared, or opens `Shared with me` in the hub.

## Driving it with an MCP client and Playwright

```sh
skills/verify-vanillameta-mcp/add-member.sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
S="artifacts:read artifacts:write artifacts:read-shared artifacts:share comments:read comments:write comments:resolve"
OWNER=$(skills/verify-vanillameta-mcp/grant-token.sh "$S") \
MATE=$(VM_USER=retshare VM_PASSWORD='Verify!@12abc' skills/verify-vanillameta-mcp/grant-token.sh "$S") \
NARROW=$(skills/verify-vanillameta-mcp/grant-token.sh) \
  env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/team-share node skills/verify-vanillameta-mcp/team-share-check.mjs
```

The proof is `RESULT: PASS=37 FAIL=0` and the screenshots `owner.png` and `recipient-1440.png`, `recipient-768.png`, `recipient-390.png`. The run deletes its artifacts.

To see it in a real AI host, put each token in its own MCP config file as an `Authorization` header and run `claude -p "<request>" --mcp-config <file> --strict-mcp-config --allowedTools mcp__vanillameta` once per account. Delete the files afterwards.

## Gotchas
- A connection approved before these permissions existed does not gain them. Adding them to `MCP_OAUTH_CLIENTS_JSON` ends every existing connection.
- An artifact that is not shared, was revoked or was deleted answers `NOT_FOUND` in every case.
- A comment names the revision its author read. If the artifact changed since, the answer is `CONFLICT`. A comment on a passage of a document (`anchor.quote`) has no such check: the server looks for the words in the document as it is now.
- React copies a textarea's value into its text, so a check for a new comment must look at `.report-comment-body`, not at the whole section.
- Sign-in allows 20 requests a minute, and one run signs in six times. An account holds at most 20 active connections; disconnect old ones in `AI connections` when `grant-token.sh` answers `invalid_request`.
- One MCP request may be 1 MB, but one answer at most 256 KiB, so the largest artifacts can be uploaded and opened on screen but not read by an AI.
