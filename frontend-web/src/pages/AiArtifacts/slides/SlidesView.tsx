import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { partIn, SelectedPart } from '../selectedPart';
import type { ShownImages } from '../shownImages';
import { isSkipped, notesOf, readDeck } from './deck';
import Present from './Present';
import SlideFrame from './SlideFrame';

const SETTLED_MS = 200;

/** A deck to read: every slide small at the side, one of them large, and its notes. */
export default function SlidesView({
  html,
  images,
  at: kept,
  follow,
  onSelect,
  onLookForNewer,
}: {
  html: string;
  images?: ShownImages;
  /** Where the slide that is looked at is kept, for the editor and back. */
  at?: React.MutableRefObject<number>;
  /** Shows the newest slide, while an answer is written. */
  follow?: boolean;
  onSelect?: (part: SelectedPart | null) => void;
  /** Called again and again during a talk, to read the version that someone saves meanwhile. */
  onLookForNewer?: () => void;
}) {
  const { t } = useTranslation();
  const newest = useMemo(() => readDeck(html), [html]);
  const [talking, setTalking] = useState(false);
  const readable = useRef({ deck: newest, images });
  if (newest.slides.length) readable.current = { deck: newest, images };
  // A version without a slide, saved by someone meanwhile, does not end a talk. After it, the reader hears of it.
  const { deck, images: pictures } = talking ? readable.current : { deck: newest, images };
  const [chosen, setChosen] = useState(kept?.current ?? 0);
  const last = deck.slides.length - 1;
  const at = follow ? last : Math.min(chosen, last);
  const slide = deck.slides[at];
  const list = useRef<HTMLOListElement>(null);
  const select = useRef(onSelect);
  select.current = onSelect;
  const go = (to: number) => {
    const next = Math.min(last, Math.max(0, to));
    setChosen(next);
    if (kept) kept.current = next;
    select.current?.(null);
  };
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [at]);
  const watched = useRef<Document | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(settle.current), []);
  if (!slide) throw new Error('No slide');
  const notes = notesOf(slide);

  const onKeyDown = (event: { key: string; preventDefault: () => void }) => {
    const by = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    go(at + by);
  };
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;

  return (
    <section
      aria-label={t('aiArtifact.new.slides')}
      className="flex min-w-0 flex-col-reverse gap-3 sm:flex-row sm:items-start"
      onKeyDown={onKeyDown}
    >
      <ol
        ref={list}
        aria-label={t('aiArtifact.slides.list')}
        className="flex shrink-0 gap-2 overflow-auto p-1 sm:max-h-[var(--artifact-height)] sm:w-44 sm:flex-col"
      >
        {deck.slides.map((item, index) => (
          <li key={index} className="flex w-32 shrink-0 gap-2 sm:w-full">
            <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{index + 1}</span>
            <button
              type="button"
              aria-label={t('aiArtifact.slides.slide', { number: index + 1 })}
              aria-current={index === at ? 'true' : undefined}
              onClick={() => go(index)}
              className={cn(
                'min-w-0 flex-1 overflow-hidden rounded-md border border-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                index === at && 'border-primary ring-2 ring-primary',
                isSkipped(item) && 'opacity-40',
              )}
            >
              <SlideFrame style={deck.style} slide={item} images={images} title="" />
            </button>
          </li>
        ))}
      </ol>
      <div className="mx-auto flex w-full min-w-0 max-w-(--slide-width) flex-1 flex-col gap-3">
        <SlideFrame
          open={!!onSelect}
          style={deck.style}
          ahead={deck.slides}
          slide={slide}
          images={images}
          title={t('aiArtifact.slides.slide', { number: at + 1 })}
          className="rounded-xl border border-border shadow-sm"
          onDrawn={page => {
            if (watched.current === page) return;
            watched.current = page;
            page.addEventListener('keydown', event => keys.current(event));
            page.addEventListener('selectionchange', () => {
              clearTimeout(settle.current);
              settle.current = setTimeout(() => select.current?.(partIn(page.body, page.getSelection())), SETTLED_MS);
            });
          }}
        />
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('aiArtifact.slides.previous')}
            disabled={at === 0}
            onClick={() => go(at - 1)}
          >
            <ChevronLeft />
          </Button>
          <span role="status" className="min-w-14 text-center text-sm tabular-nums">
            {t('aiArtifact.slides.position', { at: at + 1, total: deck.slides.length })}
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('aiArtifact.slides.next')}
            disabled={at === last}
            onClick={() => go(at + 1)}
          >
            <ChevronRight />
          </Button>
          {isSkipped(slide) && <span className="text-xs text-muted-foreground">{t('aiArtifact.slides.skipped')}</span>}
          {!follow && (
            <div className="ml-auto flex flex-wrap justify-end gap-1">
              <Present
                deck={deck}
                images={pictures}
                from={at}
                onLookForNewer={onLookForNewer}
                onStart={() => setTalking(true)}
                onClose={to => {
                  setTalking(false);
                  go(to);
                }}
              />
            </div>
          )}
        </div>
        {notes && (
          <div className="rounded-xl border border-border bg-card p-4">
            <h2 className="text-xs font-medium text-muted-foreground">{t('aiArtifact.slides.notes')}</h2>
            <p className="mt-1 text-sm break-words whitespace-pre-wrap">{notes}</p>
          </div>
        )}
      </div>
    </section>
  );
}
