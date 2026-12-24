import React from 'react';
import Markdown, { Components } from 'react-markdown';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';

type HeadingProps = React.PropsWithChildren<unknown>;

// The page title is the h1, so a document's headings start one level below it.
const heading = (Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6', size: string) =>
  function Heading({ children }: HeadingProps) {
    return <Tag className={cn('font-semibold tracking-tight text-balance first:mt-0', size)}>{children}</Tag>;
  };

const components: Components = {
  h1: heading('h2', 'mt-8 text-[1.75rem] leading-9'),
  h2: heading('h3', 'mt-7 text-xl leading-8'),
  h3: heading('h4', 'mt-5 text-lg'),
  h4: heading('h5', 'mt-4 text-base'),
  h5: heading('h6', 'mt-4 text-base'),
  h6: heading('h6', 'mt-4 text-sm'),
  // A footnote and its way back stay on the page.
  a: ({ href, id, children }) => (
    <a
      id={id}
      href={href}
      {...(href?.startsWith('#') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
      className="break-all text-primary underline"
    >
      {children}
    </a>
  ),
  // The document may be a teammate's. Loading an image would tell its server who opened it and when.
  img: ({ src, alt }) => (
    <a href={src} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">
      {alt || src}
    </a>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className="border-b border-border px-3 py-2 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="border-b border-border px-3 py-2 tabular-nums">
      {children}
    </td>
  ),
  ul: ({ children, className }) => (
    <ul className={cn('flex flex-col gap-1 pl-6', className?.includes('task-list') ? 'list-none' : 'list-disc')}>
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className="flex list-decimal flex-col gap-1 pl-6">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-2 border-primary/40 pl-4 text-muted-foreground">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-sm [&_code]:p-0">{children}</pre>,
  code: ({ children }) => <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]">{children}</code>,
  hr: () => <hr className="border-border" />,
};

const MAX_DEPTH = 100;
type MarkdownNode = { children?: MarkdownNode[] };

/**
 * Refuses a document nested too deep before React sees it. Past about 1,200 levels React overflows while it commits,
 * where no error boundary can catch it, and the page or the whole tab dies. Walks with a loop for the same reason.
 */
const limitDepth = () => (tree: MarkdownNode) => {
  let level = [tree];
  for (let depth = 0; level.length; depth += 1) {
    if (depth > MAX_DEPTH) throw new Error('The document is nested too deep');
    level = level.flatMap(node => node.children ?? []);
  }
};

// A single ~ is how Korean writes a range ("10~20%"), so only ~~ strikes text out.
const plugins: React.ComponentProps<typeof Markdown>['remarkPlugins'] = [
  limitDepth,
  [remarkGfm, { singleTilde: false }],
  // Lets **매출(원)**은 close: plain CommonMark does not end bold between a bracket and a Korean letter.
  remarkCjkFriendly,
];

/** A document's text. Raw HTML in it is shown as text, and links keep only safe protocols. */
export default function ArtifactMarkdown({ markdown }: { markdown: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-4 text-[15px] leading-7 break-words">
      <Markdown remarkPlugins={plugins} components={components}>
        {markdown}
      </Markdown>
    </div>
  );
}
