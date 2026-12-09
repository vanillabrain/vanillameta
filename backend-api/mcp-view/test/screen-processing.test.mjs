// The shared screen (backend-api/src/mcp-oauth/a2ui/screen.ts) fed into the real @a2ui/web_core v1.0
// MessageProcessor with the basic catalog, and checked with @a2ui/agent's validatePayload.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MessageProcessor, basicCatalog } from "@a2ui/web_core/v1_0";
import { validatePayload } from "@a2ui/agent";
import {
  BACK_TO_LIST_EVENT,
  OPEN_ARTIFACT_EVENT,
  artifactListScreen,
  artifactScreen,
  screenOf,
} from "../../src/mcp-oauth/a2ui/screen.ts";

const ID = "3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10";
const documentResult = (revision, markdown, title = "Q3 note") => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({
        id: ID,
        title,
        kind: "document",
        revision,
        updatedAt: "2026-12-08T10:00:00.000Z",
        content: { markdown },
      }),
    },
  ],
});
const sheetResult = {
  content: [
    {
      type: "text",
      text: JSON.stringify({ id: ID, title: "Sheet", kind: "sheet", revision: 1, updatedAt: "x", content: { columns: ["a"], rows: [] } }),
    },
  ],
};
const htmlResult = {
  content: [
    {
      type: "text",
      text: JSON.stringify({ id: ID, title: "Page", kind: "html", revision: 1, updatedAt: "x", content: { html: "<p>x</p>" } }),
    },
  ],
};
const columns = Array.from({ length: 40 }, (_, c) => `열 ${c} #`);
const bigSheetResult = {
  content: [
    {
      type: "text",
      text: JSON.stringify({
        id: ID,
        title: "Big",
        kind: "sheet",
        revision: 2,
        updatedAt: "x",
        content: { columns, rows: Array.from({ length: 60 }, (_, r) => columns.map((_, c) => (c % 3 ? `- ${r}` : c % 2 ? null : r))) },
      }),
    },
  ],
};
const chartResult = (chartType, labels = 1000) => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({
        id: ID,
        title: "Chart <b>",
        kind: "chart",
        revision: 1,
        updatedAt: "x",
        content: {
          chartType,
          labels: Array.from({ length: labels }, (_, n) => `L${n} <i>`),
          series: Array.from({ length: 8 }, (_, s) => ({ name: `S${s} & "q"`, data: Array.from({ length: labels }, (_, n) => (n - 500) * (s + 1)) })),
        },
      }),
    },
  ],
});
const surfaceId = `vm-artifact-${ID}`;

function newProcessor() {
  return new MessageProcessor([basicCatalog]);
}

test("the same result processed twice does not throw and leaves one surface", () => {
  const processor = newProcessor();
  const messages = artifactScreen(documentResult(1, "# Hello"));

  processor.processMessages(messages);
  processor.processMessages(artifactScreen(documentResult(1, "# Hello")));

  assert.equal(processor.getSurfaces().size, 1);
  assert.equal(processor.getSurface(surfaceId).dataModel.get("/body"), "# Hello");
});

test("a second revision of the same artifact replaces the first without error", () => {
  const processor = newProcessor();
  processor.processMessages(artifactScreen(documentResult(1, "# First")));
  processor.processMessages(artifactScreen(documentResult(2, "# Second", "Q3 note v2")));

  const surface = processor.getSurface(surfaceId);
  assert.equal(processor.getSurfaces().size, 1);
  assert.equal(surface.dataModel.get("/body"), "# Second");
  assert.equal(surface.dataModel.get("/title"), "Q3 note v2");
  assert.equal(surface.dataModel.get("/meta"), "리비전 2 · 갱신 2026-12-08T10:00:00.000Z");
});

test("the fixed error screen and the open-in-product screen process cleanly, twice", () => {
  const processor = newProcessor();
  for (const result of [htmlResult, { isError: true, content: [{ type: "text", text: "nope" }] }]) {
    processor.processMessages(artifactScreen(result));
    processor.processMessages(artifactScreen(result));
  }
  // One surface per artifact id: the html result and the unreadable result use different surface ids.
  assert.equal(processor.getSurfaces().size, 2);
});

