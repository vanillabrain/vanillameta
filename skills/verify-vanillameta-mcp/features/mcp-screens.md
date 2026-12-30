# Show artifacts as a screen inside the AI host

## Sub-features
`vm_get_artifact` and `vm_list_artifacts` always answer as text. Two kinds of MCP client can also get a screen:

- An MCP Apps host. With `artifacts:read` the server offers `resources` at `initialize`. `tools/list` gives `vm_get_artifact` `_meta.ui.resourceUri` = `ui://vanillameta/screen/vm_get_artifact` and `vm_list_artifacts` `ui://vanillameta/screen/vm_list_artifacts`; no other tool has `_meta`. Both addresses serve the same HTML page of type `text/html;profile=mcp-app` with a Content-Security-Policy that allows only hashed scripts. The page picks the screen by the result's shape (an `items` list or one artifact). It is built from `backend-api/mcp-view` into the backend image. On that page each listed artifact has «열기», which asks the host to call `vm_get_artifact` for its id, and an artifact opened that way has «목록으로», which redraws the last list without a call. A refused or failed open shows «결과를 표시할 수 없습니다.» with «목록으로».
- An A2UI v1.0 renderer. A call whose `_meta` declares the basic catalog (`_meta.a2ui.rendererCapabilities["1.0"].supportedCatalogIds` holding `https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`), or opts in with `_meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/ui"]`, gets the same text plus `_meta["org.a2ui/ui"]`: messages `deleteSurface` then `createSurface` with a data model. The A2UI list has no buttons; their events would need a reserved `a2ui_action` tool this server does not have. The list screen is surface `vm-artifacts`: a `아티팩트 N개` heading (`아티팩트 N개 중 M개` when there are more: the tool returns 50 at a time, most recently updated first), then each title over a caption with its kind, revision and update time.

The text in the data model is defused: markdown images and HTML tags get a zero-width break, so a renderer shows them as text. Nothing else changes, so with the zero-width spaces removed the screen text equals the stored markdown, and `a2ui-check.py` checks exactly that. The markup of an `html` artifact never enters the screen. A failed read has no screen. A client that declares another catalog, or none, gets the text alone. A connection without `artifacts:read` gets no `resources` and `resources/read` answers `Method not found`. Sources: `backend-api/src/mcp-oauth/mcp-server.ts`, `backend-api/src/mcp-oauth/a2ui/`, `backend-api/mcp-view/`.

## How to get to it (user POV)
The person asks the AI host to list their artifacts or open one. A host that supports MCP Apps or A2UI draws the artifact as a screen in the conversation. Any other host shows the text and the link.

## Driving it with Python over MCP
On a kept stack, with one token for reading and writing and one for writing only:

```sh
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) WRITE_ONLY=$(skills/verify-vanillameta-mcp/grant-token.sh artifacts:write) \
  python3 -I skills/verify-vanillameta-mcp/a2ui-check.py
```

It creates a document whose markdown holds an image link and an `<img>` tag, an `html` artifact with a marker, and a sheet whose one cell is an image link, which a declared client must get as a table with the cell backslash-escaped, a 40-column sheet of 60 rows, which must still get a table cut to 10 rows, and a bar chart, which a declared client must get as «막대 차트» and a values table with no image. It runs the checks above, deletes all five, and counts that deletion as a check. A run stopped by an exception still deletes them on exit. The proof is `RESULT: PASS=24 FAIL=0` and exit code 0. `$VM_EVIDENCE_DIR/a2ui/a2ui-live.json` keeps the declared-client result and the served page.

To press the buttons, draw the served page in Chromium inside the verification host `open-host/`. It has no CSP of its own and forwards the page's `tools/call` to the stack with the token:

```sh
(cd backend-api/mcp-view && npm ci)   # once, for esbuild and ext-apps
vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) node skills/verify-vanillameta-mcp/open-check.mjs
```

It creates one document, one sheet and one chart, then: the list shows one «열기» per item; «열기» draws the document after exactly one `vm_get_artifact` call for its id; «목록으로» redraws the list with no call; two presses in one task send one call; an id the caller does not own is refused by the server and shows «결과를 표시할 수 없습니다.» with «목록으로»; an artifact opened directly has no «목록으로»; a sheet of 55 rows shows its header and cells as written (markdown, links and tags in cells stay text), only the first 50 rows, and «전체 55행 중 처음 50행입니다.»; a chart is drawn as one loaded 640-pixel SVG image (`data:` URL) with «막대 차트» and its values table under it; a host without `serverTools` gets no «열기»; nothing is requested outside the host. The proof is `RESULT: PASS=18 FAIL=0`. Screenshots and the forwarded calls are in `$VM_EVIDENCE_DIR/open/`. It deletes what it made before exiting.

## Gotchas
- `a2ui-check.py` proves what the server sends. `open-check.mjs` draws the page, but in our own host, not in a third-party MCP Apps host such as Claude Desktop, and nothing here draws the A2UI branch in a third-party renderer.
- The «unowned id» case uses a random id inside a list the host makes up; it proves the server refuses, not how another member's artifact behaves.
- Each `grant-token.sh` call adds an active grant. They stay until disconnected or the stack is recreated.
- `resources/read` serves about 1.3 MB of HTML. Do not print it to a terminal.
