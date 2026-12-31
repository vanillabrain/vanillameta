# Change one board of a design over MCP

## Sub-features
A `design` holds 1 to 20 boards, each a `<section>` of its own size (`docs/architecture/design-boards.md`). An AI sends only the boards that change, in `boards` of `vm_update_artifact`: `put` (complete sections; a known id is replaced in place, a new one goes to the end), `remove` and `order` (ids). The server cuts them into the saved text, so every other board stays the same to the letter. `vm_get_artifact` lists the boards, and with `board` its content holds only that one.

## How to get to it (user POV)
The person asks the AI host for a poster, then for changes to one draft. The host says which draft it changed. The person opens the link and sees the drafts side by side.

## Driving it with curl over MCP
Define `mcp`, `text` and `TOKEN` as in [write-artifacts.md](write-artifacts.md). The bodies are made with python, because a board is full of quotes.

```sh
call() { python3 -c 'import json,sys;print(json.dumps({"name":sys.argv[1],"arguments":json.loads(sys.argv[2])}))' "$1" "$2"; }
args() { python3 - "$@" <<'PY'
import json, sys
what, id, revision = (sys.argv[1:] + ["", "1"])[:3]
board = lambda b, words: f'<section id="{b}" data-name="{b} draft" data-width="1080" data-height="1350"><style>h1{{font-size:96px}}</style><h1>{words}</h1></section>'
base = {"id": id, "expectedRevision": int(revision)}
print(json.dumps({
  "create": {"kind": "design", "title": "Maint Design", "content": {"html": "\n\n".join(board(b, b) for b in ("b1", "b2", "b3"))}},
  "change": {**base, "boards": {"put": board("b2", "changed")}},
  "add": {**base, "boards": {"put": board("b4", "new")}},
  "remove": {**base, "boards": {"remove": ["b3"], "order": ["b4", "b1", "b2"]}},
  "refused": {**base, "boards": {"put": board("b2", "<video></video>")}},
}[what]))
PY
}
mcp tools/call "$(call vm_create_artifact "$(args create)")" | text                 # id, revision 1, url
mcp tools/call "$(call vm_get_artifact '{"id":"<id>"}')" | text > before.json       # boards: b1, b2, b3 with their sizes
mcp tools/call "$(call vm_update_artifact "$(args change <id> 1)")" | text          # revision 2, changed b2, kept 2
mcp tools/call "$(call vm_get_artifact '{"id":"<id>"}')" | text > after.json
python3 -c 'import json,re;t=lambda f:re.findall(r"<section.*?</section>",json.load(open(f))["content"]["html"],re.S);a,b=t("before.json"),t("after.json");print([x==y for x,y in zip(a,b)])'   # [True, False, True]
mcp tools/call "$(call vm_update_artifact "$(args change <id> 1)")" | text          # isError, revision mismatch
mcp tools/call "$(call vm_update_artifact "$(args refused <id> 2)")" | text         # isError, boards: b2: <video> is not allowed
mcp tools/call "$(call vm_update_artifact "$(args add <id> 2)")" | text             # revision 3, added b4, kept 3
mcp tools/call "$(call vm_update_artifact "$(args remove <id> 3)")" | text          # revision 4, removed b3, kept 3
mcp tools/call "$(call vm_get_artifact '{"id":"<id>","board":"b9"}')" | text        # isError, names b4, b1 and b2
```

Open `$VM_WEB_URL/ai-artifacts/<id>` as the person: three drafts stand in a row, `b4 draft` first.

## Gotchas
- `boards` together with `content`, or on another kind, is refused with the reason, and nothing is saved.
- `order` names every board that is left, the new ones too.
- A refusal gives the first three reasons in at most 300 characters.
- `kept` counts the boards whose text is the same. A new order alone changes no board: it answers with nothing changed and `reordered: true`.
