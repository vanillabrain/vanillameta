// MCP Apps view for vm_get_artifact and vm_list_artifacts. Takes the tool result unchanged and draws it with the A2UI v1.0
// basic catalog. The status text in index.html is shown until the first result arrives.
import { App } from "@modelcontextprotocol/ext-apps";
import { MessageProcessor, basicCatalog, setMarkdownRenderer } from "@a2ui/web_core/v1_0";
import { html, render } from "lit";
import "@a2ui/lit";
import { screenOf } from "../../src/mcp-oauth/a2ui/screen";
import { renderArtifactMarkdown } from "./markdown";

const WAITING_TEXT = "불러오는 중입니다.";
const FAILED_TEXT = "결과를 표시할 수 없습니다.";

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

const processor = new MessageProcessor([basicCatalog], {
  reportErrorsOnly: true,
  errorHandler: () => showStatus(FAILED_TEXT),
});
processor.onSurfaceCreated((surface) => {
  render(html`<a2ui-surface .surface=${surface}></a2ui-surface>`, root!);
});

// Each result is `deleteSurface` followed by `createSurface` (see screen.ts), so a second result for
// the same artifact replaces the first instead of failing.
function show(result: unknown): void {
  let messages;
  try {
    messages = screenOf(result);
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

const app = new App({ name: "VanillaMeta", version: "1.0.0" }, {}, { autoResize: true });
app.ontoolresult = (params) => show(params);
app.ontoolcancelled = () => showStatus(FAILED_TEXT);

try {
  await app.connect();
} catch {
  showStatus(FAILED_TEXT);
}
