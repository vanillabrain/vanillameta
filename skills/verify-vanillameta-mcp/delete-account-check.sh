#!/usr/bin/env bash
# Proves that deleting an account over the API also removes the person's AI artifacts, their earlier versions,
# their shares and the shares they received, on a kept stack, and leaves another person's rows alone.
# Usage: delete-account-check.sh        Needs open signup (SIGNUP_MODE=open, or SIGNUP_MODE unset with NODE_ENV not prod) and the seeded guest user.
# Removes its own test account and rows before it starts and when it exits, including after an abort.
set -uo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/env.sh"
mine=(--filter "label=com.docker.compose.project=$VM_PROJECT")
pg=$(docker ps "${mine[@]}" --filter label=com.docker.compose.service=postgres -q | head -1)
sql() { docker exec "$pg" psql -U vanillameta -d vanillameta -At -c "$1"; }
ok=0; bad=0
check() { if [ "$2" = "$3" ]; then echo "PASS: $1 ($3)"; ok=$((ok+1)); else echo "FAIL: $1 (기대 $2, 실제 $3)"; bad=$((bad+1)); fi; }
leftovers() {
  sql "DELETE FROM ai_artifact_share WHERE \"artifactId\" LIKE 'retdel-%'" >/dev/null 2>&1
  sql "DELETE FROM ai_artifact_version WHERE \"artifactId\" LIKE 'retdel-%'" >/dev/null 2>&1
  sql "DELETE FROM ai_artifact WHERE id LIKE 'retdel-%'" >/dev/null 2>&1
  sql "DELETE FROM \"user\" WHERE \"userId\"='retdel'" >/dev/null 2>&1
}
abort() { echo "FAIL: $1"; echo "결과: PASS=$ok FAIL=$((bad+1))"; exit 1; }
[ -n "$pg" ] || abort "postgres 컨테이너를 찾지 못함 ($VM_PROJECT)"
trap leftovers EXIT
leftovers
API=$VM_API_URL
PW='Verify!@12abc'
signup=$(curl --max-time 30 -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d "{\"userId\":\"retdel\",\"password\":\"$PW\",\"email\":\"retdel@example.com\"}" "$API/login/signup")
case "$signup" in 200|201) echo "PASS: 가입 ($signup)"; ok=$((ok+1)) ;; *) abort "가입 응답 $signup (가입이 닫혀 있거나 요청 제한에 걸렸을 수 있음)" ;; esac
TOKEN=$(curl --max-time 30 -s -H 'Content-Type: application/json' -d "{\"userId\":\"retdel\",\"password\":\"$PW\"}" $API/login/signin | python3 -c 'import sys,json;print(json.load(sys.stdin).get("accessToken",""))')
[ -n "$TOKEN" ] || abort "로그인 토큰을 받지 못함"
echo "PASS: 로그인 토큰 발급"; ok=$((ok+1))
UID_=$(sql "SELECT id FROM \"user\" WHERE \"userId\"='retdel'")
OTHER=$(sql "SELECT id FROM \"user\" WHERE \"userId\"='guest'")
[ -n "$UID_" ] && [ -n "$OTHER" ] || abort "retdel 또는 guest 사용자 행이 없음"
check "대상은 조직 소속이 없음" 0 "$(sql "SELECT COUNT(*) FROM enterprise_membership WHERE \"userId\"=$UID_")"
now=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
for spec in "a1:$UID_:" "a2:$UID_:$now" "a3:$OTHER:"; do
  IFS=: read -r id owner trashed <<<"$spec"
  del=$([ -n "$trashed" ] && echo "'$now'" || echo NULL)
  sql "INSERT INTO ai_artifact (id,\"ownerId\",kind,title,content,revision,\"createdAt\",\"updatedAt\",\"deletedAt\") VALUES ('retdel-$id',$owner,'document','t-$id','{\"markdown\":\"# x\"}',1,'$now','$now',$del)" >/dev/null
done
check "시작 행: 본인 2(삭제 표시 1 포함) + 타인 1" 3 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE id LIKE 'retdel-%'")"
# Earlier versions of the person's a1 and of guest's a3. a1 shared with guest, and guest's a3 shared with the person.
for id in a1 a3; do
  sql "INSERT INTO ai_artifact_version (\"artifactId\",revision,title,content,\"savedAt\") VALUES ('retdel-$id',1,'t-$id-v1','{\"markdown\":\"# v1\"}','$now')" >/dev/null
done
sql "INSERT INTO ai_artifact_share (\"artifactId\",\"recipientId\",\"ownerAuthVersion\",\"recipientAuthVersion\",\"createdAt\") VALUES ('retdel-a1',$OTHER,0,0,'$now'),('retdel-a3',$UID_,0,0,'$now')" >/dev/null
shares() { sql "SELECT COUNT(*) FROM ai_artifact_share WHERE \"artifactId\" LIKE 'retdel-%'"; }
versions() { sql "SELECT string_agg(\"artifactId\", ',' ORDER BY \"artifactId\") FROM ai_artifact_version WHERE \"artifactId\" LIKE 'retdel-%'"; }
check "시작 공유: 보낸 1 + 받은 1" 2 "$(shares)"
check "시작 이전 버전: 본인 a1 + 타인 a3" retdel-a1,retdel-a3 "$(versions)"
code=$(curl --max-time 30 -s -o "$VM_EVIDENCE_DIR/delete-wrong.json" -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"password":"wrong-password-1","userId":"retdel","email":"retdel@example.com"}' "$API/user/delete-account")
echo "틀린 비밀번호 응답 $code: $(head -c 160 "$VM_EVIDENCE_DIR/delete-wrong.json")"
check "틀린 비밀번호 응답 본문" Unauthorized "$(tr -d '"[:space:]' <"$VM_EVIDENCE_DIR/delete-wrong.json")"
check "틀린 비밀번호 뒤에도 행 3개" 3 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE id LIKE 'retdel-%'")"
check "틀린 비밀번호 뒤에도 계정이 남음" 1 "$(sql "SELECT COUNT(*) FROM \"user\" WHERE id=$UID_")"
check "틀린 비밀번호 뒤에도 공유 2개" 2 "$(shares)"
check "틀린 비밀번호 뒤에도 이전 버전 그대로" retdel-a1,retdel-a3 "$(versions)"
code=$(curl --max-time 30 -s -o "$VM_EVIDENCE_DIR/delete-ok.json" -w '%{http_code}' -X DELETE -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "{\"password\":\"$PW\",\"userId\":\"retdel\",\"email\":\"retdel@example.com\"}" "$API/user/delete-account")
echo "계정 삭제 응답 $code: $(head -c 160 "$VM_EVIDENCE_DIR/delete-ok.json")"
check "계정 삭제 응답 본문" success "$(tr -d '"[:space:]' <"$VM_EVIDENCE_DIR/delete-ok.json")"
check "계정 행이 사라짐" 0 "$(sql "SELECT COUNT(*) FROM \"user\" WHERE id=$UID_")"
check "본인 행(삭제 표시 포함)이 사라짐" 0 "$(sql "SELECT COUNT(*) FROM ai_artifact WHERE \"ownerId\"=$UID_")"
check "타인 행은 그대로" retdel-a3 "$(sql "SELECT id FROM ai_artifact WHERE id LIKE 'retdel-%'")"
check "보낸 공유와 받은 공유가 모두 사라짐" 0 "$(shares)"
check "본인 이전 버전만 사라지고 타인 것은 남음" retdel-a3 "$(versions)"
echo "결과: PASS=$ok FAIL=$bad"
exit $((bad > 0))
