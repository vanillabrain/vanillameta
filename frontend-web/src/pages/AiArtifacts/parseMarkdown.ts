import type { Nodes, Root } from 'mdast';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';

const MAX_DEPTH = 100;
// A table of five columns that fills a whole document is about 26,000. Safari starts to hold at about 100,000.
const MAX_ELEMENTS = 50_000;

const processor = unified()
  .use(remarkParse)
  // A single ~ is how Korean writes a range ("10~20%"), so only ~~ strikes text out.
  .use(remarkGfm, { singleTilde: false })
  // Lets **매출(원)**은 close: plain CommonMark does not end bold between a bracket and a Korean letter.
  .use(remarkCjkFriendly)
  // react-markdown turns the raw HTML into text.
  .use(remarkRehype, { allowDangerousHtml: true })
  .freeze();

// What an address cannot hold is written as up to nine characters, such as %ED%95%9C for one Korean letter.
const addressLength = (url: string) => url.length + 8 * (url.match(/[^!#$%&-;=?-Z_a-z~]/g)?.length ?? 0);

const childrenOf = (node: Nodes): Nodes[] => ('children' in node ? node.children : []);

/**
 * Refuses a document that would hold or crash the page. It counts before the conversion, which is where a short text
 * grows: a table gets a cell for every column in every row, and each [reference] gets its own copy of the address.
 *
 * Past about 1,200 levels React overflows while it commits, where no error boundary can catch it. Walks with a loop
 * for the same reason.
 */
function limit(tree: Root) {
  const addresses = new Map<string, number>();
  const references: string[] = [];
  let elements = 0;
  let level: Nodes[] = [tree];
  for (let depth = 0; level.length; depth += 1) {
    if (depth > MAX_DEPTH) throw new Error('The document is nested too deep');
    for (const node of level) {
      if (node.type === 'text' || node.type === 'tableCell') continue;
      elements += 1;
      if (node.type === 'table') elements += node.children.length * node.children[0].children.length;
      if (node.type === 'footnoteReference') elements += 3;
      // Safari takes seconds to lay out a list of 25,000 items.
      if (node.type === 'listItem') elements += 1;
      if (node.type === 'code') elements += 1;
      if (node.type === 'linkReference' || node.type === 'imageReference') references.push(node.identifier);
      if (node.type === 'definition')
        addresses.set(
          node.identifier,
          Math.max(addressLength(node.url) + (node.title?.length ?? 0), addresses.get(node.identifier) ?? 0),
        );
    }
    level = level.flatMap(childrenOf);
  }
  // 100 characters of an address weigh about as much as one element.
  for (const reference of references) elements += (addresses.get(reference) ?? 0) / 100;
  if (elements > MAX_ELEMENTS) throw new Error('The document is too large to draw');
}

/** The Markdown tree, for the editor. A document that opened in the page is known to be small enough. */
export const markdownTree = (markdown: string): Root => processor.parse(markdown);

export function parseMarkdown(markdown: string) {
  const tree = processor.parse(markdown);
  limit(tree);
  return processor.runSync(tree);
}

/** Throws when the text is too large to draw, before any of it is drawn. */
export function checkSize(markdown: string) {
  limit(processor.parse(markdown));
}

export type MarkdownTree = ReturnType<typeof parseMarkdown>;
