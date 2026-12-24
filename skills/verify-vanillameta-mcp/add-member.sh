#!/usr/bin/env bash
# Makes the test user retshare an editor in guest's organization on a kept stack, so there is someone to share with.
# Usage: skills/verify-vanillameta-mcp/add-member.sh        Prints retshare's account id. Safe to run again.
# Signs up retshare (password Verify!@12abc) when missing, asks for an enrollment code as retshare, and adds the member as guest.
# Needs open signup, as delete-account-check.sh does. A member cannot delete their own account, so remove retshare by recreating the stack.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/env.sh"
API=$VM_API_URL
PW='Verify!@12abc'
fail() { echo "FAIL: $1" >&2; exit 1; }
field() { python3 -c 'import sys,json
d=json.load(sys.stdin)
for k in sys.argv[1].split("."): d=d.get(k) if isinstance(d,dict) else None
print("" if d is None else d)' "$1"; }
login() { curl --max-time 30 -sS -H 'Content-Type: application/json' -d "{\"userId\":\"$1\",\"password\":\"$2\"}" "$API/login/signin" | field accessToken; }

JWT=$(login guest 'Admin!@12'); [ -n "$JWT" ] || fail "guest login"
RJWT=$(login retshare "$PW" 2>/dev/null || true)
if [ -z "$RJWT" ]; then
  code=$(curl --max-time 30 -sS -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
    -d "{\"userId\":\"retshare\",\"password\":\"$PW\",\"email\":\"retshare@example.com\"}" "$API/login/signup")
  case "$code" in
    200|201) ;;
    409) fail "retshare exists but could not sign in: a 429 rate limit (20 sign-ins a minute; wait and rerun) or a changed password" ;;
    *) fail "signup answered $code (signup closed or rate limited?)" ;;
  esac
  RJWT=$(login retshare "$PW"); [ -n "$RJWT" ] || fail "retshare login"
fi
context=$(curl --max-time 30 -sS -H "Authorization: Bearer $RJWT" "$API/enterprise/context")
if [ -z "$(printf '%s' "$context" | field membership.role)" ]; then
  org=$(curl --max-time 30 -sS -H "Authorization: Bearer $JWT" "$API/enterprise/context")
  org_id=$(printf '%s' "$org" | field organization.id); version=$(printf '%s' "$org" | field organization.version)
  [ -n "$org_id" ] || fail "guest has no organization: $org"
  enroll=$(curl --max-time 30 -sS -H "Authorization: Bearer $RJWT" -H 'Content-Type: application/json' -d "{\"organizationId\":$org_id}" "$API/enterprise/enrollment")
  code=$(printf '%s' "$enroll" | field enrollmentCode); [ -n "$code" ] || fail "enrollment: ${enroll:0:200}"
  added=$(curl --max-time 30 -sS -H "Authorization: Bearer $JWT" -H 'Content-Type: application/json' \
    -d "{\"userId\":\"retshare\",\"team\":\"QA\",\"role\":\"editor\",\"expectedVersion\":$version,\"enrollmentCode\":\"$code\"}" "$API/enterprise/members")
  [ "$(printf '%s' "$added" | field member.role)" = editor ] || fail "add member: ${added:0:200}"
fi
# Whatever path ran, accept only an editor in guest's organization.
mine=$(curl --max-time 30 -sS -H "Authorization: Bearer $RJWT" "$API/enterprise/context")
want=$(curl --max-time 30 -sS -H "Authorization: Bearer $JWT" "$API/enterprise/context" | field organization.id)
[ "$(printf '%s' "$mine" | field organization.id)" = "$want" ] || fail "retshare belongs to another organization: ${mine:0:200}"
[ "$(printf '%s' "$mine" | field membership.role)" = editor ] || fail "retshare is not an editor: ${mine:0:200}"
printf '%s' "$mine" | field membership.userId
