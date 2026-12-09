#!/usr/bin/env node
// Drives the MCP Apps page the stack serves in Chromium: list -> «열기» -> artifact -> «목록으로», a
// double press, an id the caller does not own, an artifact opened directly, and a host that does not
// forward tool calls. The host (open-host/) forwards the page's tools/call to the stack with TOKEN.
//
// Usage, from the repository root, on a kept stack:
//   (cd backend-api/mcp-view && npm ci)   # esbuild and ext-apps for the host bundle
//   vars=$(skills/verify-vanillameta-mcp/env.sh) && eval "$vars"
//   TOKEN=$(skills/verify-vanillameta-mcp/grant-token.sh) node skills/verify-vanillameta-mcp/open-check.mjs
// Prints PASS/FAIL lines and RESULT: PASS=<n> FAIL=<n>; screenshots go to $VM_EVIDENCE_DIR/open/.
// It creates one document and deletes it before exiting.
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const MV = join(ROOT, "backend-api", "mcp-view");
const OUT = join(process.env.VM_EVIDENCE_DIR, "open");
mkdirSync(OUT, { recursive: true });
const esbuild = createRequire(join(MV, "package.json"))("esbuild");
const bundled = await esbuild.build({
  entryPoints: [join(HERE, "open-host", "host.ts")], bundle: true, format: "esm", platform: "browser",
  target: "es2022", write: false, nodePaths: [join(MV, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' }, logLevel: "warning",
});
const require = createRequire(join(ROOT, "frontend-web", "package.json"));
const { chromium } = require("playwright");
const API = process.env.VM_API_URL, TOKEN = process.env.TOKEN;
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`.slice(0, 300)); };

let rpcId = 0;
async function rpc(method, params) {
  const response = await fetch(`${API}/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }),
  });
  return response.json();
}
const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
const made = [];
async function cleanup() {
  while (made.length) {
    const item = made.pop();
    const gone = await call("vm_delete_artifact", { id: item.id, expectedRevision: item.revision }).catch((e) => ({ isError: true, e: String(e) }));
    if (!gone || gone.isError) console.log(`FAIL could not delete ${item.id}`);
  }
}

