import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { Components } from 'react-markdown';
import type { Plugin } from 'unified';
import { cn } from '@/lib/utils';
import MarkdownWorker from './markdown.worker?worker';
import type { MarkdownTree } from './parseMarkdown';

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

const LIMIT_MS = 20_000;

/**
 * Parses in a worker. Some texts keep the parser busy for minutes, and on the page's own thread that freezes the tab for
 * everyone who opens the document. Past the limit this throws, and ArtifactBody shows the text as it was written.
 */
function useMarkdownTree(markdown: string) {
  const [result, setResult] = useState<{ of: string; tree?: MarkdownTree; error?: Error }>();
  useEffect(() => {
    const worker = new MarkdownWorker();
    let limit: ReturnType<typeof setTimeout>;
    const stop = () => {
      clearTimeout(limit);
      worker.terminate();
      // An answer can already be on its way.
      worker.onmessage = null;
      worker.onerror = null;
    };
    const finish = (answer: { tree: MarkdownTree } | { error: Error }) => {
      stop();
      setResult({ of: markdown, ...answer });
    };
    worker.onmessage = ({ data }: MessageEvent<'ready' | MarkdownTree>) => {
      // The limit is for parsing, not for a slow network that is still loading the worker.
      if (data === 'ready') limit = setTimeout(() => finish({ error: new Error('It takes too long to parse') }), LIMIT_MS);
      else finish({ tree: data });
    };
    worker.onerror = () => finish({ error: new Error('It cannot be parsed') });
    worker.postMessage(markdown);
    return stop;
  }, [markdown]);
  // The error of an earlier text must not take down the text that replaced it.
  if (result?.error && result.of === markdown) throw result.error;
  return result?.tree;
}

/** A document's text. Raw HTML in it is shown as text, and links keep only safe protocols. */
export default function ArtifactMarkdown({ markdown }: { markdown: string }) {
  const { t } = useTranslation();
  const tree = useMarkdownTree(markdown);
  const page = useMemo(() => {
    if (!tree) return null;
    const useTree: Plugin<[], string, MarkdownTree> = function () {
      this.parser = () => tree;
    };
    return <Markdown remarkPlugins={[useTree]} components={components} />;
  }, [tree]);
  return (
    <div className="flex min-w-0 flex-col gap-4 text-[15px] leading-7 break-words">
      {page ?? (
        <p role="status" className="text-muted-foreground">
          {t('aiArtifact.loading')}
        </p>
      )}
    </div>
  );
}
