import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiArtifactDraft } from '@/api/aiArtifactService';
import ChartErrorBoundary from '@/components/ErrorBoundary/ChartErrorBoundary';
import { drawable, finishedJson } from './answerDraft';
import ArtifactBody, { DocumentFrame } from './ArtifactBody';
import { MarkdownPage } from './ArtifactMarkdown';
import type { MarkdownTree } from './parseMarkdown';
import { readMarkdown } from './readMarkdown';
import { ImagesContext, ShownImages } from './shownImages';
import { finishedBoards } from './design/boards';
import DesignView from './design/DesignView';
import { finishedSlides } from './slides/deck';
import SlidesView from './slides/SlidesView';

function Nothing() {
  const { t } = useTranslation();
  return <p className="p-6 text-sm text-muted-foreground">{t('aiArtifact.ai.draftEmpty')}</p>;
}

/** The next text goes to the parser when the last one is back, so text that keeps coming never starves the page. */
function DraftDocument({ text }: { text: string }) {
  const [asked, setAsked] = useState(text);
  const [page, setPage] = useState<{ of: string; tree?: MarkdownTree }>();
  useEffect(
    () => readMarkdown(asked, answer => setPage(last => ({ of: asked, tree: 'tree' in answer ? answer.tree : last?.tree }))),
    [asked],
  );
  useEffect(() => {
    if (page?.of === asked) setAsked(text);
  }, [page, asked, text]);
  return <DocumentFrame>{page?.tree ? <MarkdownPage tree={page.tree} /> : <Nothing />}</DocumentFrame>;
}

/** The code, not the page: the frame that keeps a page apart starts over on every change. */
function DraftCode({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (box.current && following.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={box}
      // Someone who scrolled up to read stays there.
      onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
        following.current = scrollHeight - scrollTop - clientHeight < 40;
      }}
      className="h-[min(var(--artifact-height),60dvh)] overflow-auto rounded-xl border border-border bg-card p-4 font-mono text-xs leading-5 break-words whitespace-pre-wrap"
    >
      {text}
    </pre>
  );
}

function DraftData({ kind, text }: { kind: 'sheet' | 'chart'; text: string }) {
  const json = finishedJson(text);
  // Made again only when another row or series is finished: a chart starts over on a new object.
  const artifact = useMemo(() => {
    const content = drawable(kind, json);
    return content && { kind, content };
  }, [kind, json]);
  return artifact ? <ArtifactBody artifact={artifact} reader="member" /> : <Nothing />;
}

function DraftSlides({ text, images }: { text: string; images: ShownImages }) {
  const html = finishedSlides(text);
  return html ? <SlidesView html={html} images={images} follow /> : <Nothing />;
}

function DraftDesign({ text, images }: { text: string; images: ShownImages }) {
  const html = finishedBoards(text);
  return html ? <DesignView html={html} images={images} follow /> : <Nothing />;
}

/** The answer while the AI writes it. Nothing here is saved; the finished artifact takes its place. */
export default function DraftPreview({ draft, images }: { draft: AiArtifactDraft; images?: ShownImages }) {
  const { t } = useTranslation();
  const { kind, title, text, images: sent } = draft;
  const shown = useMemo(() => ({ ...images, ...sent }), [images, sent]);
  return (
    <section aria-label={t('aiArtifact.ai.draft')} aria-busy="true" className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-col">
        <p className="truncate font-semibold">{title}</p>
        <p className="text-xs text-muted-foreground">{t('aiArtifact.ai.draftHint')}</p>
      </div>
      {/* A half-written text that cannot be drawn must not take down the form: leaving it stops the request. */}
      <ChartErrorBoundary resetKey={text} fallback={<Nothing />}>
        {kind === 'html' ? (
          <DraftCode text={text} />
        ) : kind === 'slides' ? (
          <DraftSlides text={text} images={shown} />
        ) : kind === 'design' ? (
          <DraftDesign text={text} images={shown} />
        ) : kind === 'document' ? (
          <ImagesContext.Provider value={shown}>
            <DraftDocument text={text} />
          </ImagesContext.Provider>
        ) : (
          <DraftData kind={kind} text={text} />
        )}
      </ChartErrorBoundary>
    </section>
  );
}
