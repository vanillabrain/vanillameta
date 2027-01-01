import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize, MonitorPlay, Play, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ShownImages } from '../shownImages';
import { Deck, isSkipped, readSlide, withoutNotes } from './deck';
import PresenterView, { startedNow } from './PresenterView';
import SlideFrame from './SlideFrame';
import { usePresenterWindow } from './usePresenterWindow';

const NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'];
const LOOK_MS = 15_000;
const BACK = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'];

type Props = {
  deck: Deck;
  images?: ShownImages;
  from: number;
  onLookForNewer?: () => void;
  /** Told which slide was on the screen last. */
  onClose: (at: number) => void;
};

/** The slides as they were at the start, without the skipped ones, from the one at `from` on. */
function startAt(deck: Deck, images: ShownImages | undefined, from: number) {
  const shown = deck.slides.map((_, index) => index).filter(index => !isSkipped(deck.slides[index]));
  const order = shown.length ? shown : [Math.min(from, deck.slides.length - 1)];
  const step = order.findIndex(index => index >= from);
  return { deck, images, order, step: step < 0 ? order.length - 1 : step };
}

const isSame = (one: Deck, other: Deck) =>
  one === other || (one.style === other.style && one.slides.join('\n') === other.slides.join('\n'));

/**
 * Where a slide of an earlier version stands now: the same text, or else the same id, or else the same place. Of
 * several alike it is the one with as many before it.
 */
function placeIn(deck: Deck, earlier: Deck, at: number) {
  const slide = earlier.slides[at];
  const { id } = readSlide(slide);
  const alike = [(item: string) => item === slide, (item: string) => !!id && readSlide(item).id === id];
  for (const same of alike) {
    const places = (of: Deck) => of.slides.map((_, index) => index).filter(index => same(of.slides[index]));
    const now = places(deck);
    if (now.length) return now[Math.min(places(earlier).indexOf(at), now.length - 1)];
  }
  return at;
}

/** The slides alone on the whole screen, and in a second window what the person who speaks needs. */
function Presentation({ deck, images, from, onLookForNewer, onClose, presenter }: Props & { presenter: PresenterWindow }) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(() => startAt(deck, images, from));
  const { order, step } = playing;
  const shown = useMemo(() => withoutNotes(playing.deck.slides[order[step]]), [playing]);
  // Kept here, so that it goes on while the presenter window is closed.
  const [time, setTime] = useState(startedNow);
  const [whole, setWhole] = useState(false);
  const [moved, setMoved] = useState(false);
  const screen = useRef<HTMLDivElement>(null);
  const at = useRef(order[step]);
  at.current = order[step];
  const leave = useRef(() => undefined);
  // Its place in the slides as they are now, when a newer version was not taken.
  leave.current = () => void onClose(isSame(deck, playing.deck) ? at.current : placeIn(deck, playing.deck, at.current));
  const hasPresenter = useRef(false);
  hasPresenter.current = !!presenter.page;

  const goTo = (to: (step: number, last: number) => number) => {
    setMoved(true);
    presenter.forgetBlocked();
    setPlaying(now => ({ ...now, step: Math.min(now.order.length - 1, Math.max(0, to(now.step, now.order.length - 1))) }));
  };
  const go = (by: number) => goTo(now => now + by);
  const fill = () =>
    void screen.current
      ?.requestFullscreen?.()
      // Without the right to the whole screen, as in some frames, the slides still cover the page.
      .catch(() => undefined);

  const onKey = (event: { key: string; target: EventTarget | null; preventDefault: () => void }) => {
    if ([' ', 'Enter'].includes(event.key) && (event.target as Element | null)?.closest?.('button')) return;
    if (event.key === 'Escape') leave.current();
    else if (NEXT.includes(event.key)) go(1);
    else if (BACK.includes(event.key)) go(-1);
    else if (event.key === 'Home') goTo(() => 0);
    else if (event.key === 'End') goTo((_, last) => last);
    else return;
    event.preventDefault();
  };
  const { key } = presenter;
  key.current = onKey;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    screen.current?.focus();
    if (!hasPresenter.current) fill();
    const onChange = () => {
      const isWhole = !!document.fullscreenElement;
      setWhole(isWhole);
      // A browser may take the whole screen back when a window opens. That does not end a talk that has one.
      if (!isWhole && !hasPresenter.current) leave.current();
    };
    // From the whole page: a button that goes away once it is pressed leaves the focus nowhere.
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      key.current(event);
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      before?.focus?.({ preventScroll: true });
    };
  }, []);

  const look = useRef(onLookForNewer);
  look.current = onLookForNewer;
  useEffect(() => {
    // Only the presenter window can tell of a newer version.
    if (!presenter.page) return undefined;
    const timer = setInterval(() => look.current?.(), LOOK_MS);
    return () => clearInterval(timer);
  }, [presenter.page]);

  const control = cn(
    'cursor-pointer focus-visible:opacity-100 pointer-coarse:opacity-60',
    // Seen while the window is moved to the other screen, and then out of the way of the slides.
    presenter.page && !whole && !moved ? 'opacity-100' : 'opacity-0 group-hover/controls:opacity-100',
  );
  return (
    <>
      {createPortal(
        <div
          ref={screen}
          role="dialog"
          aria-modal="true"
          aria-label={t('aiArtifact.slides.present')}
          tabIndex={-1}
          className="fixed inset-0 z-[100] flex cursor-none items-center justify-center bg-black outline-none"
          onClick={() => go(1)}
        >
          <div className="w-[min(100vw,177.78vh)]">
            <SlideFrame
              style={playing.deck.style}
              slide={shown}
              ahead={playing.deck.slides}
              className="bg-black"
              images={playing.images}
              title={t('aiArtifact.slides.slide', { number: order[step] + 1 })}
            />
          </div>
          {/* A finger has no Escape key. For the others these stay out of sight until they are reached. */}
          <div
            className="group/controls absolute top-0 right-0 flex cursor-default gap-2 p-4"
            onClick={event => event.stopPropagation()}
          >
            {!presenter.page && (
              <Button
                size="icon"
                variant="secondary"
                aria-label={t('aiArtifact.slides.openPresenter')}
                title={t('aiArtifact.slides.openPresenter')}
                className={cn(control, 'pointer-coarse:hidden')}
                onClick={presenter.open}
              >
                <MonitorPlay />
              </Button>
            )}
            {!whole && (
              <Button variant="secondary" className={control} onClick={fill}>
                <Maximize />
                {t('aiArtifact.slides.wholeScreen')}
              </Button>
            )}
            <Button
              size="icon"
              variant="secondary"
              aria-label={t('aiArtifact.slides.leave')}
              className={control}
              onClick={() => leave.current()}
            >
              <X />
            </Button>
          </div>
          {presenter.blocked && (
            <p role="alert" className="absolute bottom-6 max-w-xl rounded-lg bg-background p-3 text-sm text-destructive">
              {t('aiArtifact.slides.blocked')}
            </p>
          )}
          <p role="status" className="sr-only">
            {t('aiArtifact.slides.position', { at: step + 1, total: order.length })}
          </p>
        </div>,
        document.body,
      )}
      {presenter.page &&
        createPortal(
          // What happens in that window is no key or click of the page around this one.
          <div onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
            <PresenterView
              deck={playing.deck}
              images={playing.images}
              order={order}
              step={step}
              time={time}
              onTime={setTime}
              onGo={go}
              onLeave={() => leave.current()}
              onTakeNewer={
                isSame(deck, playing.deck)
                  ? undefined
                  : () =>
                      setPlaying(now => {
                        const place = now.order[now.step];
                        return startAt(deck, images, placeIn(deck, now.deck, place));
                      })
              }
            />
          </div>,
          presenter.page.body,
        )}
    </>
  );
}

