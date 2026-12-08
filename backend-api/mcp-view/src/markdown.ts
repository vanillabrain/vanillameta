// The markdown renderer the view registers with @a2ui/web_core. It does not sanitize; it only
// produces less. html, linkify, images, links, autolinks and reference definitions are all off, so
// user text can only become text-level tags that markdown-it generates itself (p, h1, strong, ul, code).
import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
md.disable(["image", "link", "autolink", "reference"]);

export async function renderArtifactMarkdown(markdown: string): Promise<string> {
  return md.render(markdown);
}
