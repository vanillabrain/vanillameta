#!/usr/bin/env python3
"""Checks over real HTTP what vm_get_artifact and vm_list_artifacts give each kind of MCP client on a kept stack.

Usage, from the repository root:
  vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
  TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) WRITE_ONLY=$(skills/verify-vanillameta-mcp/grant-token.sh artifacts:write) \
    python3 -I skills/verify-vanillameta-mcp/a2ui-check.py
Prints one PASS or FAIL line per check, then RESULT: PASS=<n> FAIL=<n>, and exits 1 on any failure.
Writes the declared-client result and the served page to $VM_EVIDENCE_DIR/a2ui/a2ui-live.json.
It creates two artifacts and deletes them before the summary, which counts the deletion as a check. A run stopped by an exception still deletes them on exit.
"""

import atexit
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request

API, TOKEN, WRITE_ONLY = os.environ["VM_API_URL"], os.environ["TOKEN"], os.environ["WRITE_ONLY"]
EVIDENCE = os.path.join(os.environ["VM_EVIDENCE_DIR"], "a2ui")
BASIC = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
URI = "ui://vanillameta/screen/vm_get_artifact"
LIST_URI = "ui://vanillameta/screen/vm_list_artifacts"
DECLARED = {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}}
results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(f"{'PASS' if ok else 'FAIL'} {name} {detail}"[:300])


def rpc(method, params=None, token=TOKEN):
    body = {"jsonrpc": "2.0", "id": 1, "method": method}
    if params is not None:
        body["params"] = params
    request = urllib.request.Request(
        f"{API}/mcp",
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        },
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read())


def call(name, arguments, meta=None, token=TOKEN):
    params = {"name": name, "arguments": arguments}
    if meta:
        params["_meta"] = meta
    return rpc("tools/call", params, token)["result"]


