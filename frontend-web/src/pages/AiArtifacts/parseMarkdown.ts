import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const MAX_DEPTH = 100;
type MarkdownNode = { type: string; children?: MarkdownNode[] };

const parser = unified()
  .use(remarkParse)
  // A single ~ is how Korean writes a range ("10~20%"), so only ~~ strikes text out.
  .use(remarkGfm, { singleTilde: false })
  // Lets **매출(원)**은 close: plain CommonMark does not end bold between a bracket and a Korean letter.
  .use(remarkCjkFriendly)
  .freeze();

/**
 * Refuses a document nested too deep before React sees it. Past about 1,200 levels React overflows while it commits,
 * where no error boundary can catch it, and the page or the whole tab dies. Walks with a loop for the same reason.
 */
export function parseMarkdown(markdown: string) {
  const tree = parser.parse(markdown);
  let level: MarkdownNode[] = [tree];
  for (let depth = 0; level.length; depth += 1) {
    if (depth > MAX_DEPTH) throw new Error('The document is nested too deep');
    level = level.flatMap(node => node.children ?? []);
  }
  return tree;
}

export type MarkdownTree = ReturnType<typeof parseMarkdown>;
