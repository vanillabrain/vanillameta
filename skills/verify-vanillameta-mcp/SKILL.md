---
name: verify-vanillameta-mcp
description: Drive the VanillaMeta Docker Compose stack with Postgres to prove that an AI host can connect over MCP, create html, document, sheet and chart artifacts, get them back as MCP Apps or A2UI screens, and that a person can open, share, page through earlier versions of and delete them in the browser. Use for changes to the MCP OAuth flow, the ai_artifact, ai_artifact_share or ai_artifact_version tables or migrations, artifact sharing or version history, the MCP artifact screens, the artifact viewer, or the compose quickstart. Use verify-vanillameta for the SQLite dev servers.
---

# verify-vanillameta-mcp

Surface: the Compose stack (frontend, backend, Postgres) built from this checkout, the MCP endpoint `POST $VM_API_URL/mcp`, and the viewer at `$VM_WEB_URL/ai-artifacts/<id>`. Read `features/README.md`, then only the feature file you need.

Every helper finds the repository root itself, so you can run it from any directory. One run at a time: the helpers share one state file.

## Launch

```sh
skills/verify-vanillameta-mcp/launch.sh            # web on 3710; the API is 3710/v1 through the web proxy
skills/verify-vanillameta-mcp/launch.sh 3720       # another web port
```

Set `VM_COLIMA_PROFILE=<profile>` first when Docker runs in a colima profile.

`launch.sh` refuses to start when the web port already has a listener. Compose publishes only that port; the API and Postgres stay inside Docker. On this machine 3000 belongs to another stack. It names the run `vm-artifacts-verify-<time>`, records the run in `~/.cache/vanillameta-verify/current.env`, then runs `scripts/verify/mcp-artifacts-e2e.sh` with `KEEP=1`. That script starts from an empty volume, builds, runs the scripted OAuth flow, creates the four artifact kinds, checks them in a browser, recreates every container, checks again, and runs the revoke race. A cold run takes about 10 minutes.

It is ready when the last lines read `결과: PASS=<n> FAIL=0` and `KEEP=1: 스택을 남겼습니다`. A FAIL line is a failure of the proof, not of the launch. The log is `$VM_EVIDENCE_DIR/run.log`, and `VM_EVIDENCE_DIR` is in the state file.

Before a build, check the Docker disk. One build adds about 3.5 GB: `colima ssh -p <profile> -- df -h /var/lib/docker`. Browser checks need `frontend-web/node_modules` (a fresh worktree has none) and Chromium: `cd frontend-web && npx playwright install chromium`. When the shell preloads a missing `NODE_OPTIONS` file, start with `env -u NODE_OPTIONS skills/verify-vanillameta-mcp/launch.sh`.

## Doctor

```sh
skills/verify-vanillameta-mcp/doctor.sh
```

It restores the run from the state file, so it works in a new shell. It checks that the three containers of your project run, that Docker maps the web port to your web container, API health through the web proxy, the web root, that unauthenticated `/mcp` answers 401, that `ai_artifact` exists with its 15 columns, and that `ai_artifact_share`, `ai_artifact_link`, `ai_artifact_version`, `ai_artifact_turn`, `ai_artifact_entry` and `ai_artifact_week` exist. It also prints the processes that listen on the web port. Run it before every drive and again after any failed drive.

Doctor cannot prove that `localhost:<port>` reaches your containers. If a host process holds the port, Docker still reports your mapping and a second VanillaMeta server can answer the HTTP checks. The launch-time port check is the protection. If the INFO line names a process that is not your Docker VM, stop and investigate. In a colima profile the listener is `ssh`. Docker Desktop shows `com.docker.backend`.

## Drive

