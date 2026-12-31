# Create, update and delete artifacts over MCP

## Sub-features
The write tools `vm_create_artifact`, `vm_update_artifact` and `vm_delete_artifact` are registered only for a grant that has `artifacts:write`. The read tools `vm_get_artifact` and `vm_list_artifacts` need `artifacts:read`. Kinds are `html`, `document`, `sheet`, `chart`, `slides` and `design`, and the kind of an artifact never changes. Updates need the current `expectedRevision` and can change the title, the content, or both. Each update keeps the revision it replaced in `ai_artifact_version`, see `version-history.md`. Deletion marks the artifact deleted and removes its earlier versions and its shares in the same transaction. Artifacts belong to the person who approved the grant. `vm_get_artifact` can also return a screen for MCP clients that ask for one, see `mcp-screens.md`.

Limits, from `backend-api/src/ai-artifacts/ai-artifacts.service.ts`: a title has 1 to 200 characters. `html` and `markdown` are at most 200,000 characters. `slides` content is `{"html": …}` with one optional `<style>` and one `<section>` a slide, 1920x1080 px each; content without a complete `<section>` is refused. A sheet has at most 40 columns and 1,000 rows, cells of at most 10,000 characters, and one cell per column in every row. A chart is `bar` or `line` with at most 8 series and 1,000 points, one value per label. `vm_list_artifacts` returns at most 50 items, newest first. Input the tool schema rejects comes back as `Input validation error: Invalid arguments for tool <tool>: <field>: <message>`, for example an unknown kind or an empty title (driven live). A rule only the service checks comes back as `<part>: <message>`, for example `sheet content: each row must have the same number of cells as columns` (driven live).

## How to get to it (user POV)
The person asks the AI host to make something. The host calls the tool and replies with a link to `$WEB/ai-artifacts/<id>`.

## Driving it with curl over MCP
On a kept stack, approve a new connection and call the tools directly. `grant-token.sh` skips the consent screen and prints a token that lives 10 minutes.

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh)
mcp() { curl --max-time 30 -sS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" "$VM_API_URL/mcp"; }
text() { python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["result"]["content"][0]["text"])'; }
mcp tools/call '{"name":"vm_create_artifact","arguments":{"kind":"document","title":"Maint Note","content":{"markdown":"# Maint Note\n\nrevision one"}}}' | text
```

The create answer holds `id`, `kind`, `title`, `revision` 1, `updatedAt` and `url`. Then, with that `id`:

```sh
JWT=$(curl --max-time 30 -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
mcp tools/call '{"name":"vm_update_artifact","arguments":{"id":"<id>","expectedRevision":1,"content":{"markdown":"# Maint Note\n\nrevision two"}}}' | text   # "revision":2
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts/<id>"                                                                                # stored markdown "revision two", revision 2
mcp tools/call '{"name":"vm_update_artifact","arguments":{"id":"<id>","expectedRevision":1,"title":"stale"}}' | text                                   # isError, revision mismatch
mcp tools/call '{"name":"vm_delete_artifact","arguments":{"id":"<id>","expectedRevision":2}}' | text                                                   # "deleted":true
curl --max-time 30 -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts/<id>"                                               # 404
```

The `GET /ai-artifacts/<id>` read uses the person's login token, not the MCP token. The owner and the people it is shared with can read it (`sharing.md`). It answers the stored markdown and revision 2 before the delete, and 404 after it.

`scripts/verify/mcp-artifacts-e2e.sh`, step 4, creates one artifact of each kind and is the full scripted proof. Do not run it on a kept stack. It starts with `compose down -v` and it revokes every grant in step 7, so the token it made is dead afterwards.

## Gotchas
- Without `artifacts:write` the write tools are not registered at all. They are missing from `tools/list` and a call fails as an unknown tool. The text `The current connection or resource cannot authorize this write. Review access in VanillaMeta.` appears only when a registered write is refused, for example after the grant was revoked.
- An infrastructure failure answers `The write could not be completed right now. Try again shortly.` It is not a permission problem.
- A revision mismatch returns the text `revision mismatch`, not a permission error.
- `vm_update_artifact` and `vm_delete_artifact` on a missing or already deleted id answer `Not Found`. `vm_get_artifact` on such an id answers `The current connection or resource cannot authorize this read. Review access in VanillaMeta.`, the same text as a refused read (driven live).
- A read through `GET /ai-artifacts` lists only the first 50 items, so it is not a full list of ids.