INIT = {"protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "verify", "version": "1"}}
MARKDOWN = "# 분기 요약\n\n- 매출 **12%** 증가\n\n![x](https://attacker.invalid/p.png) <img src=x> `List<T>`"

made = []


def delete_made():
    """Deletes what this run created and reports whether every deletion succeeded."""
    clean = True
    while made:
        item = made.pop()
        try:
            gone = call("vm_delete_artifact", {"id": item["id"], "expectedRevision": item["revision"]})
            ok = not gone.get("isError") and json.loads(gone["content"][0]["text"]).get("deleted") is True
        except Exception as error:
            gone, ok = {"error": str(error)}, False
        if not ok:
            clean = False
            print(f"FAIL: could not delete {item['id']}: {json.dumps(gone, ensure_ascii=False)[:200]}")
    return clean


# The normal path deletes before the summary. This catches a run that stops on an exception.
atexit.register(delete_made)


document = json.loads(
    call("vm_create_artifact", {"kind": "document", "title": "A2UI 확인 문서", "content": {"markdown": MARKDOWN}})["content"][0]["text"]
)
made.append(document)
html = json.loads(
    call("vm_create_artifact", {"kind": "html", "title": "웹", "content": {"html": "<h1>SECRET-MARKUP</h1>"}})["content"][0]["text"]
)
made.append(html)
sheet = json.loads(
    call("vm_create_artifact", {"kind": "sheet", "title": "시트", "content": {"columns": ["이름"], "rows": [["![x](https://e.example/p.png)"]]}})["content"][0]["text"]
)
made.append(sheet)
chart = json.loads(
    call("vm_create_artifact", {"kind": "chart", "title": "차트", "content": {"chartType": "bar", "labels": ["<b>1월</b>", "2월"], "series": [{"name": "매출", "data": [3, -5.5]}]}})["content"][0]["text"]
)
made.append(chart)
wide_columns = [f"열{n}" for n in range(40)]
wide = json.loads(
    call("vm_create_artifact", {"kind": "sheet", "title": "넓은 시트", "content": {"columns": wide_columns, "rows": [["x.y-z!" * 5 for _ in wide_columns] for _ in range(60)]}})["content"][0]["text"]
)
made.append(wide)

capabilities = rpc("initialize", INIT)["result"]["capabilities"]
check("initialize offers resources to artifacts:read", "resources" in capabilities, json.dumps(capabilities))
tools = {tool["name"]: tool for tool in rpc("tools/list")["result"]["tools"]}
check("vm_get_artifact points at the page", tools["vm_get_artifact"].get("_meta", {}).get("ui", {}).get("resourceUri") == URI)
check("vm_list_artifacts points at its page", tools["vm_list_artifacts"].get("_meta", {}).get("ui", {}).get("resourceUri") == LIST_URI)
check("no other tool carries _meta", sorted(n for n, t in tools.items() if "_meta" in t) == ["vm_get_artifact", "vm_list_artifacts"])
listed = rpc("resources/list")["result"]["resources"]
check("resources/list has the two pages", [r["uri"] for r in listed] == [URI, LIST_URI])
page = rpc("resources/read", {"uri": URI})["result"]["contents"][0]
check(
    "resources/read serves the built page from the image",
    page["mimeType"] == "text/html;profile=mcp-app" and "Content-Security-Policy" in page["text"] and "script-src 'sha256-" in page["text"],
    f"bytes={len(page['text'].encode())} sha256={hashlib.sha256(page['text'].encode()).hexdigest()[:16]}",
)

list_page = rpc("resources/read", {"uri": LIST_URI})["result"]["contents"][0]
check("both addresses serve the same page", list_page["text"] == page["text"])

plain_list = call("vm_list_artifacts", {})
check("undeclared client gets the list as text only", sorted(plain_list) == ["content"], ",".join(plain_list))
declared_list = call("vm_list_artifacts", {}, DECLARED)
check("declared client gets the same list text", declared_list["content"] == plain_list["content"])
list_messages = declared_list.get("_meta", {}).get("org.a2ui/ui", {}).get("messages")
list_messages = list_messages if isinstance(list_messages, list) else []
list_data = next((m["createSurface"].get("dataModel") or {} for m in list_messages if isinstance(m, dict) and "createSurface" in m), {})
# The title has nothing to defuse; a title with "<" or "![" would need the zero-width spaces removed first.
check(
    "list screen names this run's document",
    list_data.get("title", "").startswith("최근 아티팩트 ") and document["title"] in list_data.values(),
    json.dumps(list_data, ensure_ascii=False)[:160],
)

plain = call("vm_get_artifact", {"id": document["id"]})
check("undeclared client gets text only", sorted(plain) == ["content"], ",".join(plain))
declared = call("vm_get_artifact", {"id": document["id"]}, DECLARED)
check("declared client gets the same text", declared["content"] == plain["content"])
screen = declared.get("_meta", {}).get("org.a2ui/ui", {})
messages = screen.get("messages") if isinstance(screen.get("messages"), list) else []
kinds = [next((k for k in m if k != "version"), None) if isinstance(m, dict) else None for m in messages]
check("declared client gets a v1.0 screen", kinds == ["deleteSurface", "createSurface"], json.dumps(kinds))
created = messages[1].get("createSurface", {}) if kinds == ["deleteSurface", "createSurface"] else {}
body = (created.get("dataModel") or {}).get("body")
body = body if isinstance(body, str) else ""
# Defusing only inserts zero-width spaces: without them the screen text is the stored markdown, so missing text fails too.
check(
    "screen text is the document, defused",
    "![" not in body and "<img" not in body and body.replace("\u200b", "") == MARKDOWN,
    repr(body)[-90:],
)
extension = call("vm_get_artifact", {"id": document["id"]}, {"io.modelcontextprotocol/clientCapabilities": {"extensions": {"org.a2ui/ui": {}}}})
check("extension opt-in gets a screen", "org.a2ui/ui" in extension.get("_meta", {}))
other = call("vm_get_artifact", {"id": document["id"]}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": ["https://example.invalid/c.json"]}}}})
check("client without our catalog gets text only", other == plain)
web = call("vm_get_artifact", {"id": html["id"]}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}})
check("html markup never enters the screen", "SECRET-MARKUP" not in json.dumps(web.get("_meta")) and "SECRET-MARKUP" in web["content"][0]["text"])
table = call("vm_get_artifact", {"id": sheet["id"]}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}})
cells = table.get("_meta", {}).get("org.a2ui/ui", {}).get("messages", [{}, {}])[1].get("createSurface", {}).get("dataModel", {})
check(
    "declared client gets a sheet as a table with escaped cells",
    cells.get("th0") == "**이름**" and cells.get("td0_0") == "\\!\\[x\\]\\(https\\:\\/\\/e\\.example\\/p\\.png\\)",
    json.dumps(cells, ensure_ascii=False)[:160],
)
drawn = call("vm_get_artifact", {"id": chart["id"]}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}})
chart_screen = drawn.get("_meta", {}).get("org.a2ui/ui", {})
chart_model = chart_screen.get("messages", [{}, {}])[1].get("createSurface", {}).get("dataModel", {})
check(
    "declared client gets a chart as its type and a values table, with no image",
    chart_model.get("kind") == "막대 차트" and chart_model.get("th0") == "**구분**" and chart_model.get("td0_0") == "\\<b\\>1월\\<\\/b\\>" and chart_model.get("td1_1") == "-5.5" and "Image" not in json.dumps(chart_screen),
    json.dumps(chart_model, ensure_ascii=False)[:200],
)
wide_screen = call("vm_get_artifact", {"id": wide["id"]}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}})
wide_model = wide_screen.get("_meta", {}).get("org.a2ui/ui", {}).get("messages", [{}, {}])[1].get("createSurface", {}).get("dataModel", {})
check(
    "a 40-column sheet still gets a table, cut to 10 rows",
    "td9_39" in wide_model and "td10_0" not in wide_model and wide_model.get("note", "").startswith("전체 60행 중 처음 10행"),
    wide_model.get("note", "no screen"),
)
missing = call("vm_get_artifact", {"id": "00000000-0000-4000-8000-000000000000"}, {"a2ui": {"rendererCapabilities": {"1.0": {"supportedCatalogIds": [BASIC]}}}})
check("failed read has no screen", missing.get("isError") is True and "_meta" not in missing)

capabilities = rpc("initialize", INIT, WRITE_ONLY)["result"]["capabilities"]
check("write-only connection sees no resources", "resources" not in capabilities, json.dumps(capabilities))
try:
    answer = rpc("resources/read", {"uri": URI}, WRITE_ONLY)
    check("write-only connection cannot read the page", answer.get("error", {}).get("message") == "Method not found", json.dumps(answer)[:120])
except urllib.error.HTTPError as error:
    check("write-only connection cannot read the page", False, f"HTTP {error.code}, expected a JSON-RPC Method not found")

check("test artifacts deleted", delete_made())

os.makedirs(EVIDENCE, exist_ok=True)
with open(os.path.join(EVIDENCE, "a2ui-live.json"), "w", encoding="utf-8") as out:
    json.dump({"result": declared, "page": page["text"]}, out, ensure_ascii=False)
print(f"RESULT: PASS={sum(results)} FAIL={len(results) - sum(results)}")
sys.exit(1 if not all(results) else 0)
