---
name: verify-artifact-versions-formal
description: Model-check with TLA+ that AI artifact revisions stay correct when MCP writes, the artifact screen's delete and restore and account deletion run at the same time on PostgreSQL. Use for any change to AiArtifactsService create/update/restore/delete, the ai_artifact_version table or MAX_VERSIONS, UserService.deleteUser, or the locking in MCP writes (runAuthorized, lockSourceActor, sourceWriteTransaction).
---

# verify-artifact-versions-formal

Tests run the orders of steps someone wrote down. This check runs every order of SQL statements among two MCP connections, one browser session and one account deletion, and reports any order that breaks a property below.

## What it promises

| Property (`ArtifactVersions.tla`) | In plain words | Harm if broken |
|---|---|---|
| `AccountDeletionLeavesNothing` | After someone deletes their account, none of their artifacts or earlier versions remain. | A deleted person's content stays in the database. |
| `NoOrphanVersion` | No earlier version outlives its artifact, deleted or soft-deleted. | Deleted content can still be read from version rows. |
| `VersionsAreTrue` | Every kept version holds what the artifact really contained at that revision. | The owner restores or reads the wrong content. |
| `RevisionUnique` | No revision number ever stood for two different contents. | One writer silently overwrites another (a lost update). |
| `HistoryComplete` | A live artifact keeps exactly its last `MAX_VERSIONS` replaced revisions. A revision that its own writer went on with (`continues`) is a step of one change and is not kept. | History loses someone's work or grows without bound. |

## Run it

```bash
skills/verify-artifact-versions-formal/check.sh
```

