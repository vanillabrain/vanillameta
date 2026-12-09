// Verification host (not shipped): an MCP Apps host with no CSP. It embeds the served view,
// hands it a tool result, and forwards the view's tools/call to /mcp, which the proof server proxies
// to the real stack with the grant's token. Every forwarded call is recorded for the driver.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const iframe = document.getElementById("view") as HTMLIFrameElement;
iframe.setAttribute("sandbox", "allow-scripts");
const calls: unknown[] = [];
let initialized = false;
const bridge = new AppBridge(
  null,
  { name: "vm-open-proof-host", version: "1.0.0" },
  new URLSearchParams(location.search).has("notools") ? {} : { serverTools: {} },
  { hostContext: { toolInfo: { tool: { name: "vm_list_artifacts", inputSchema: { type: "object" } } } } },
);
bridge.oninitialized = () => {
  initialized = true;
};
bridge.oncalltool = async (params) => {
  calls.push(params);
  const response = await fetch("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: calls.length, method: "tools/call", params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
};
(window as any).vmHost = {
  ready: () => initialized,
  send: (result: unknown) => bridge.sendToolResult(result as never).then(() => "sent"),
  calls: () => calls,
};
await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
iframe.src = "/view.html";
