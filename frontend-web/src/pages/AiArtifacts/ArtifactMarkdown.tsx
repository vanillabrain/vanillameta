import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { Components, defaultUrlTransform } from 'react-markdown';
import { cn } from '@/lib/utils';
import type { MarkdownTree } from './parseMarkdown';
import { readMarkdown } from './readMarkdown';
import { ImagesContext, imageAt } from './shownImages';

const PAGE = 'flex min-w-0 flex-col gap-4 text-[15px] leading-7 break-words';

type HeadingProps = React.PropsWithChildren<unknown>;

// The page title is the h1, so a document's headings start one level below it.
const heading = (Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6', size: string) =>
  function Heading({ children }: HeadingProps) {
    return <Tag className={cn('font-semibold tracking-tight text-balance first:mt-0', size)}>{children}</Tag>;
  };

/** The artifact's own pictures only: loading one from elsewhere would tell its server who opened it and when. */
function Picture({ src, alt }: { src?: string; alt?: string }) {
  const url = imageAt(src, useContext(ImagesContext));
  if (url) return <img src={url} alt={alt ?? ''} className="h-auto max-w-full rounded-lg" />;
  if (src?.startsWith('vm-image:')) return <span className="text-muted-foreground">{alt}</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">
      {alt || src}
    </a>
  );
}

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
  img: ({ src, alt }) => <Picture src={src} alt={alt} />,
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

const urlTransform = (url: string, name: string) =>
  name === 'src' && url.startsWith('vm-image:') ? url : defaultUrlTransform(url);

/** A parsed document. The worker's tree replaces the empty one that react-markdown makes here. */
export function MarkdownPage({ tree }: { tree: MarkdownTree }) {
  const page = useMemo(
    () => <Markdown rehypePlugins={[() => () => tree]} components={components} urlTransform={urlTransform} />,
    [tree],
  );
  return <div className={PAGE}>{page}</div>;
}

/** Past the time limit this throws, and ArtifactBody shows the text as it was written. */
function useMarkdownTree(markdown: string) {
  const [result, setResult] = useState<{ of: string; tree?: MarkdownTree; error?: Error }>();
  useEffect(() => readMarkdown(markdown, answer => setResult({ of: markdown, ...answer })), [markdown]);
  // The error of an earlier text must not take down the text that replaced it.
  if (result?.error && result.of === markdown) throw result.error;
  return result?.tree;
}

/** A document's text. Raw HTML in it is shown as text, and links keep only safe protocols. */
export default function ArtifactMarkdown({ markdown }: { markdown: string }) {
  const { t } = useTranslation();
  const tree = useMarkdownTree(markdown);
  if (tree) return <MarkdownPage tree={tree} />;
  return (
    <div className={PAGE}>
      <p role="status" className="text-muted-foreground">
        {t('aiArtifact.loading')}
      </p>
    </div>
  );
}