The last line is `RESULT: PASS` or `RESULT: FAIL`. A pass takes about 25 seconds on 10 cores and reports about 4,100,000 distinct states. The script needs [mise](https://mise.jdx.dev) (`brew install mise`). On first use mise installs the pinned Java (`temurin-25`) and TLA+ tools v1.7.4, checking the jar by sha256. These are the same pins `/statechart` uses. Nothing is committed and no `mise.toml` is involved, so no `mise trust` is needed.

Read every result with the pstack `/statechart` skill. On a failure it shows the shortest order of statements that breaks the property, in plain words. On a pass it draws how the system moves between states.

## Does my change touch it?

Coverage, last confirmed against the code at commit `d8ce7dff` (sync commit) with the slides change on top, which added `continues`:

| Model step | Code |
|---|---|
| `LockUser` (MCP) | `backend-api/src/mcp-oauth/mcp-oauth.service.ts` `runAuthorized` → `backend-api/src/database/source-write-lock.ts` `lockSourceActor` (pessimistic_write on the user row, inside `sourceWriteTransaction`, READ COMMITTED). One action for several statements: the token read, the grant lock and organization reads (`checkedGrant`), the user lock, and `assertGradeAllows` in `mcp-server.ts` `safeWrite`. Only the user lock matters to the properties. |
| `LockUser` (account deletion) | `backend-api/src/user/user.service.ts` `lockedAccount` |
| `Create` | `backend-api/src/ai-artifacts/ai-artifacts.service.ts` `create`: `insert(row)` |
| `UpdRead`, `UpdWrite` | `ai-artifacts.service.ts` `update`: `findOneBy` + revision check, conditional `UPDATE` |
| `UpdIns`, `UpdPrune` | `ai-artifacts.service.ts` `keepReplaced`: `insert(AiArtifactVersion)`, then `find` the newest version past `MAX_VERSIONS` and `delete` it and all older ones. Counted, because kept revision numbers have gaps |
| `UpdContinue` | `ai-artifacts.service.ts` `update` with `continues` over a revision whose `updatedBy` is the same person: `keepReplaced` is skipped. Only the web app's `PUT` sends it. MCP and restore never do |
| `ResRead` | `ai-artifacts.service.ts` `restore`: `findOneBy(AiArtifactVersion, {artifactId, revision})`, then the `update` steps with that content. Called by MCP `vm_restore_artifact` (after the user lock) and by `ai-artifacts.controller.ts` restore (no user lock) |
| `DelUpd`, `DelVer` | `ai-artifacts.service.ts` `delete`: conditional `UPDATE ... deletedAt`, `delete(AiArtifactVersion, {artifactId})`. Called by MCP `vm_delete_artifact` (after the user lock) and by `backend-api/src/ai-artifacts/ai-artifacts.controller.ts` delete (no user lock) |
| `DFind`, `DDelArt`, `DDelVer`, `DUser` | `user.service.ts` `deleteUser`: `find(AiArtifact)`, `delete(AiArtifact, {ownerId})`, `delete(AiArtifactVersion, {artifactId: In(ids)})` (`DDelVer` folds the batches of 500), `delete(User)` |
| `MaxVersions` | `MAX_VERSIONS` in `ai-artifacts.service.ts` (100 in code, 1 in the model) |

CI runs the check on every push and pull request that changes one of these files (`.github/workflows/formal-artifact-versions.yml`). When you add a file to this table, add it to that workflow's `paths` too.

Run the check when a diff touches any of those functions, adds a statement that writes `ai_artifact` or `ai_artifact_version`, or adds a new path that writes them (a new controller, job or tool). `git diff d8ce7dff -- <files above>` shows what changed since the sync commit.

## When the code changes on purpose

1. Mirror the change in `ArtifactVersions.tla`. One SQL statement is one action. A statement that waits on a locked row is enabled only when the lock is free, then evaluates its `WHERE` on the committed row. Writes stay in `tx[p]` until `Commit`. An exception is `Abort`: nothing is kept.
2. A new writer path is a new process kind or a new `op` in `Begin`. Say whether it takes the user row lock.
3. Run `check.sh`. If it passes, update the table above and move the sync commit to the commit you checked. Move it only after you have read the covered code at that commit and confirmed every row of the table.

## Pass or real bug?

- `RESULT: FAIL` with `Invariant ... is violated`: take the trace through `/statechart`, then check each step against the table. If every step matches a real statement, it is a bug in the code. Reproduce it on PostgreSQL with two connections the way `backend-api/src/ai-artifacts/ai-artifact-sharing.postgres.spec.ts` holds a row (its `holding` helper) before calling it confirmed. Do not weaken an invariant or the model to make it pass. This repository is public: report a confirmed data-retention bug to the owner privately first, not in an issue, PR or commit message.
- `Deadlock reached`: some process waits forever. Either the model's wait condition is wrong, or the code can deadlock; check lock order (user row, then artifact rows).
- `Error:` from the parser or `unable to fingerprint`: a modeling error, not a finding.

## Shown to fail

Each safeguard was removed from the model once, mirroring a code change, to prove the check can fail:

| Removed | Caught by |
|---|---|
| the user row lock in MCP writes (`lockSourceActor`) | `AccountDeletionLeavesNothing`: a create committed between `find` and `delete` in `deleteUser` survives the account |
| `"deletedAt" IS NULL` in the update `WHERE` | `NoOrphanVersion`: a screen delete commits between the update's read and write, and the update adds a version to a deleted artifact |
| the `MAX_VERSIONS` delete in `keepReplaced` | `HistoryComplete` |
| `revision = :revision` in the update `WHERE`, with the version primary key | `RevisionUnique`: a screen restore reads the current revision, one MCP update commits, and the restore stores other content under the same revision number |
| `revision = :revision` in the update `WHERE` alone | `RevisionUnique`, but only after enough MCP updates commit in between to prune the version row the primary key would have collided with (`MAX_VERSIONS`, 100 in code) |

## Scope and assumptions

- The artifact screen deletes and restores without the user row lock, so the update's `WHERE` (`"deletedAt" IS NULL` and `revision = :revision`) faces real concurrent writers. MCP writes and account deletion are serialized by that lock. A new writer that skips it is where bugs would appear.

- PostgreSQL only. SQLite (`NODE_ENV=local`) runs metadata writes one at a time through `serializeMetadataWork`, so ordering problems cannot arise there.
- One owner, two artifacts (one created during the run), two MCP connections with two transactions each, one browser delete or restore, one account deletion, `MAX_VERSIONS = 1`, `expectedRevision` in 1..3, and a restore only of a revision below `expectedRevision` (any other is refused).
- A statement that waits sees rows committed while it waited. PostgreSQL keeps the start snapshot and rechecks only the rows it waited on. The model may therefore delete rows that PostgreSQL would miss. This matters only for rows inserted during the wait. Today every insert of `ai_artifact` holds the user row lock that `deleteUser` also holds.
- Not modelled: share rows (`ai_artifact_share`, deleted in `delete` and `deleteUser`), `deleteOwnerArtifactFiles`, the membership check that makes `deleteUser` roll back, the read on `delete`'s failure path, titles and request validation. `AiArtifactSharingService` locks the artifact row to share or revoke but writes only share rows, so it adds waits, not data changes.
- If a writer is ever added that inserts `ai_artifact` without the user lock, split `DDelArt` into a start step that records the committed targets and a finish step that waits and rechecks only those rows. Otherwise the model can miss rows PostgreSQL would leave behind.
