#!/usr/bin/env bash
# Proves on a kept stack that a write sent while the real disconnect endpoint is revoking the connection is refused and stores nothing.
# Usage: revoke-race-check.sh
# How: a SQL transaction holds guest's user row for 8 seconds. POST /ai-connections/<id>/disconnect locks the grant row, then
# waits for the user row. vm_create_artifact sent meanwhile waits behind the grant row. When the SQL transaction ends, the
# disconnect commits and the write must be refused. Grants it does not create are left alone.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/env.sh"
mine=(--filter "label=com.docker.compose.project=$VM_PROJECT")
pg=$(docker ps "${mine[@]}" --filter label=com.docker.compose.service=postgres -q | head -1)
sql() { docker exec "$pg" psql -U vanillameta -d vanillameta -At -c "$1"; }
ok=0; bad=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1 ($3)"; ok=$((ok+1)); else echo "FAIL: $1 (expected $2, got $3)"; bad=$((bad+1)); fi; }
abort() { echo "FAIL: $1"; echo "RESULT: PASS=$ok FAIL=$((bad+1))"; exit 1; }
[ -n "$pg" ] || abort "no postgres container for $VM_PROJECT"
out=$VM_EVIDENCE_DIR/revoke-race; mkdir -p "$out"
API=$VM_API_URL
TITLE="Race Disconnect $(date +%s)"

before=$(sql "SELECT id FROM mcp_oauth_grant WHERE revoked = false ORDER BY id")
TOKEN=$("$here/grant-token.sh") || abort "grant-token.sh failed"
grant=$(comm -13 <(printf '%s\n' "$before") <(sql "SELECT id FROM mcp_oauth_grant WHERE revoked = false ORDER BY id"))
[ "$(printf '%s\n' "$grant" | grep -c .)" = 1 ] || abort "could not tell which grant grant-token.sh created: '$grant'"
JWT=$(curl -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$API/login/signin" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("accessToken",""))')
[ -n "$JWT" ] || abort "guest login"
mcp() { curl -sS -w '\n%{http_code}' -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' -d "$1" "$API/mcp"; }
list='{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
check "tools/list before the disconnect" 200 "$(mcp "$list" | tail -1)"
rows() { sql "SELECT COUNT(*) FROM ai_artifact WHERE title = '$TITLE'"; }
check "no row with the probe title yet" 0 "$(rows)"

actor=$(sql "SELECT \"actorId\" FROM mcp_oauth_grant WHERE id = '$grant'")
docker exec "$pg" psql -U vanillameta -d vanillameta -Atc \
  "BEGIN; SELECT id FROM \"user\" WHERE id = $actor FOR UPDATE; SELECT pg_sleep(8); COMMIT;" >/dev/null 2>&1 &
holder=$!
sleep 1
curl -sS -o "$out/disconnect.json" -w '%{http_code}' -X POST -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
  -d '{}' "$API/ai-connections/$grant/disconnect" >"$out/disconnect.code" &
disconnect=$!
sleep 1
check "the disconnect is waiting on the user row" t \
  "$(sql "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%from \"user\"%' AND pid <> pg_backend_pid())")"
start=$(date +%s)
write=$(mcp "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"vm_create_artifact\",\"arguments\":{\"kind\":\"html\",\"title\":\"$TITLE\",\"content\":{\"html\":\"<p>raced</p>\"}}}}")
waited=$(( $(date +%s) - start ))
wait "$disconnect"; wait "$holder"
printf '%s\n' "$write" | sed '$d' >"$out/write-response.json"
echo "INFO: the write answered after ${waited}s"
[ "$waited" -ge 3 ] && check "the write waited behind the disconnect" yes yes || check "the write waited behind the disconnect" ">=3s" "${waited}s"
check "disconnect answered" '200 {"revoked":true}' "$(cat "$out/disconnect.code") $(cat "$out/disconnect.json")"
check "the write was refused" yes "$(python3 -c '
import sys,json
d=json.load(open(sys.argv[1]))["result"]
print("yes" if d.get("isError") and "cannot authorize this write" in d["content"][0]["text"] else "no")' "$out/write-response.json")"
check "no row with the probe title" 0 "$(rows)"
check "the grant is revoked" t "$(sql "SELECT revoked FROM mcp_oauth_grant WHERE id = '$grant'")"
check "tools/list after the disconnect" 401 "$(mcp "$list" | tail -1)"
echo "RESULT: PASS=$ok FAIL=$bad"
exit $((bad > 0))