test("every message passes validatePayload for the basic catalog", () => {
  const samples = [
    documentResult(1, "# Hello\n\n- item"),
    documentResult(2, "![a](https://x.test/a.png)", "t"),
    sheetResult,
    bigSheetResult,
    htmlResult,
    { isError: true, content: [{ type: "text", text: "nope" }] },
    { content: [] },
  ];
  for (const result of samples) {
    assert.doesNotThrow(() => validatePayload([basicCatalog], artifactScreen(result)));
    assert.doesNotThrow(() => validatePayload([basicCatalog], artifactScreen(result, { neutralize: true })));
  }
});

const listResult = (titles) => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({
        items: titles.map((title, index) => ({
          id: `${ID.slice(0, -1)}${index}`,
          title,
          kind: index % 2 ? "chart" : "document",
          revision: index + 1,
          updatedAt: "2026-12-08T10:00:00.000Z",
        })),
      }),
    },
  ],
});

test("a list processed twice, then shorter, keeps one list surface with the new items", () => {
  const processor = newProcessor();
  processor.processMessages(screenOf(listResult(["A", "B", "C"])));
  processor.processMessages(screenOf(listResult(["A", "B", "C"])));
  processor.processMessages(screenOf(listResult(["Only"])));

  const surface = processor.getSurface("vm-artifacts");
  assert.equal(processor.getSurfaces().size, 1);
  assert.equal(surface.dataModel.get("/title"), "최근 아티팩트 1개");
  assert.equal(surface.dataModel.get("/item0"), "Only");
  assert.equal(surface.dataModel.get("/item1"), undefined);
});

test("every list message passes validatePayload for the basic catalog", () => {
  const samples = [listResult([]), listResult(["A", "![x](https://x.test/a.png)"]), listResult(Array(50).fill("t"))];
  for (const result of samples) {
    assert.doesNotThrow(() => validatePayload([basicCatalog], artifactListScreen(result)));
    assert.doesNotThrow(() => validatePayload([basicCatalog], artifactListScreen(result, { neutralize: true })));
    assert.doesNotThrow(() => validatePayload([basicCatalog], screenOf(result)));
  }
});

test("the page's screens with buttons pass validatePayload", () => {
  for (const messages of [
    screenOf(listResult(["A", "B"])),
    screenOf(listResult([])),
    screenOf(documentResult(1, "# Hi"), { back: true }),
    screenOf(sheetResult, { back: true }),
    screenOf({ isError: true, content: [] }, { back: true }),
  ]) {
    assert.doesNotThrow(() => validatePayload([basicCatalog], messages));
  }
});

test("pressing «열기» and «목록으로» reaches the page's action handler with the artifact id", async () => {
  const actions = [];
  const processor = new MessageProcessor([basicCatalog], (action) => actions.push(action));
  const list = listResult(["A", "B"]);
  processor.processMessages(screenOf(list));
  const listSurface = processor.getSurface("vm-artifacts");
  const open1 = JSON.parse(list.content[0].text).items[1];

  await listSurface.dispatchAction(
    { event: { name: OPEN_ARTIFACT_EVENT, context: { id: open1.id } } },
    "open1",
  );
  processor.processMessages(screenOf(documentResult(1, "# Hi"), { back: true }));
  await processor.getSurface(`vm-artifact-${ID}`).dispatchAction({ event: { name: BACK_TO_LIST_EVENT, context: {} } }, "back");

  assert.deepEqual(
    actions.map((action) => [action.name, action.sourceComponentId, action.context]),
    [
      [OPEN_ARTIFACT_EVENT, "open1", { id: open1.id }],
      [BACK_TO_LIST_EVENT, "back", {}],
    ],
  );
});

test("a sheet's table processes twice, then as a smaller sheet, on one surface", () => {
  const processor = newProcessor();
  processor.processMessages(artifactScreen(bigSheetResult));
  processor.processMessages(artifactScreen(bigSheetResult));
  processor.processMessages(artifactScreen(sheetResult));
  assert.equal(processor.getSurfaces().size, 1);
});

test("a chart screen, with and without the page's image, passes validatePayload and processes twice", () => {
  const processor = newProcessor();
  for (const result of [chartResult("bar"), chartResult("line"), chartResult("bar", 3)]) {
    for (const messages of [artifactScreen(result), artifactScreen(result, { neutralize: true }), screenOf(result)]) {
      assert.doesNotThrow(() => validatePayload([basicCatalog], messages));
      processor.processMessages(messages);
    }
  }
  assert.equal(processor.getSurfaces().size, 1);
});