type PresenterWindow = {
  page: Document | null;
  open: () => void;
  /** The browser refused to open it. */
  blocked: boolean;
  forgetBlocked: () => void;
  /** What a key pressed in that window does. */
  key: React.MutableRefObject<(event: KeyboardEvent) => void>;
};

/** The buttons that start a talk, and the talk itself. */
export default function Present({
  onStart,
  short,
  onClose,
  ...talk
}: Props & {
  /** Before the slides are taken, for one that is still being written. */
  onStart?: () => void;
  /** Without words on a small screen. */
  short?: boolean;
}) {
  const { t } = useTranslation();
  const [presenting, setPresenting] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const key = useRef<(event: KeyboardEvent) => void>(() => undefined);
  const { page, open, close } = usePresenterWindow(event => key.current(event));
  const openPresenter = () => {
    const opened = open(t('aiArtifact.slides.presenter'));
    setBlocked(!opened);
    return opened;
  };
  const start = () => {
    onStart?.();
    setPresenting(true);
  };
  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setBlocked(false);
          start();
        }}
      >
        <Play />
        <span className={cn(short && 'max-sm:hidden')}>{t('aiArtifact.slides.present')}</span>
      </Button>
      {/* A phone has no second window. */}
      <Button
        variant="outline"
        size="icon"
        className="max-sm:hidden"
        aria-label={t('aiArtifact.slides.presentWithNotes')}
        title={t('aiArtifact.slides.presentWithNotes')}
        onClick={() => openPresenter() && start()}
      >
        <MonitorPlay />
      </Button>
      {blocked && !presenting && (
        <p role="alert" className="basis-full text-sm text-destructive">
          {t('aiArtifact.slides.blocked')}
        </p>
      )}
      {presenting && (
        <Presentation
          {...talk}
          presenter={{ page, key, blocked, forgetBlocked: () => setBlocked(false), open: openPresenter }}
          onClose={at => {
            close();
            setBlocked(false);
            setPresenting(false);
            onClose(at);
          }}
        />
      )}
    </>
  );
}
