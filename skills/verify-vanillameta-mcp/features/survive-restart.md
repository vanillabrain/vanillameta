# Keep artifacts across a restart and an upgrade

## Sub-features
Artifacts live in four Postgres tables: `ai_artifact` holds the current revision, `ai_artifact_version` the revisions an update replaced, `ai_artifact_share` who it is shared with, and `ai_artifact_link` its public link. They and the OAuth grants sit on the `postgres-data` volume, so they survive recreating every container. The Compose quickstart runs with `NODE_ENV: dev`, creates the tables by entity synchronisation, and has no `migrations` table. `restart.sh` recreates the same images without a rebuild, so it does not run a migration.

The upgrade path starts with four migrations, and later ones add columns: `AddAiArtifact1793550000000` creates `ai_artifact`, `AddAiArtifactShare1793620000000` adds `ai_artifact_share`, `AddAiArtifactVersion1793630000000` adds `ai_artifact_version` and `AddAiArtifactLink1793650000000` adds `ai_artifact_link` (`backend-api/src/migrations/postgres/`). Production runs `npm run migration:run:prod`, which records them. Only the opt-in spec below runs the first one against a real Postgres; it creates `ai_artifact` on a database that predates it, runs once, and keeps existing rows. The later three are covered by `ai-artifact-share-migration.spec.ts`, `ai-artifact-version-migration.spec.ts` and `ai-artifact-link-migration.spec.ts` (with the published revision that `AddAiArtifactLinkPublished1793730000000` adds), which compare the migration's table with the entity through a mocked query runner and run in the normal backend tests. No recipe here runs them against a real Postgres.

## How to get to it (user POV)
The operator restarts or upgrades the stack. The links the AI host handed out still open the same content.

## Driving it with Docker and psql
Restart on a kept stack and compare the list, every artifact body and every version list before and after. The stack needs at least one artifact first, and at least one updated artifact for the version comparison to mean anything, so create one with `write-artifacts.md` if the list is empty. `snapshot` stops with a message when a request fails or when there is nothing to compare, so an empty or failed read cannot pass:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
snapshot() {
  local jwt list ids id
  jwt=$(curl --max-time 30 -sf -H 'Content-Type: application/json' -d '{"userId":"guest","password":"Admin!@12"}' "$VM_API_URL/login/signin" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])') || { echo "sign-in failed" >&2; return 1; }
  list=$(curl --max-time 30 -sf -H "Authorization: Bearer $jwt" "$VM_API_URL/ai-artifacts") || { echo "list request failed" >&2; return 1; }
  ids=$(printf '%s' "$list" | python3 -c 'import sys,json;print("\n".join(i["id"] for i in json.load(sys.stdin)["items"]))') || { echo "list parse failed" >&2; return 1; }
  [ -n "$ids" ] || { echo "no artifact to compare, create one first" >&2; return 1; }
  printf '%s\n' "$list"
  while IFS= read -r id; do
    curl --max-time 30 -sf -H "Authorization: Bearer $jwt" "$VM_API_URL/ai-artifacts/$id" || { echo "read of $id failed" >&2; return 1; }; echo
    curl --max-time 30 -sf -H "Authorization: Bearer $jwt" "$VM_API_URL/ai-artifacts/$id/versions" || { echo "versions of $id failed" >&2; return 1; }; echo
  done <<< "$ids"
}
snapshot > "$VM_EVIDENCE_DIR/before-restart.txt" \
  && skills/verify-vanillameta-mcp/restart.sh \
  && skills/verify-vanillameta-mcp/doctor.sh \
  && snapshot > "$VM_EVIDENCE_DIR/after-restart.txt" \
  && diff "$VM_EVIDENCE_DIR/before-restart.txt" "$VM_EVIDENCE_DIR/after-restart.txt" \
  && echo "same list and content after restart"
```

`restart.sh` keeps the ports and the MCP addresses. The list holds `id`, `kind`, `title`, `revision` and `updatedAt` and leaves out the content, so `snapshot` also reads each `GET /ai-artifacts/<id>`, which carries the content, and `GET /ai-artifacts/<id>/versions`. Shares are not compared; `ai_artifact_share` sits on the same volume. The proof is the line `same list and content after restart` and no FAIL line from `doctor.sh`. A 200 from `$VM_WEB_URL/ai-artifacts/<id>` proves nothing, because the web server answers 200 with the app shell for every path. For what a person sees, run the render check from `view-artifacts.md` after the restart. The e2e script does the restart in step 6 and prints `재기동 뒤 web 유지`, `재기동 뒤 document 유지`, `재기동 뒤 sheet 유지` and `재기동 뒤 chart 유지`.

Upgrade of a database from before the table, against a throwaway Postgres:

```sh
docker run -d --name vm-artifacts-verify-pg -e POSTGRES_PASSWORD=verify -p 55432:5432 postgres:17-alpine
until docker exec vm-artifacts-verify-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
cd backend-api && METADATA_DB_TYPE=postgres VM_MIGRATE_PROD_POSTGRES_PORT=55432 VM_MIGRATE_PROD_POSTGRES_PASSWORD=verify \
  env -u NODE_OPTIONS "${NODE26:-/opt/homebrew/bin/node}" node_modules/jest/bin/jest.js --config package.json src/database/ai-artifact-postgres.spec.ts
docker rm -f vm-artifacts-verify-pg
```

Set `NODE26` to a Node 26 binary when `/opt/homebrew/bin/node` does not exist, for example on Linux. Node 24.11 or newer should also fit, untried. The proof is `Tests: 2 passed, 2 total`. A line that also shows `skipped` means the spec did not run. The assertions behind it are `ranMigrations: 1` on the first run, `0` on the second, and the kept row.

## Gotchas
- Run the spec with Node 26, the Homebrew one by default (`NODE26` overrides it), as in the command. On this machine the default `node` is 22, which breaks other specs in this folder. `backend-api/package.json` `engines` says `>=24.11.0 <25`, so a Node 24 should fit too. That was not tried. `env -u NODE_OPTIONS` is for shells whose `NODE_OPTIONS` preloads a file that does not exist.
- Without `VM_MIGRATE_PROD_POSTGRES_PORT` the spec is skipped and jest still exits 0. Read the `skipped` count.
- The spec needs its own throwaway Postgres. Never point it at the compose database.
- Recreating containers keeps volumes. `down -v` deletes the artifacts.
- After a restart the grant count was unchanged and a new login worked (driven live). That fits the fixed dev secrets in `docker-compose.yml` and grants kept in the database, which is an inference from the source. An access token still expires after 10 minutes.
