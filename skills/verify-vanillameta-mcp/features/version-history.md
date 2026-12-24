# Look at earlier versions of an AI artifact

## Sub-features
Every update keeps the revision it replaced in `ai_artifact_version`, with its title, content and the time it was saved. The current revision lives only in `ai_artifact`. The latest 100 earlier versions are kept, and older ones are removed. Only the owner can list or open them. A recipient of a share and anyone else gets 404. Deleting the artifact removes its versions. Opening an earlier version only shows it; `Restore this version` makes it the newest one. Sources: `backend-api/src/ai-artifacts/ai-artifacts.service.ts`, `ai-artifact-sharing.service.ts`, and `frontend-web/src/pages/AiArtifacts/VersionHistory.tsx`.

REST, with the owner's login token: `GET /ai-artifacts/<id>/versions` answers `{"items":[{"revision","title","savedAt"}],"limit":100}`, newest first, and `GET /ai-artifacts/<id>/versions/<revision>` answers that revision with `kind` and `content` (driven live).

`POST /ai-artifacts/<id>/versions/<revision>/restore` with `{"expectedRevision": <current>}` saves that revision as a new one and answers its summary. A stale `expectedRevision` answers 409, and anyone but the owner gets 404. Over MCP the same is `vm_restore_artifact`, registered only for a grant with `artifacts:restore`. `restore-check.mjs` drives all of it.

## How to get to it (user POV)
The owner opens the artifact and presses `Version history` in the bar above the body. The panel beside the body lists `Version <n> · <title> · <saved at>`. A click shows that version in place of the body with the line `Viewing version <n> · <title>` and a `Back to the latest` button. An artifact that was never updated shows `No earlier versions yet. Each update keeps what it replaced here.`

## Driving it with curl and Playwright
After `vm_update_artifact` in `write-artifacts.md`, read the versions with the login token `JWT` from that recipe:

```sh
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts/<id>/versions"     # one item, revision 1
curl --max-time 30 -s -H "Authorization: Bearer $JWT" "$VM_API_URL/ai-artifacts/<id>/versions/1"   # the markdown before the update
```

In the browser, `share-history-check.mjs` (see `sharing.md` for the command) covers it. It creates a document with `first words`, updates it to `second words`, opens it as `guest`, opens the panel, clicks the button `/^Version 1 · /` inside the region `Version history`, and expects the status `Viewing version 1 · <title>` and `first words` in `main`. `Back to the latest` must bring back `second words`. At the end it deletes the artifact in the browser and expects `/versions` to answer 404. That 404 alone does not prove the rows are gone, because a deleted artifact answers 404 either way. The row removal is proven by `delete-account-check.sh` and can be read directly with `select count(*) from ai_artifact_version where "artifactId"='<id>'`. Screenshot: `version-1.png`.

## Gotchas
- While an earlier version is shown, the `Version N` line under the title still shows the latest revision. Read the status line, not that line.
- The version list is for the owner only. `share-history-check.mjs` checks that a recipient gets 404 on it.
- The 100-version limit was read from source and not driven.
- `survive-restart.md` compares the version lists before and after a restart.
