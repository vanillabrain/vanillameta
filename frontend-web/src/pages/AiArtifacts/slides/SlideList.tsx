import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Ellipsis, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { ShownImages } from '../shownImages';
import { Deck, isSkipped } from './deck';
import { Layout, LAYOUTS } from './layouts';
import SlideFrame from './SlideFrame';

type Props = {
  deck: Deck;
  images: ShownImages;
  at: number;
  onGo: (to: number) => void;
  onAdd: (layout: Layout) => void;
  onMove: (from: number, to: number) => void;
  onDuplicate: (index: number) => void;
  onSkip: (index: number) => void;
  onRemove: (index: number) => void;
};

/** Every slide small, to pick, order, copy, skip and remove. */
export default function SlideList({ deck, images, at, onGo, onAdd, onMove, onDuplicate, onSkip, onRemove }: Props) {
  const { t } = useTranslation();
  const list = useRef<HTMLOListElement>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const count = deck.slides.length;
  /** The slide that had the keyboard is gone, or a new one took its place. */
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    list.current?.children[at]?.querySelector('button')?.focus({ preventScroll: true });
  }, [count, at]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [at]);
  const focus = (index: number) => {
    onGo(index);
    list.current?.children[index]?.querySelector('button')?.focus({ preventScroll: true });
  };
  return (
    <div className="flex shrink-0 gap-2 sm:w-48 sm:flex-col">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" className="shrink-0">
            <Plus />
            {t('aiArtifact.slides.add')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {LAYOUTS.map(layout => (
            <DropdownMenuItem key={layout} onSelect={() => onAdd(layout)}>
              {t(`aiArtifact.slides.layout.${layout}`)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ol
        ref={list}
        aria-label={t('aiArtifact.slides.list')}
        className="flex min-w-0 gap-2 overflow-auto p-1 sm:max-h-[var(--artifact-height)] sm:flex-col"
      >
        {deck.slides.map((slide, index) => {
          const skipped = isSkipped(slide);
          return (
            <li
              key={index}
              draggable
              className={cn(
                'group relative flex w-36 shrink-0 gap-1 rounded-md sm:w-full',
                over === index && dragged !== null && dragged !== index && 'ring-2 ring-primary ring-offset-2',
              )}
              onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move';
                setDragged(index);
              }}
              onDragOver={event => {
                if (dragged === null) return;
                event.preventDefault();
                setOver(index);
              }}
              onDragEnd={() => {
                setDragged(null);
                setOver(null);
              }}
              onDrop={event => {
                if (dragged === null) return;
                event.preventDefault();
                if (dragged !== index) onMove(dragged, index);
              }}
            >
              <span className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{index + 1}</span>
              <button
                type="button"
                aria-label={
                  t('aiArtifact.slides.slide', { number: index + 1 }) +
                  (skipped ? `, ${t('aiArtifact.slides.skipped')}` : '')
                }
                aria-current={index === at ? 'true' : undefined}
                onClick={() => onGo(index)}
                onKeyDown={event => {
                  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
                  const to = index + (by ?? 0);
                  refocus.current = !by;
                  if (by && to >= 0 && to < count) focus(to);
                  else if ((event.key === 'Delete' || event.key === 'Backspace') && count > 1) onRemove(index);
                  else if (event.key.toLowerCase() === 'd' && (event.metaKey || event.ctrlKey)) onDuplicate(index);
                  else if (!by) {
                    refocus.current = false;
                    return;
                  }
                  event.preventDefault();
                }}
                className={cn(
                  'min-w-0 flex-1 overflow-hidden rounded-md border border-border outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  index === at && 'border-primary ring-2 ring-primary',
                  skipped && 'opacity-40',
                )}
              >
                <SlideFrame style={deck.style} slide={slide} images={images} title="" />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon-sm"
                    className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
                    aria-label={t('aiArtifact.slides.menu', { number: index + 1 })}
                  >
                    <Ellipsis />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-44">
                  <DropdownMenuItem onSelect={() => onDuplicate(index)}>
                    <Copy />
                    {t('aiArtifact.slides.duplicate')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onSkip(index)}>
                    <EyeOff />
                    {t(skipped ? 'aiArtifact.slides.unskip' : 'aiArtifact.slides.skip')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(index, index - 1)}>
                    <ArrowUp />
                    {t('aiArtifact.slides.up')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={index === count - 1} onSelect={() => onMove(index, index + 1)}>
                    <ArrowDown />
                    {t('aiArtifact.slides.down')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={count === 1} onSelect={() => onRemove(index)}>
                    <Trash2 />
                    {t('aiArtifact.slides.remove')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