Full proof: Launch. Single feature on the kept stack: the recipe in `features/`. Shared setup for those recipes:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"        # restores VM_API_URL, VM_WEB_URL, VM_EVIDENCE_DIR
JWT=$(curl --max-time 30 -s -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts"        # {"items":[{id,kind,title,...}]}
```

The seeded `guest` user is the admin of the organization `VanillaMeta`, which the default install creates at startup. A consent screen needs that membership. The e2e script that `launch.sh` runs, and `grant-token.sh`, create one named `Verification` only when `guest` has none. That script also revokes every grant in its last step, so a kept stack has no active grant. Get a token for MCP calls with `grant-token.sh` (see Helpers).

## Evidence

Everything lands in `$VM_EVIDENCE_DIR`, outside the repo: `run.log`, `metadata.json`, `tools.json`, `consent-review.json`, `read-*.json`, `race-response.json`, and the `render-fresh/` and `render-restarted/` screenshots from `launch.sh`, plus `revoke-race/`, `a2ui/` and `share-history/` from the helpers below. Prove the action and the resulting state. A passing HTTP status alone is not proof.

- Artifact proof is the MCP call response, the REST read of the same id, and the browser screenshot of `/ai-artifacts/<id>`.
- A chart passes only if the canvas holds coloured data pixels. Axes and labels are grey and do not count.
- Write-revoke proof is the response text, the row count before and after, and a 401 on the next call.
- `consent-review.json` holds a one-time review token. Do not attach it outside this machine.

## Cleanup

```sh
skills/verify-vanillameta-mcp/cleanup.sh
```

It removes the containers, network and volumes of the recorded project and nothing else. It refuses any name that does not start with `vm-artifacts-verify-`, and it fails when it finds nothing to remove, so a lost state file cannot look like success. It never touches evidence, images, or other stacks (`vm-demo1123-*`, other colima profiles). Never reuse the name of an existing stack as `VM_PROJECT`. Never run `docker system prune`. Delete your own `vm-artifacts-verify-*` images only when the disk is full and the user agrees. Run cleanup after a failed run as well.

## Helpers

- `launch.sh`, `doctor.sh`, `restart.sh` and `cleanup.sh`, shown in the sections and recipes. `env.sh` restores the run variables. The scripts source it, and recipes load it with `vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"`, which works in zsh and bash and stops at the first error.
- `restart.sh` recreates every container with the same ports and MCP addresses, then waits for the API.
- `consent-check.mjs` opens the consent screen as `guest` and checks the preselected permissions. It never approves.

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/consent node skills/verify-vanillameta-mcp/consent-check.mjs
```

Against the demo overlay (`compose.demo.yml`, web 3000 and API 4000), pass `WEB=http://localhost:3000 API=http://localhost:4000/v1`. With the default `API` (`$WEB/v1`) the helper reaches `/mcp-oauth/authorize` through port 3000, and the public guard's Host check answers 403 because `MCP_PUBLIC_API_URL` names port 4000. Separately, the consent step checks that the request Origin is the configured web address, so open the web at `localhost`, not `127.0.0.1`.

- `grant-token.sh` approves a new MCP connection as `guest` over REST on a kept stack and prints the access token, which lives 10 minutes. The optional argument is the space-separated scope list, default `artifacts:read artifacts:write`. It creates the `Verification` organization when `guest` has none. Every call adds an active grant. `VM_USER` and `VM_PASSWORD` approve for another account instead.

```sh
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh)                    # read and write
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh "artifacts:read")   # read only
```

- `delete-account-check.sh` signs up a test user, seeds artifact, version and share rows, deletes the account through the API and checks the rows. It cleans up after itself, also when it aborts. See `features/delete-account.md`.

```sh
skills/verify-vanillameta-mcp/delete-account-check.sh
```

- `revoke-race-check.sh` races a write against the real disconnect endpoint and prints `RESULT: PASS=11 FAIL=0`. See `features/revoke-while-writing.md`.

```sh
skills/verify-vanillameta-mcp/revoke-race-check.sh
```

- `add-member.sh` makes the test user `retshare` an `editor` in `guest`'s organization and prints its account id. `share-history-check.mjs` then drives version history, sharing and deletion in a browser as `guest` and `retshare`. See `features/sharing.md` and `features/version-history.md`.

```sh
skills/verify-vanillameta-mcp/add-member.sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) && TOKEN=$TOKEN env -u NODE_OPTIONS WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/share-history node skills/verify-vanillameta-mcp/share-history-check.mjs
```

- `web-edit-check.mjs` makes a document, sheet, web page and each chart type by hand in a browser, then shares, comments, replies and edits, with one AI edit in between to force a conflict. Needs `retshare` and one token:

```bash
K=skills/verify-vanillameta-mcp
TOKEN=$($K/grant-token.sh) WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/web-edit node $K/web-edit-check.mjs
```

- `restore-check.mjs` restores earlier revisions on screen and over MCP, reads the result as the owner and as `retshare`, and compares the time with an update of the same size. Needs `retshare` and two tokens:

```sh
K=skills/verify-vanillameta-mcp
OWNER=$($K/grant-token.sh "artifacts:read artifacts:write artifacts:share artifacts:restore") NARROW=$($K/grant-token.sh) WEB=$VM_WEB_URL API=$VM_API_URL SHOTS=$VM_EVIDENCE_DIR/restore node $K/restore-check.mjs
```

- `public-link-check.mjs` makes, republishes, replaces and revokes the public link of an artifact in a browser and opens it without an account. Needs `retshare` and no token. See `features/public-link.md`.
- `html-script-check.mjs` checks what an html artifact's own scripts can do, in chromium, firefox and webkit: the page works, it cannot read the app, and its requests, form posts and navigations reach no local sink. Needs `TOKEN` and `retshare` (see `features/view-artifacts.md`). `CONTROL_ONLY=1` runs without the stack.
- `team-share-check.mjs` resolves `@modelcontextprotocol/client` from `backend-api/node_modules`, so install the host-side dependencies first (`npm run install:all`; Docker launch does not create them). It connects two accounts with the official MCP client, shares an HTML artifact, comments from both sides, then opens the same conversation in a browser and revokes. See `features/team-share.md`.

- `a2ui-check.py` checks what `vm_get_artifact` and `vm_list_artifacts` send to MCP Apps hosts, A2UI renderers and plain clients. `open-check.mjs` draws the served MCP Apps page in Chromium inside a small host (`open-host/`) and presses «열기» and «목록으로». See `features/mcp-screens.md`.

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) WRITE_ONLY=$(skills/verify-vanillameta-mcp/grant-token.sh artifacts:write) python3 -I skills/verify-vanillameta-mcp/a2ui-check.py
(cd backend-api/mcp-view && npm ci)   # once, for the host bundle
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) node skills/verify-vanillameta-mcp/open-check.mjs
```

- `scripts/verify/artifact-render-check.mjs` judges one or more artifact pages in a browser. Its input is the `ITEMS` JSON used in the feature recipes.

## Gotchas

- `env.sh` prefers variables already exported in the shell over the state file. After a new `launch.sh` in a terminal that kept an earlier run, open a new shell or run `unset VM_PROJECT VM_WEB_URL VM_API_URL VM_EVIDENCE_DIR` first.
- The state file records only the project, the two URLs, the evidence directory and the colima profile. Any other Compose override you set at launch is not restored, so set it again in the shell that runs `restart.sh`.
- Request the API with the exact host of `VM_API_URL`. The `/mcp` and `mcp-oauth` endpoints compare the `Host` header with it, so `127.0.0.1` against a `localhost` URL answers 403.
- The revoke probe of `launch.sh` holds the user row lock for 10 seconds, and `revoke-race-check.sh` for 8. Do not write through the same account while either runs.
- In a colima profile without a Docker credential helper, `env.sh` points `DOCKER_CONFIG` at an empty directory under `~/.cache/vanillameta-verify/`. Do not read or edit `~/.docker/config.json`.
