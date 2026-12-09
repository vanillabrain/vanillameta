# Show artifacts as a screen inside the AI host

## Sub-features
`vm_get_artifact` and `vm_list_artifacts` always answer as text. Two kinds of MCP client can also get a screen:

- An MCP Apps host. With `artifacts:read` the server offers `resources` at `initialize`. `tools/list` gives `vm_get_artifact` `_meta.ui.resourceUri` = `ui://vanillameta/screen/vm_get_artifact` and `vm_list_artifacts` `ui://vanillameta/screen/vm_list_artifacts`; no other tool has `_meta`. Both addresses serve the same HTML page of type `text/html;profile=mcp-app` with a Content-Security-Policy that allows only hashed scripts. The page picks the screen by the result's shape (an `items` list or one artifact). It is built from `backend-api/mcp-view` into the backend image.
- An A2UI v1.0 renderer. A call whose `_meta` declares the basic catalog (`_meta.a2ui.rendererCapabilities["1.0"].supportedCatalogIds` holding `https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`), or opts in with `_meta["io.modelcontextprotocol/clientCapabilities"].extensions["org.a2ui/ui"]`, gets the same text plus `_meta["org.a2ui/ui"]`: messages `deleteSurface` then `createSurface` with a data model. The list screen is surface `vm-artifacts`: a `최근 아티팩트 N개` heading (the tool returns at most the 50 most recently updated), then each title over a caption with its kind, revision and update time.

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

It creates a document whose markdown holds an image link and an `<img>` tag, and an `html` artifact with a marker, runs the checks above, deletes both, and counts that deletion as a check. A run stopped by an exception still deletes them on exit. The proof is `RESULT: PASS=21 FAIL=0` and exit code 0. `$VM_EVIDENCE_DIR/a2ui/a2ui-live.json` keeps the declared-client result and the served page.

## Gotchas
- This proves what the server sends. It does not draw the page or the A2UI screen in a real host. The page's own behaviour is covered by the tests in `backend-api/mcp-view/test`.
- Each `grant-token.sh` call adds an active grant. They stay until disconnected or the stack is recreated.
- `resources/read` serves about 1.3 MB of HTML. Do not print it to a terminal.
