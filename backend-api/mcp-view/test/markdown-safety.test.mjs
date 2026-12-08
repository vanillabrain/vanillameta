// Adversarial markdown through (a) the three renderers a foreign host may use, with the screen's
// neutralize option on, and (b) our own renderer (src/markdown.ts), with and without neutralize.
import { test } from "node:test";
import assert from "node:assert/strict";
import MarkdownIt from "markdown-it";
import { marked } from "marked";
import { micromark } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { artifactScreen } from "../../src/mcp-oauth/a2ui/screen.ts";
import { renderArtifactMarkdown } from "../src/markdown.ts";

const LINK_TEXT = "LINKTEXT";
const IMAGE_URL = "https://attacker.test/p.png";
const LINK_URL = "https://attacker.test/";

// Each case is a document body. Link cases use LINK_TEXT as the visible label, so an anchor whose
// text is LINK_TEXT can only have come from the markdown link syntax.
const ATTACKS = [
  `![alt](${IMAGE_URL})`,
  `![alt](${IMAGE_URL} "title")`,
  `![alt](</img.png>)`,
  `![alt][r]\n\n[r]: ${IMAGE_URL}`,
  `![r]\n\n[r]: ${IMAGE_URL}`,
  `![alt][]\n\n[alt]: ${IMAGE_URL}`,
  `![![alt](${IMAGE_URL})](${LINK_URL})`,
  `[![alt](${IMAGE_URL})](${LINK_URL})`,
  `*![alt](${IMAGE_URL})*`,
  `\\![alt](${IMAGE_URL})`,
  `&#33;[alt](${IMAGE_URL})`,
  `&#33;[${LINK_TEXT}](${LINK_URL})`,
  `[${LINK_TEXT}](${LINK_URL})`,
  `[${LINK_TEXT}](${LINK_URL} "t")`,
  `[${LINK_TEXT}](<${LINK_URL}>)`,
  `[${LINK_TEXT}][r]\n\n[r]: ${LINK_URL}`,
  `[${LINK_TEXT}]\n\n[${LINK_TEXT}]: ${LINK_URL}`,
  `[${LINK_TEXT}][]\n\n[${LINK_TEXT}]: ${LINK_URL}`,
  `[${LINK_TEXT}]\n(${LINK_URL})`,
  `[${LINK_TEXT}]: ${LINK_URL}`,
  `<${LINK_URL}>`,
  `<mailto:x@attacker.test>`,
  `<img src="${IMAGE_URL}" alt="IMGALT">`,
  `<IMG SRC="${IMAGE_URL}">`,
  `<img src=${IMAGE_URL}>`,
  `<img src="x" onerror="alert(1)">`,
  `<<img src="${IMAGE_URL}">`,
  `<script>alert(1)</script>`,
  `<svg onload="alert(1)"><image href="${IMAGE_URL}"/></svg>`,
  `<a href="${LINK_URL}">${LINK_TEXT}</a>`,
  `<div><img src="${IMAGE_URL}"></div>`,
  `<!-- <img src="${IMAGE_URL}"> -->`,
  `<iframe src="${LINK_URL}"></iframe>`,
  `\`<img src="${IMAGE_URL}">\``,
  `\`\`\`\n<img src="${IMAGE_URL}">\n\`\`\``,
  `    <img src="${IMAGE_URL}">`,
  `> ![alt](${IMAGE_URL})`,
  `- ![alt](${IMAGE_URL})\n- [${LINK_TEXT}](${LINK_URL})`,
  `| a |\n|---|\n| ![alt](${IMAGE_URL}) |`,
  `# ![alt](${IMAGE_URL})`,
  `Setext\n===\n![alt](${IMAGE_URL})`,
  `text ${LINK_URL} and www.attacker.test`,
  `![alt]\n(${IMAGE_URL})`,
  `[${LINK_TEXT}]\n(${LINK_URL})`,
];

function bodyOf(markdown, { neutralize }) {
  const messages = artifactScreen(
    { content: [{ type: "text", text: JSON.stringify({ id: "a", title: "t", kind: "document", revision: 1, updatedAt: "x", content: { markdown } }) }] },
    { neutralize },
  );
  return messages.find((m) => m.createSurface).createSurface.dataModel.body;
}

const md = new MarkdownIt({ html: true, linkify: true });
const foreign = {
  "markdown-it (html, linkify)": (src) => md.render(src),
  "marked (GFM)": (src) => marked.parse(src, { gfm: true, async: false }),
  "micromark + gfm (dangerous html)": (src) => micromark(src, { extensions: [gfm()], allowDangerousHtml: true }),
};

// Tags a markdown renderer generates on its own. Anything else in the output came from user text.
const GENERATED = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "em", "code", "pre", "ul", "ol", "li",
  "blockquote", "hr", "br", "table", "thead", "tbody", "tr", "th", "td", "del", "a",
]);

function assertNoUserMarkup(html, label) {
  assert.doesNotMatch(html, /<img\b/i, `${label}: <img in output`);
  assert.doesNotMatch(html, /<!--/, `${label}: HTML comment in output`);
  for (const [, name] of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)) {
    assert.ok(GENERATED.has(name.toLowerCase()), `${label}: raw tag <${name}> from user text in output:\n${html}`);
  }
  // A renderer may turn a bare address into a link (GFM does; accepted and documented). Such an anchor
  // shows the address as its text, even when the address swallows the text after it. An anchor that
  // shows a label such as LINK_TEXT came from markdown link syntax.
  for (const [, text] of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)) {
    const visible = text.replace(/<[^>]*>/g, "");
    assert.match(visible, /^(https?:\/\/|www\.|mailto:)/, `${label}: link whose text is not a bare address: ${visible}`);
  }
}

for (const attack of ATTACKS) {
  test(`neutralized ${JSON.stringify(attack).slice(0, 70)} yields no image, raw tag or link syntax`, async () => {
    const body = bodyOf(attack, { neutralize: true });
    for (const [name, render] of Object.entries(foreign)) {
      assertNoUserMarkup(render(body), name);
    }
  });
}

test("neutralized text still reads as the author wrote it, once the zero-width spaces are removed", () => {
  for (const attack of ATTACKS) {
    assert.equal(bodyOf(attack, { neutralize: true }).replace(/​/g, ""), attack);
  }
});

for (const attack of ATTACKS) {
  test(`our renderer shows ${JSON.stringify(attack).slice(0, 70)} with no image and no link, raw or neutralized`, async () => {
    for (const input of [attack, bodyOf(attack, { neutralize: true })]) {
      const html = await renderArtifactMarkdown(input);
      assertNoUserMarkup(html, "our renderer");
      assert.doesNotMatch(html, /<a\b/i, "our renderer: anchor");
      assert.doesNotMatch(html, /<img\b/i, "our renderer: image");
    }
  });
}

test("our renderer leaves the markdown syntax as visible text", async () => {
  const html = await renderArtifactMarkdown(`![alt](${IMAGE_URL}) [${LINK_TEXT}](${LINK_URL})`);
  assert.match(html, /!\[alt\]\(https:\/\/attacker\.test\/p\.png\)/);
  assert.match(html, /\[LINKTEXT\]\(https:\/\/attacker\.test\/\)/);
});