const MARK = `열기 확인 ${Date.now()}`;
let browser, server;
try {
  const doc = JSON.parse((await call("vm_create_artifact", { kind: "document", title: MARK, content: { markdown: "# 열린 본문\n\n열기 단추로 연 문서" } })).content[0].text);
  made.push(doc);
  const page = (await rpc("resources/read", { uri: "ui://vanillameta/screen/vm_list_artifacts" })).result.contents[0].text;
  const list = await call("vm_list_artifacts", {});
  const items = JSON.parse(list.content[0].text).items;
  const index = items.findIndex((item) => item.id === doc.id);
  check("the stack lists the new document", index >= 0, `index=${index} of ${items.length}`);

  const proxied = [];
  const files = {
    "/host.html": [readFileSync(join(HERE, "open-host", "host.html")), "text/html; charset=utf-8"],
    "/host.js": [bundled.outputFiles[0].text, "text/javascript"],
    "/view.html": [page, "text/html; charset=utf-8"],
  };
  server = createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/mcp") {
      try {
        let body = "";
        for await (const chunk of req) body += chunk;
        proxied.push(JSON.parse(body).params);
        const upstream = await fetch(`${API}/mcp`, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body,
        });
        res.writeHead(upstream.status, { "content-type": "application/json" });
        res.end(await upstream.text());
      } catch (error) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: String(error) } }));
      }
      return;
    }
    const found = files[req.url.split("?")[0]];
    res.writeHead(found ? 200 : 404, found ? { "content-type": found[1] } : {});
    res.end(found ? found[0] : "");
  });
  // Port 0: the system picks a free port, so a busy port cannot stop the run before cleanup.
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const ORIGIN = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: 720, height: 900 } });
  const requests = [];
  tab.on("request", (r) => requests.push(r.url()));
  await tab.goto(`${ORIGIN}/host.html`);
  await tab.waitForFunction(() => window.vmHost && window.vmHost.ready(), null, { timeout: 15000 });
  const frame = () => tab.frames().find((f) => f.url().endsWith("/view.html"));
  const text = async () => (await frame().locator("body").innerText().catch(() => ""));
  const waitFor = async (needle, ms = 10000) => {
    for (let t = 0; t < ms; t += 200) { if ((await text()).includes(needle)) return true; await new Promise((r) => setTimeout(r, 200)); }
    return false;
  };

  await tab.evaluate((r) => window.vmHost.send(r), list);
  check("the list is drawn with one «열기» per item", await waitFor(MARK) && (await frame().getByRole("button", { name: "열기" }).count()) === items.length);
  await tab.screenshot({ path: `${OUT}/1-list.png` });

  const open = frame().getByRole("button", { name: "열기" }).nth(index);
  await open.click();
  check("pressing «열기» draws the artifact", await waitFor("열기 단추로 연 문서"), (await text()).slice(0, 80));
  check("the page asked for exactly vm_get_artifact of that id", JSON.stringify(proxied.map(({ name, arguments: args }) => ({ name, args }))) === JSON.stringify([{ name: "vm_get_artifact", args: { id: doc.id } }]), JSON.stringify(proxied));
  await tab.screenshot({ path: `${OUT}/2-opened.png` });

  await frame().getByRole("button", { name: "목록으로" }).click();
  check("«목록으로» draws the list again without a server call", await waitFor(MARK) && proxied.length === 1 && !(await text()).includes("열기 단추로 연 문서"));

  // Two clicks in one task, before the page can redraw: the second must hit the in-flight guard.
  await frame().getByRole("button", { name: "열기" }).nth(index).evaluate((button) => {
    button.click();
    button.click();
  });
  await waitFor("열기 단추로 연 문서");
  await new Promise((r) => setTimeout(r, 1000));
  check("two presses in one task send one call", proxied.length === 2, `calls=${proxied.length}`);
  await frame().getByRole("button", { name: "목록으로" }).click();
  await waitFor(MARK);

  // A well-formed list that names an id this caller does not own: the server's owner check decides.
  const foreign = "00000000-0000-4000-8000-000000000000";
  const forged = { content: [{ type: "text", text: JSON.stringify({ items: [{ ...items[index], id: foreign, title: "남의 항목" }] }) }] };
  await tab.evaluate((r) => window.vmHost.send(r), forged);
  await waitFor("남의 항목");
  await frame().getByRole("button", { name: "열기" }).first().click();
  check("an id the caller does not own draws the fixed unreadable screen", await waitFor("결과를 표시할 수 없습니다."), (await text()).slice(0, 80));
  check("…after the server refused it", proxied.length === 3 && proxied[2].arguments.id === foreign);
  check("…with a way back", (await frame().getByRole("button", { name: "목록으로" }).count()) === 1);
  await tab.screenshot({ path: `${OUT}/3-refused.png` });

  // vm_get_artifact opened directly: no «목록으로».
  const direct = await call("vm_get_artifact", { id: doc.id });
  await tab.evaluate((r) => window.vmHost.send(r), direct);
  await waitFor("열기 단추로 연 문서");
  check("an artifact opened directly has no «목록으로»", (await frame().getByRole("button", { name: "목록으로" }).count()) === 0);

  // A sheet: a table of literal cell text, the first 50 rows, and a note with the full count.
  const tricky = ["#1", "- 3", "1. a", "*", "a|b", "![x](https://e.example/p.png)", "<b>x</b>", "`code`", "a_b_c"];
  const sheetRows = [[tricky.join(" ; "), true, null], ...Array.from({ length: 54 }, (_, n) => [`행${n + 1}`, n, false])];
  const sheet = JSON.parse((await call("vm_create_artifact", { kind: "sheet", title: `${MARK} 시트`, content: { columns: ["## 이름", "값", "비고"], rows: sheetRows } })).content[0].text);
  made.push(sheet);
  await tab.evaluate((r) => window.vmHost.send(r), await call("vm_get_artifact", { id: sheet.id }));
  await waitFor("전체 55행");
  const sheetText = (await text()).replace(/\u00a0/g, " ");
  check("a sheet shows its header and cells as written", ["## 이름", "값", "비고", tricky.join(" ; "), "true", "행49", "false"].every((value) => sheetText.includes(value)), sheetText.slice(0, 160));
  check("…the first 50 rows only, with the full count", !sheetText.includes("행50") && sheetText.includes("전체 55행 중 처음 50행입니다."));
  const markup = await frame().locator("h1, h2, li, code, img, a, b").evaluateAll((nodes) => nodes.map((node) => node.outerHTML.slice(0, 80)));
  check("…with no markup made from cell text", markup.length === 0, JSON.stringify(markup));
  await tab.screenshot({ path: `${OUT}/4-sheet.png`, fullPage: true });

  // A chart: an SVG image drawn by the page, its type, and the values table.
  const chart = JSON.parse((await call("vm_create_artifact", { kind: "chart", title: `${MARK} 차트`, content: { chartType: "bar", labels: ["<b>1월</b>", "2월", "3월"], series: [{ name: "매출 & 비용", data: [3, -5.5, 8] }, { name: "목표", data: [4, 4, 4] }] } })).content[0].text);
  made.push(chart);
  await tab.evaluate((r) => window.vmHost.send(r), await call("vm_get_artifact", { id: chart.id }));
  await waitFor("막대 차트");
  const drawnImage = frame().locator("img");
  const loaded = await drawnImage.evaluateAll((nodes) => nodes.map((node) => ({ src: node.src.slice(0, 25), width: node.naturalWidth, complete: node.complete, alt: node.alt })));
  check("a chart is drawn as one loaded SVG image", loaded.length === 1 && loaded[0].src === "data:image/svg+xml,%3Csvg" && loaded[0].complete && loaded[0].width === 640, JSON.stringify(loaded));
  const chartText = await text();
  check("…with its type and values table under it", ["막대 차트", "구분", "매출 & 비용", "목표", "<b>1월</b>", "-5.5"].every((value) => chartText.includes(value)), chartText.slice(0, 160));
  // The verification host's frame is a fixed 480 px; real hosts follow the page's size reports.
  const tall = await frame().locator("body").evaluate((body) => body.scrollHeight);
  await tab.evaluate((h) => { document.getElementById("view").style.height = `${h + 20}px`; }, tall);
  const rowsShown = await frame().getByText(/^(<b>1월<\/b>|2월|3월)$/).evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().height > 0).length);
  check("…and every row of the values table is laid out", rowsShown === 3, String(rowsShown));
  await frame().locator("img").screenshot({ path: `${OUT}/5-chart.png` });
  await tab.screenshot({ path: `${OUT}/5-chart-page.png`, fullPage: true });

  // A host that does not forward the page's tool calls: the list has no «열기».
  await tab.goto(`${ORIGIN}/host.html?notools`);
  await tab.waitForFunction(() => window.vmHost && window.vmHost.ready(), null, { timeout: 15000 });
  await tab.evaluate((r) => window.vmHost.send(r), list);
  check("a host without serverTools gets the list without «열기»", await waitFor(MARK) && (await frame().getByRole("button", { name: "열기" }).count()) === 0);

  const allowed = ["/host.html", "/host.html?notools", "/host.js", "/view.html", "/mcp"].map((path) => ORIGIN + path);
  const outside = requests.filter((u) => !allowed.includes(u));
  check("no request leaves the host and its proxy", outside.length === 0, JSON.stringify(outside));
  writeFileSync(`${OUT}/proxied.json`, JSON.stringify(proxied, null, 2));
} catch (error) {
  check("drive finished", false, String(error));
} finally {
  await browser?.close();
  server?.close();
  await cleanup();
}
console.log(`RESULT: PASS=${results.filter(Boolean).length} FAIL=${results.filter((x) => !x).length}`);
process.exit(results.every(Boolean) ? 0 : 1);
