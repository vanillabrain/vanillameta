import React, { useContext, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown, { Components, defaultUrlTransform } from 'react-markdown';
import { cn } from '@/lib/utils';
import { LOOK } from './documentLook';
import type { MarkdownTree } from './parseMarkdown';
import { readMarkdown } from './readMarkdown';
import { ImagesContext, imageAt } from './shownImages';

type HeadingProps = React.PropsWithChildren<unknown>;

// The page title is the h1, so a document's headings start one level below it.
const heading = (Tag: 'h2' | 'h3' | 'h4' | 'h5' | 'h6', size: string) =>
  function Heading({ children }: HeadingProps) {
    return <Tag className={cn(LOOK.heading, size)}>{children}</Tag>;
  };

/** The artifact's own pictures only: loading one from elsewhere would tell its server who opened it and when. */
function Picture({ src, alt }: { src?: string; alt?: string }) {
  const url = imageAt(src, useContext(ImagesContext));
  if (url) return <img src={url} alt={alt ?? ''} className={LOOK.img} />;
  if (src?.startsWith('vm-image:')) return <span className="text-muted-foreground">{alt}</span>;
  return (
    <a href={src} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline">
      {alt || src}
    </a>
  );
}

const components: Components = {
  h1: heading('h2', LOOK.h1),
  h2: heading('h3', LOOK.h2),
  h3: heading('h4', LOOK.h3),
  h4: heading('h5', LOOK.h4),
  h5: heading('h6', LOOK.h5),
  h6: heading('h6', LOOK.h6),
  // A footnote and its way back stay on the page.
  a: ({ href, id, children }) => (
    <a
      id={id}
      href={href}
      {...(href?.startsWith('#') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
      className={LOOK.a}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) => <Picture src={src} alt={alt} />,
  table: ({ children }) => (
    <div className={LOOK.tableFrame}>
      <table className={LOOK.table}>{children}</table>
    </div>
  ),
  th: ({ children, style }) => (
    <th style={style} className={LOOK.th}>
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className={LOOK.td}>
      {children}
    </td>
  ),
  ul: ({ children, className }) => (
    <ul className={className?.includes('task-list') ? LOOK.taskList : LOOK.ul}>{children}</ul>
  ),
  ol: ({ children, start }) => (
    <ol start={start} className={LOOK.ol}>
      {children}
    </ol>
  ),
  blockquote: ({ children }) => <blockquote className={LOOK.blockquote}>{children}</blockquote>,
  pre: ({ children }) => <pre className={LOOK.pre}>{children}</pre>,
  code: ({ children }) => <code className={LOOK.code}>{children}</code>,
  hr: () => <hr className={LOOK.hr} />,
};

const urlTransform = (url: string, name: string) =>
  name === 'src' && url.startsWith('vm-image:') ? url : defaultUrlTransform(url);

/** A parsed document. The worker's tree replaces the empty one that react-markdown makes here. */
export function MarkdownPage({ tree }: { tree: MarkdownTree }) {
  const page = useMemo(
    () => <Markdown rehypePlugins={[() => () => tree]} components={components} urlTransform={urlTransform} />,
    [tree],
  );
  return <div className={LOOK.page}>{page}</div>;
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
    <div className={LOOK.page}>
      <p role="status" className="text-muted-foreground">
        {t('aiArtifact.loading')}
      </p>
    </div>
  );
}
