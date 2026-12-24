# Refuse a write while the connection is being revoked

## Sub-features
A write checks the grant and commits in one transaction. It locks the grant row first and the user row second, the same order as disconnect, token exchange and token revocation (`runAuthorized` and `disconnect` in `backend-api/src/mcp-oauth/mcp-oauth.service.ts`). A disconnect that is in progress makes the write wait, then refuses it. No row is created. The refused write answers HTTP 200 with `isError` and the text `The current connection or resource cannot authorize this write. Review access in VanillaMeta.` Only requests that come after the disconnect get a real HTTP 401, `{"error":"invalid_token"}`.

## How to get to it (user POV)
The person opens `/ai-connections`, clicks `Disconnect` on the connection while the AI host is still writing, and confirms. The button opens a dialog `Disconnect Claude Code?` with `Keep connection` and `Confirm disconnect`. After the confirm the row shows `Disconnected` and its button is disabled. Revoked connections stay in the list.

## Driving it with psql and curl
The race through the real endpoint, on a kept stack:

```sh
skills/verify-vanillameta-mcp/revoke-race-check.sh
```

It approves its own grant with `grant-token.sh`, holds `guest`'s user row in a SQL transaction for 8 seconds, and calls `POST /ai-connections/<id>/disconnect`. The disconnect locks the grant row and waits for the user row. A `vm_create_artifact` sent then waits behind the grant row. When the SQL transaction ends the disconnect commits and the write is refused. Before the race it creates and deletes one artifact with the same token, so a later refusal cannot come from a bad token. On exit it deletes the control artifact and any raced write that wrongly committed, matched by owner and its exact titles, and reports a FAIL line if one is left. If it stops before the disconnect, it disconnects its own grant on exit. The proof is `RESULT: PASS=11 FAIL=0`: the token writes before the race, the disconnect waits on the user row, the write waits on the grant row (seen in `pg_stat_activity`) for normally about 6 seconds, the disconnect answers `{"revoked":true}`, the write answers the refusal text, no row has the probe title, the grant is revoked, and `tools/list` answers 401. The responses go to `$VM_EVIDENCE_DIR/revoke-race/`. Grants it did not create stay as they were.

The older race is step 7 of `scripts/verify/mcp-artifacts-e2e.sh`. It locks the user row, then revokes every active grant with a raw `UPDATE`, holds that transaction for 10 seconds, sends `vm_create_artifact` during that time, and then compares row counts. It proves that a write waits behind an uncommitted revoke and is then refused. It does not call the disconnect endpoint, so it does not prove the endpoint's lock order. It cannot be run alone, because it needs the token and the `call` helper from steps 3 and 4 and step 1 runs `compose down -v`. It runs as the last part of `launch.sh`. Read its result from that run:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
grep -nE "해제할 활성|잠금을 쥐고|실제로 해제|기다림|권한 오류로 거절|0 → 0|401 로 거절" "$VM_EVIDENCE_DIR/run.log"
cat "$VM_EVIDENCE_DIR/race-response.json"
```

The proof is these lines, in order: `해제할 활성 연결이 1 개 있음`, `연결 해제 트랜잭션이 잠금을 쥐고 있음`, `해제 트랜잭션이 연결 1 개를 실제로 해제함`, `쓰기가 잠금이 풀릴 때까지 <n>초 기다림`, `해제 중인 연결의 쓰기가 권한 오류로 거절됨`, `해제된 연결로 행이 생기지 않음(0 → 0)`, `해제 뒤 토큰이 401 로 거절됨`. The write waited at least 2 seconds, normally close to 10. The response text is `race-response.json`. A 503 in the write path gives a different text, `The write could not be completed right now. Try again shortly.`, and the line for the refusal fails.

The endpoint and the button, on a kept stack:

```sh
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh)
JWT=$(curl --max-time 30 -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
tools_list() { curl --max-time 30 -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' "$VM_API_URL/mcp"; }
tools_list                                                                                           # 200 before the disconnect
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-connections"                                  # newest createdAt is the one just granted
curl --max-time 30 -s -X POST -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' -d '{}' "$VM_API_URL/ai-connections/<id>/disconnect"   # {"revoked":true}
tools_list                                                                                           # 401 after the disconnect
```

For the button, the endpoint recipe above has just disconnected the grant it created, and a kept stack may have no other active grant, so create another with `grant-token.sh` first. Then sign in as `guest` in a browser with the English locale, open `$VM_WEB_URL/ai-connections`, click an enabled `Disconnect`, press `Keep connection` and expect the active grant count to stay, then press `Disconnect` and `Confirm disconnect` and expect it to drop by one:

```sh
docker compose -p "$VM_PROJECT" -f docker-compose.yml exec -T postgres psql -U vanillameta -d vanillameta -Atc "select count(*) from mcp_oauth_grant where revoked=false"
```

## Gotchas
- Develop code before this change reports success and creates the row. The script of that time, run against that code, gave PASS=61 FAIL=2. The two failures were the write response and the row count. The wait line was added later and has not been run against that code.
- The race probe revokes every active grant, not only one, and it is the last step of `launch.sh`. A kept stack therefore has no active grant, and the token the script used is dead. Get a new one with `grant-token.sh` before any other MCP call. Grants you create afterwards stay until you disconnect them.
- The probe needs at least one active grant. With none, the first line fails and the lines after it prove nothing.
- A final 401 alone proves little, because access tokens also expire after 10 minutes. The revoked-count line is the proof.
- Do not write through the same account while the probe runs.
- The buttons of revoked rows are disabled, so a script that clicks the first `Disconnect` may hit a revoked row. Filter on enabled buttons.
