// MCP Apps view for vm_get_artifact and vm_list_artifacts. Takes the tool result unchanged and draws it
// with the A2UI v1.0 basic catalog. The status text in index.html is shown until the first result arrives.
// From a list, «열기» asks the host to call vm_get_artifact on this server and «목록으로» goes back.
import { App } from "@modelcontextprotocol/ext-apps";
import { MessageProcessor, basicCatalog, setMarkdownRenderer } from "@a2ui/web_core/v1_0";
import type { ActionPayload } from "@a2ui/web_core/v1_0";
import { html, render } from "lit";
import "@a2ui/lit";
import {
  BACK_TO_LIST_EVENT,
  OPEN_ARTIFACT_EVENT,
  isArtifactList,
  screenOf,
} from "../../src/mcp-oauth/a2ui/screen";
import { renderArtifactMarkdown } from "./markdown";

const WAITING_TEXT = "불러오는 중입니다.";
const FAILED_TEXT = "결과를 표시할 수 없습니다.";
const OPENING_TEXT = "여는 중입니다.";

const root = document.getElementById("surface-root");
if (root === null) throw new Error("surface-root is missing from the page");

function showStatus(text: string): void {
  render(html`<p class="status">${text}</p>`, root!);
}

// index.html shows the waiting text before this script runs. Lit renders into the container without
// clearing it, so the static text is removed here first and the status is drawn by lit from now on.
root.replaceChildren();
showStatus(WAITING_TEXT);

setMarkdownRenderer(renderArtifactMarkdown);

const app = new App({ name: "VanillaMeta", version: "1.0.0" }, {}, { autoResize: true });

/** The last list this page drew, so «목록으로» can draw it again. */
let lastList: unknown = null;
/** Set while an «열기» call is in flight; further presses are ignored until it settles. */
let opening = false;
/** Bumped by every result or cancel from the host, so an open that settles after one is dropped. */
let generation = 0;

/** «열기» needs a host that forwards this page's tools/call to the server. */
const canOpen = () => Boolean(app.getHostCapabilities()?.serverTools);

const processor = new MessageProcessor([basicCatalog], (action) => onAction(action), {
  reportErrorsOnly: true,
  errorHandler: () => showStatus(FAILED_TEXT),
});
processor.onSurfaceCreated((surface) => {
  render(html`<a2ui-surface .surface=${surface}></a2ui-surface>`, root!);
});

// Each result is `deleteSurface` followed by `createSurface` (see screen.ts), so a second result for
// the same artifact or list replaces the first instead of failing.
function show(result: unknown, { back = false } = {}): void {
  let messages;
  try {
    messages = screenOf(result, { back, open: canOpen() });
  } catch {
    showStatus(FAILED_TEXT);
    return;
  }
  try {
    processor.processMessages(messages);
  } catch {
    showStatus(FAILED_TEXT);
  }
}

/** A result from the host: a list is kept for «목록으로»; anything else replaces what is shown. */
function showFromHost(result: unknown): void {
  generation += 1;
  opening = false;
  if (isArtifactList(result)) lastList = result;
  show(result);
}

async function onAction(action: ActionPayload): Promise<void> {
  if (action.name === BACK_TO_LIST_EVENT) {
    if (lastList !== null) show(lastList);
    return;
  }
  if (action.name !== OPEN_ARTIFACT_EVENT || opening) return;
  const id = action.context.id;
  if (typeof id !== "string") return;
  opening = true;
  const started = generation;
  showStatus(OPENING_TEXT);
  try {
    // The host sends this to the same server over the same connection, so vm_get_artifact's own scope
    // and owner checks decide it. A refused or failed call draws the fixed unreadable screen.
    const result = await app.callServerTool({ name: "vm_get_artifact", arguments: { id } });
    if (started === generation) show(result, { back: true });
  } catch {
    if (started === generation) show({ isError: true, content: [] }, { back: true });
  } finally {
    if (started === generation) opening = false;
  }
}

app.ontoolresult = (params) => showFromHost(params);
app.ontoolcancelled = () => {
  generation += 1;
  opening = false;
  showStatus(FAILED_TEXT);
};

try {
  await app.connect();
} catch {
  showStatus(FAILED_TEXT);
}
