#!/usr/bin/env bash
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/env.sh"
mine=(--filter "label=com.docker.compose.project=$VM_PROJECT")
pg=$(docker ps "${mine[@]}" --filter label=com.docker.compose.service=postgres -q | head -1)
sql() { docker exec "$pg" psql -U vanillameta -d vanillameta -At -c "$1"; }
ok=0; bad=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1 ($3)"; ok=$((ok+1)); else echo "FAIL: $1 (기대 $2, 실제 $3)"; bad=$((bad+1)); fi; }
API=$VM_API_URL
PW='Verify!@12abc'
curl -s -o /dev/null -w "signup %{http_code}\n" -H 'Content-Type: application/json' -d "{\"userId\":\"retdel\",\"password\":\"$PW\",\"email\":\"retdel@example.com\"}" $API/login/signup
TOKEN=$(curl -s -H 'Content-Type: application/json' -d "{\"userId\":\"retdel\",\"password\":\"$PW\"}" $API/login/signin | python3 -c 'import sys,json;print(json.load(sys.stdin).get("accessToken",""))')
check "로그인 토큰 발급" yes "$([ -n "$TOKEN" ] && echo yes || echo no)"
UID_=$(sql "SELECT id FROM \"user\" WHERE \"userId\"='retdel'")
OTHER=$(sql "SELECT id FROM \"user\" WHERE \"userId\"='guest'")
check "대상은 조직 소속이 없음" 0 "$(sql "SELECT COUNT(*) FROM enterprise_membership WHERE \"userId\"=$UID_")"
now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
for spec in "a1:$UID_:" "a2:$UID_:$now" "a3:$OTHER:"; do
  IFS=: read -r id owner trashed <<<"$spec"
  del=$([ -n "$trashed" ] && echo "'$now'" || echo NULL)
  sql "INSERT INTO ai_artifact (id,\"ownerId\",kind,title,content,revision,\"createdAt\",\"updatedAt\",\"deletedAt\") VALUES ('retdel-$id',$owner,'document','t-$id','{\"markdown\":\"# x\"}',1,'$now','$now',$del)" >/dev/null
done
check "시작 행: 본인 2(삭제 표시 1 포함) + 타인 1" 3 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE id LIKE 'retdel-%'")"
code=$(curl -s -o "$VM_EVIDENCE_DIR/delete-wrong.json" -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"password":"wrong-password-1","userId":"retdel","email":"retdel@example.com"}' $API/user/delete-account)
echo "틀린 비밀번호 응답 $code: $(head -c 160 "$VM_EVIDENCE_DIR/delete-wrong.json")"
check "틀린 비밀번호 뒤에도 행 3개" 3 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE id LIKE 'retdel-%'")"
code=$(curl -s -o "$VM_EVIDENCE_DIR/delete-ok.json" -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "{\"password\":\"$PW\",\"userId\":\"retdel\",\"email\":\"retdel@example.com\"}" $API/user/delete-account)
echo "계정 삭제 응답 $code: $(head -c 160 "$VM_EVIDENCE_DIR/delete-ok.json")"
check "계정 행이 사라짐" 0 "$(sql "SELECT COUNT(*) FROM \"user\" WHERE id=$UID_")"
check "본인 행(삭제 표시 포함)이 사라짐" 0 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE \"ownerId\"=$UID_")"
check "타인 행은 그대로" retdel-a3 "$(sql "SELECT id FROM ai_artifact WHERE id LIKE 'retdel-%'")"
sql "DELETE FROM ai_artifact WHERE id LIKE 'retdel-%'" >/dev/null
echo "결과: PASS=$ok FAIL=$bad"
exit $((bad > 0))
