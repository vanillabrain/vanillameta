# Delete an account together with its AI artifacts

## Sub-features
A person who is not in any organization deletes their own account with their password. The same transaction removes every `ai_artifact` row they own, including rows marked deleted. Rows of other people stay. A wrong password changes nothing. An account that still belongs to an organization is refused and its rows stay. That case is covered by `backend-api/src/user/user.service.spec.ts`, not by the script below.

## How to get to it (user POV)
There is no screen for it today. The web app has no account settings page that deletes an account, and nothing in `frontend-web/src` calls the API function `deleteUser`. A person, or an operator on their behalf, reaches it only through `DELETE /user/delete-account` with the access token and a body that holds `userId`, `email` and the `password`. The account must have left its organization first. Staff departure does not delete the account.

## Driving it with curl and psql
```sh
skills/verify-vanillameta-mcp/delete-account-check.sh
```

The script signs up a standalone user `retdel`, inserts two artifact rows for it (one marked deleted) and one for `guest`, then calls the real delete endpoint twice. Seeding the rows with SQL is setup. The deletion under test goes through the API. The proof is its last line `결과: PASS=11 FAIL=0` and exit code 0. The checks are: signup 201, a login token, no organization membership, three starting rows, the wrong-password body `Unauthorized`, three rows and the account still there after it, the delete body `success`, the account row gone, no row left for that owner, and the `guest` row still there. A failed check or an aborted step ends with `FAIL=<n>` in that line and exit code 1.

The script removes any `retdel` account and `retdel-*` rows before it starts and again when it exits, also when it is stopped half way. It leaves the stack running.

## Gotchas
- Signup must be open. It is open when `SIGNUP_MODE=open`, or when `SIGNUP_MODE` is unset and `NODE_ENV` is not `prod`. The Compose stack runs with `NODE_ENV: dev` and no `SIGNUP_MODE`, so it is open. `invite`, `closed`, an unknown value, or an unset `SIGNUP_MODE` with `NODE_ENV=prod` refuse it, and the script stops at its first step with `가입 응답 <code>`.
- Signup is limited to 10 requests per minute and sign-in to 20, so a run repeated within seconds can stop on 429.
- The script needs the seeded `guest` user to exist. It does not need `guest` to have an organization.
- The helper talks to Postgres as user and database `vanillameta`, the Compose defaults. A stack launched with other `DB_USERNAME` or `DB_NAME` values needs the script edited.
- The script seeds rows with SQL because creating them over MCP needs an organization member, and a member cannot delete the account. Deleting after leaving the organization is not covered here.
- A wrong password answers HTTP 200 with the body `Unauthorized`. Read the body and the row count, not the status.
- If a shell preloads a missing `NODE_OPTIONS` file, run node-based steps through `env -u NODE_OPTIONS`.
