#!/usr/bin/env bash
# Approves a new MCP connection for the seeded guest user (or VM_USER / VM_PASSWORD) over REST and prints the access token on stdout.
# Usage: TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh [scopes])    default scopes: "artifacts:read artifacts:write"
# Needs a kept stack from launch.sh. guest already belongs to the organization the default install creates; it creates "Verification" only when guest has none.
# The token lives 10 minutes. The approval goes through the REST endpoints, not the consent screen.
# On failure it prints the reason and the server's answer on stderr and exits 1.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/env.sh"

VM_USER=${VM_USER:-guest}; VM_PASSWORD=${VM_PASSWORD:-'Admin!@12'}
scopes=${1:-"artifacts:read artifacts:write"}
API=$VM_API_URL
WEB=$VM_WEB_URL
API_HOST=${API#*://}; API_HOST=${API_HOST%%/*}
jar=$(mktemp); headers=$(mktemp)
trap 'rm -f "$jar" "$headers"' EXIT
log() { echo "$*" >&2; }
fail() { log "FAIL: $1"; exit 1; }
field() { python3 -c 'import sys,json
try: d=json.load(sys.stdin)
except Exception: d={}
v=d.get(sys.argv[1],"") if isinstance(d,dict) else ""
print(v if isinstance(v,str) else json.dumps(v))' "$1"; }
urlq() { python3 -c 'import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }

creds=$(python3 -c 'import json,sys;print(json.dumps({"userId":sys.argv[1],"password":sys.argv[2]}))' "$VM_USER" "$VM_PASSWORD")
body=$(curl --max-time 30 -sS -c "$jar" -H 'Content-Type: application/json' -d "$creds" "$API/login/signin")
JWT=$(printf '%s' "$body" | field accessToken)
[ -n "$JWT" ] || fail "$VM_USER login: ${body:0:200}"

# The default (managed) install creates guest's organization at startup; create one only when guest has none.
member=$(curl --max-time 30 -sS -H "Authorization: Bearer $JWT" "$API/enterprise/context" | field membership)
if [ -z "$member" ] || [ "$member" = null ]; then
  org=$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' -b "$jar" -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
    -d '{"name":"Verification"}' "$API/enterprise/organizations")
  case "$org" in
    200|201) ;;
    # Another setup may have added the membership between the check and the create; accept only if it is there now.
    409)
      member=$(curl --max-time 30 -sS -H "Authorization: Bearer $JWT" "$API/enterprise/context" | field membership)
      { [ -n "$member" ] && [ "$member" != null ]; } || fail "organization (409 without membership)" ;;
    *) fail "organization ($org)" ;;
  esac
fi

read -r verifier challenge state < <(python3 - <<'PY'
import base64, hashlib, secrets
v = base64.urlsafe_b64encode(secrets.token_bytes(48)).decode().rstrip('=')
c = base64.urlsafe_b64encode(hashlib.sha256(v.encode()).digest()).decode().rstrip('=')
print(v, c, secrets.token_hex(16))
PY
)
redirect='http://localhost:53683/callback'
auth="$API/mcp-oauth/authorize?response_type=code&client_id=claude-code&redirect_uri=$(urlq "$redirect")&code_challenge=$challenge&code_challenge_method=S256&state=$state&scope=$(urlq "$scopes")&resource=$(urlq "$API/mcp")"
curl --max-time 30 -sS -c "$jar" -b "$jar" -D "$headers" -o /dev/null "$auth"
location=$(awk 'tolower($1)=="location:"{print $2}' "$headers" | tr -d '\r')
case "$location" in
  */ai-connections/approve/*) ticket=${location##*/} ;;
  *) fail "authorize did not redirect to the consent screen: ${location:-no Location header} (scopes: $scopes)" ;;
esac

review=$(curl --max-time 30 -sS -b "$jar" -H "Authorization: Bearer $JWT" -H "Origin: $WEB" "$API/ai-connections/requests/$ticket")
review_token=$(printf '%s' "$review" | field reviewToken)
[ -n "$review_token" ] || fail "consent request lookup: ${review:0:200}"
granted=$(printf '%s' "$review" | python3 -c 'import sys,json;print(json.dumps(json.load(sys.stdin)["requestedScopes"]))')

decision=$(curl --max-time 30 -sS -b "$jar" -H "Authorization: Bearer $JWT" -H "Origin: $WEB" -H 'Content-Type: application/json' \
  -d "{\"decision\":\"approve\",\"reviewToken\":\"$review_token\",\"scopes\":$granted}" "$API/ai-connections/requests/$ticket/decision")
code=$(printf '%s' "$decision" | python3 -c 'import sys,json,urllib.parse as u
try: print(u.parse_qs(u.urlparse(json.load(sys.stdin)["redirectUrl"]).query)["code"][0])
except Exception: print("")')
[ -n "$code" ] || fail "approval returned no code: ${decision:0:200}"

resp=$(curl --max-time 30 -sS -H "Host: $API_HOST" --data-urlencode grant_type=authorization_code --data-urlencode "code=$code" \
  --data-urlencode "redirect_uri=$redirect" --data-urlencode client_id=claude-code --data-urlencode "code_verifier=$verifier" \
  --data-urlencode "resource=$API/mcp" "$API/mcp-oauth/token")
token=$(printf '%s' "$resp" | field access_token)
[ -n "$token" ] || fail "token exchange: ${resp:0:200}"
log "granted: $scopes"
printf '%s\n' "$token"
