import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { ShownImages } from '../shownImages';
import { Deck, isSkipped } from './deck';
import SlideFrame from './SlideFrame';

const NEXT = ['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'];
const BACK = ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'];

/** The slides alone on the whole screen, without the skipped ones. */
export default function Present({
  deck,
  images,
  from,
  onClose,
}: {
  deck: Deck;
  images?: ShownImages;
  from: number;
  /** Told which slide was on the screen last. */
  onClose: (at: number) => void;
}) {
  const { t } = useTranslation();
  const [order] = useState(() => {
    const shown = deck.slides.map((_, index) => index).filter(index => !isSkipped(deck.slides[index]));
    return shown.length ? shown : [from];
  });
  const [step, setStep] = useState(() =>
    Math.max(
      0,
      order.findIndex(index => index >= from),
    ),
  );
  const screen = useRef<HTMLDivElement>(null);
  const at = useRef(order[step]);
  at.current = order[step];
  const close = useRef(onClose);
  close.current = onClose;
  const go = (by: number) => setStep(now => Math.min(order.length - 1, Math.max(0, now + by)));

  useEffect(() => {
    const leave = () => close.current(at.current);
    const before = document.activeElement as HTMLElement | null;
    screen.current?.focus();
    // Without the right to the whole screen, as in some frames, the slides still cover the page.
    let whole = false;
    void screen.current
      ?.requestFullscreen?.()
      .then(() => {
        whole = true;
      })
      .catch(() => undefined);
    const onChange = () => {
      if (whole && !document.fullscreenElement) leave();
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
      before?.focus?.({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      ref={screen}
      role="dialog"
      aria-modal="true"
      aria-label={t('aiArtifact.slides.present')}
      tabIndex={-1}
      className="fixed inset-0 z-[100] flex cursor-none items-center justify-center bg-black outline-none"
      onClick={() => go(1)}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') onClose(at.current);
        else if (NEXT.includes(event.key)) go(1);
        else if (BACK.includes(event.key)) go(-1);
        else if (event.key === 'Home') setStep(0);
        else if (event.key === 'End') setStep(order.length - 1);
        else return;
        event.preventDefault();
      }}
    >
      <div className="w-[min(100vw,177.78vh)]">
        <SlideFrame
          style={deck.style}
          slide={deck.slides[order[step]]}
          images={images}
          title={t('aiArtifact.slides.slide', { number: order[step] + 1 })}
        />
      </div>
      {/* A finger has no Escape key. For the others it stays out of sight until it is reached. */}
      <Button
        size="icon"
        variant="secondary"
        aria-label={t('aiArtifact.slides.leave')}
        className="absolute top-4 right-4 cursor-pointer opacity-0 hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60"
        onClick={event => {
          event.stopPropagation();
          onClose(at.current);
        }}
        onKeyDown={event => ['Enter', ' '].includes(event.key) && event.stopPropagation()}
      >
        <X />
      </Button>
      <p role="status" className="sr-only">
        {t('aiArtifact.slides.position', { at: step + 1, total: order.length })}
      </p>
    </div>,
    document.body,
  );
}
