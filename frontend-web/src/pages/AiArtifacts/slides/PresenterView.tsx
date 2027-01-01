import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { ShownImages } from '../shownImages';
import { Deck, notesOf } from './deck';
import SlideFrame from './SlideFrame';

const two = (value: number) => String(value).padStart(2, '0');

export function lasted(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const rest = `${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
  return seconds < 3600 ? rest : `${Math.floor(seconds / 3600)}:${rest}`;
}

/** The time that a talk has taken: since `from`, or stopped when that is null, and what was counted before it. */
export type TalkTime = { from: number | null; before: number };
export const startedNow = (): TalkTime => ({ from: Date.now(), before: 0 });

/** Counted from the clock and not from the ticks, which come late in a window that is not looked at. */
function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick);
  }, []);
  return now;
}

/** What only the person who speaks sees: the notes, what comes next, and the time. */
export default function PresenterView({
  deck,
  images,
  order,
  step,
  time,
  onTime,
  onGo,
  onTakeNewer,
  onLeave,
}: {
  deck: Deck;
  images?: ShownImages;
  /** The slides that are presented, by their place in the deck. */
  order: number[];
  step: number;
  time: TalkTime;
  onTime: (next: (time: TalkTime) => TalkTime) => void;
  onGo: (by: number) => void;
  /** Given when a newer version was saved since the slides on the screen. */
  onTakeNewer?: () => void;
  onLeave: () => void;
}) {
  const { t, i18n } = useTranslation();
  const now = useClock();
  const running = time.from !== null;
  const spent = time.before + (time.from === null ? 0 : Math.max(0, now - time.from));
  const toggle = () =>
    onTime(({ from, before }) =>
      from === null ? { from: Date.now(), before } : { from: null, before: before + Date.now() - from },
    );
  const reset = () => onTime(({ from }) => ({ from: from === null ? null : Date.now(), before: 0 }));
  const notes = notesOf(deck.slides[order[step]]);
  const next = order[step + 1];
  const label = 'text-xs font-medium text-muted-foreground';
  return (
    <main className="flex h-dvh flex-col gap-4 bg-background p-4 text-foreground">
      <header className="flex flex-wrap items-center gap-2">
        <span role="timer" aria-label={t('aiArtifact.slides.elapsed')} className="text-3xl font-semibold tabular-nums">
          {lasted(spent)}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t(running ? 'aiArtifact.slides.pauseTimer' : 'aiArtifact.slides.runTimer')}
          onClick={toggle}
        >
          {running ? <Pause /> : <Play />}
        </Button>
        <Button variant="ghost" size="icon" aria-label={t('aiArtifact.slides.resetTimer')} onClick={reset}>
          <RotateCcw />
        </Button>
        <time className="ml-auto text-lg text-muted-foreground tabular-nums">
          {new Date(now).toLocaleTimeString(i18n?.language, { hour: 'numeric', minute: '2-digit' })}
        </time>
        <Button variant="outline" onClick={onLeave}>
          <X />
          {t('aiArtifact.slides.leave')}
        </Button>
      </header>
      {onTakeNewer && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted p-3 text-sm"
        >
          <span className="min-w-0 flex-1">{t('aiArtifact.slides.newer')}</span>
          <Button variant="outline" onClick={onTakeNewer}>
            {t('aiArtifact.slides.takeNewerNow')}
          </Button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[3fr_2fr] gap-4">
        <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto">
          <h2 className={label}>{t('aiArtifact.slides.nowShown')}</h2>
          <SlideFrame
            style={deck.style}
            slide={deck.slides[order[step]]}
            ahead={deck.slides}
            images={images}
            title={t('aiArtifact.slides.nowShown')}
            className="shrink-0 rounded-lg ring-1 ring-border"
          />
          <div className="flex items-center gap-1">
            <Button
              variant="outline"
              size="icon"
              aria-label={t('aiArtifact.slides.previous')}
              disabled={step === 0}
              onClick={() => onGo(-1)}
            >
              <ChevronLeft />
            </Button>
            <span className="min-w-16 text-center text-sm tabular-nums">
              {t('aiArtifact.slides.position', { at: step + 1, total: order.length })}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label={t('aiArtifact.slides.next')}
              disabled={next === undefined}
              onClick={() => onGo(1)}
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <h2 className={label}>{t('aiArtifact.slides.comesNext')}</h2>
          {next === undefined ? (
            <p className="text-sm text-muted-foreground">{t('aiArtifact.slides.lastSlide')}</p>
          ) : (
            <SlideFrame
              style={deck.style}
              slide={deck.slides[next]}
              ahead={deck.slides}
              images={images}
              title={t('aiArtifact.slides.comesNext')}
              className="shrink-0 rounded-lg ring-1 ring-border"
            />
          )}
          <h2 className={label}>{t('aiArtifact.slides.notes')}</h2>
          <p
            // Starts at the top again on each slide.
            key={step}
            className="min-h-0 flex-1 overflow-y-auto text-lg leading-relaxed break-words whitespace-pre-wrap"
          >
            {notes || <span className="text-sm text-muted-foreground">{t('aiArtifact.slides.noNotes')}</span>}
          </p>
        </div>
      </div>
    </main>
  );
}
