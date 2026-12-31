# VanillaMeta MCP artifacts verification map

This directory is the maintained source for verifying how an AI host creates artifacts through MCP and how a person opens them. Read this index, then the matching feature file.

## Baseline preconditions

- A Compose stack started by this run with `launch.sh` (`SKILL.md`, Launch). Recipes restore its variables with `vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"`.
- `doctor.sh` prints no FAIL line.
- The seeded user `guest` with password `Admin!@12` is the admin of the organization `VanillaMeta`, which the default install creates at startup. `scripts/verify/mcp-artifacts-e2e.sh`, which `launch.sh` runs, and `grant-token.sh` create an organization named `Verification` only when `guest` has none, as on a stack started with `BOOTSTRAP_ADMIN_USER_ID=`.
- Sharing needs a second member: `add-member.sh` adds `retshare`.
- Playwright and Chromium for the browser steps: `frontend-web/node_modules` exists in the checkout and Chromium is installed (`cd frontend-web && npx playwright install chromium`). A fresh worktree has no `node_modules`.
- Run the recipes from the repository root. Prefix node commands with `env -u NODE_OPTIONS` when the shell preloads a file that does not exist.
- A kept stack ends `launch.sh` with no active grant, because the revoke race revokes them all. Recipes that call MCP get a new token from `grant-token.sh`.
- Never drive a stack this run did not start.

## Driving conventions

- Prefer ARIA roles and accessible names over CSS selectors. Run the browser with `locale: 'en-US'` so labels match the English strings.
- Treat HTTP status and response bodies as supporting evidence only. The proof is what the browser shows and what the database holds.
- Start each recipe from the baseline state. Restore nothing by hand. Recreate the stack instead.

## Proof and skip reporting

- Capture the action and the resulting state.
- Browser proof is a screenshot with the artifact title visible.
- Write proof adds a second read of the stored value through `GET $VM_API_URL/ai-artifacts/<id>`.
- Report an unreachable path with the attempted command and the unmet precondition.

| Feature | File | Prerequisite |
| --- | --- | --- |
| Connect an AI host and choose permissions | [connect-and-consent.md](connect-and-consent.md) | organization membership |
| Create, update and delete artifacts over MCP | [write-artifacts.md](write-artifacts.md) | an approved grant with `artifacts:write` |
| Change one board of a design over MCP | [design.md](design.md) | grants with `artifacts:read` and `artifacts:write` |
| Open an artifact in the browser | [view-artifacts.md](view-artifacts.md) | at least one artifact of the kind |
| Keep artifacts across a restart and an upgrade | [survive-restart.md](survive-restart.md) | a kept stack with artifacts |
| Refuse a write while the connection is being revoked | [revoke-while-writing.md](revoke-while-writing.md) | an approved grant |
| Delete an account together with its AI artifacts | [delete-account.md](delete-account.md) | a kept stack with the seeded `guest` user |
| Share an AI artifact with teammates | [sharing.md](sharing.md) | a second organization member (`add-member.sh`) |
| Open an AI artifact by a link, without an account | [public-link.md](public-link.md) | a second organization member (`add-member.sh`) |
| Share over MCP and talk in comments | [team-share.md](team-share.md) | a second organization member (`add-member.sh`) and grants for both accounts |
| Look at earlier versions of an AI artifact | [version-history.md](version-history.md) | an artifact updated at least once |
| Show an artifact as a screen inside the AI host | [mcp-screens.md](mcp-screens.md) | grants with `artifacts:read` and with only `artifacts:write` |
