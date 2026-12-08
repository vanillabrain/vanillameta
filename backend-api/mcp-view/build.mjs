// Bundles src/view.ts into ONE html file: the script is inlined and minified, and the page's CSP
// allows exactly that script by hash. Output: ../dist/mcp-view/artifact.html (relative to this folder).
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "dist", "mcp-view");
const outFile = join(outDir, "artifact.html");

const result = await esbuild.build({
  entryPoints: [join(here, "src", "view.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});
const bundled = result.outputFiles[0].text;

// The script sits inside <script type="module">. Inside a script element, "<!--" starts an escape
// state where a later "<script" changes how the parser ends the element, so "<!--" is written as
// "<\x21--" (the same characters in string, template and regex literals). A closing tag is written
// as "<\/script". Both are only ever inside literals in the minified bundle; the checks below prove it.
const script = bundled.replace(/<!--/g, "<\\x21--").replace(/<\/script/gi, "<\\/script");
if (/<!--|<\/?script/i.test(script.replace(/<\\\/script/gi, "").replace(/<\\x21--/g, ""))) {
  throw new Error("bundle has an unescaped HTML-like sequence inside the inline script");
}
if (/^\s*import\s/m.test(script)) throw new Error("bundle still has a top-level import; it must be fully inlined");

const hash = createHash("sha256").update(script, "utf8").digest("base64");
const csp = [
  "default-src 'none'",
  `script-src 'sha256-${hash}'`,
  "style-src 'unsafe-inline'",
  "img-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const page = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>VanillaMeta 아티팩트</title>
<style>
html,body{margin:0;background:#fff;color:#111;font-family:system-ui,-apple-system,"Apple SD Gothic Neo",sans-serif}
#surface-root{padding:12px}
.status{color:#555;margin:0}
</style>
</head>
<body>
<main id="surface-root"><p class="status">아티팩트를 불러오는 중입니다.</p></main>
<script type="module">${script}</script>
</body>
</html>
`;

mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, page, "utf8");
console.log(JSON.stringify({ file: outFile, bytes: statSync(outFile).size, scriptSha256: hash }));
