#!/usr/bin/env bash
# Read-only. Prints one PASS or FAIL line per check and exits 0 only when the stack this run started answers.
# Usage: doctor.sh
set -u

. "$(dirname "$0")/env.sh"

fails=0
report() { if [ "$1" = ok ]; then echo "PASS: $2"; else echo "FAIL: $2"; fails=$((fails + 1)); fi; }
mine=(--filter "label=com.docker.compose.project=$VM_PROJECT")
psql_in() {
  local id
  id=$(docker ps "${mine[@]}" --filter label=com.docker.compose.service=postgres -q | head -1)
  [ -n "$id" ] && docker exec "$id" psql -U vanillameta -d vanillameta -At -c "$1" 2>/dev/null
}

[ "$(docker ps "${mine[@]}" --filter status=running -q | wc -l | tr -d ' ')" -ge 3 ] \
  && report ok "three containers of $VM_PROJECT are running" || report no "three containers of $VM_PROJECT are running"
docker ps "${mine[@]}" --format '{{.Ports}}' | grep -q ":$VM_WEB_PORT->80/" \
  && report ok "Docker maps port $VM_WEB_PORT to the web of $VM_PROJECT" || report no "Docker maps port $VM_WEB_PORT to the web of $VM_PROJECT"
echo "INFO: listeners on port $VM_WEB_PORT: $(lsof -nP -iTCP:"$VM_WEB_PORT" -sTCP:LISTEN -Fc 2>/dev/null | sed -n 's/^c//p' | sort -u | tr '\n' ' ')"
curl --max-time 30 -sf "$VM_API_URL/health" >/dev/null && report ok "API health" || report no "API health"
[ "$(curl --max-time 30 -s -o /dev/null -w '%{http_code}' "$VM_WEB_URL/")" = 200 ] && report ok "web serves /" || report no "web serves /"
[ "$(curl --max-time 30 -s -o /dev/null -w '%{http_code}' -X POST "$VM_API_URL/mcp" -H 'Content-Type: application/json' -d '{}')" = 401 ] \
  && report ok "unauthenticated /mcp answers 401 (MCP is on)" || report no "unauthenticated /mcp answers 401 (MCP is on)"
[ "$(psql_in "SELECT to_regclass('public.ai_artifact')")" = ai_artifact ] && report ok "table ai_artifact exists" || report no "table ai_artifact exists"
[ "$(psql_in "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ai_artifact'")" = 15 ] \
  && report ok "ai_artifact has its 15 columns" || report no "ai_artifact has its 15 columns"
for table in ai_artifact_share ai_artifact_link ai_artifact_version ai_artifact_turn ai_artifact_entry ai_artifact_image ai_artifact_week ai_artifact_week_report; do
  [ "$(psql_in "SELECT to_regclass('public.$table')")" = "$table" ] && report ok "table $table exists" || report no "table $table exists"
done

[ "$fails" = 0 ]
