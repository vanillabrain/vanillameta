# Delete an account together with its AI artifacts

## Sub-features
A person who is not in any organization deletes their own account with their password. The same transaction removes every `ai_artifact` row they own, including rows marked deleted. Rows of other people stay. A wrong password changes nothing. An account that still belongs to an organization is refused and its rows stay. That case is covered by `backend-api/src/user/user.service.spec.ts`, not by the script below.

## How to get to it (user POV)
Account settings, delete account, enter the password. The API call behind it is `DELETE /user/delete-account` with the access token and the password.

## Driving it with curl and psql
```sh
skills/verify-vanillameta-mcp/delete-account-check.sh
```

The script signs up a standalone user `retdel`, inserts two artifact rows for it (one marked deleted) and one for `guest`, then calls the real delete endpoint twice. Seeding the rows with SQL is setup. The deletion under test goes through the API. The proof is its last line `결과: PASS=7 FAIL=0`: the account row is gone, no row of that owner is left, and the `guest` row is still there. It removes its own test rows at the end and leaves the stack running. An aborted run can leave the `retdel` account and its `retdel-*` rows on a kept stack. `cleanup.sh` removes them with the stack.

## Gotchas
- The script seeds rows with SQL because creating them over MCP needs an organization member, and a member cannot delete the account. Deleting after leaving the organization is not covered here.
- A wrong password answers HTTP 200 with the body `Unauthorized`. Read the body and the row count, not the status.
- If a shell preloads a missing `NODE_OPTIONS` file, run node-based steps through `env -u NODE_OPTIONS`.
