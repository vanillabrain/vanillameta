import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Copy, Ellipsis, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Board, BoardSize } from './boards';
import { DESIGN_LIMITS } from './rules';

export const SIZES: ({ key: string } & BoardSize)[] = [
  { key: 'poster', width: 1080, height: 1350 },
  { key: 'a4', width: 794, height: 1123 },
  { key: 'a3', width: 1123, height: 1587 },
  { key: 'phone', width: 390, height: 844 },
  { key: 'web', width: 1440, height: 900 },
];

type Props = {
  board: Board;
  active: boolean;
  /** Its place in the row, and how many there are. */
  at: number;
  count: number;
  /** #rrggbb, asked when the menu opens. */
  backgroundNow: () => string;
  onChange: (change: Partial<BoardSize & { name: string; background: string }>, tag?: string) => void;
  onMove: (by: -1 | 1) => void;
  onCopy: () => void;
  onRemove: () => void;
};

/** Screen px that the menu takes beside a board. */
const MENU = 300;

const { min, max } = DESIGN_LIMITS.side;
const sideOf = (text: string) => (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null);

function SizeForm({ board, onSize }: { board: Board; onSize: (size: BoardSize) => void }) {
  const { t } = useTranslation();
  const say = (key: string) => t(`aiArtifact.design.edit.${key}`, { min, max });
  const [sides, setSides] = useState({ width: String(board.width), height: String(board.height) });
  useEffect(() => setSides({ width: String(board.width), height: String(board.height) }), [board.width, board.height]);
  const width = sideOf(sides.width);
  const height = sideOf(sides.height);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={event => {
        event.preventDefault();
        if (width && height) onSize({ width, height });
      }}
    >
      <p className="font-medium">{say('size')}</p>
      <div className="flex flex-wrap gap-1">
        {SIZES.map(size => {
          const isNow = size.width === board.width && size.height === board.height;
          return (
            <Button
              key={size.key}
              type="button"
              size="sm"
              variant={isNow ? 'secondary' : 'outline'}
              aria-pressed={isNow}
              title={`${size.width} × ${size.height}`}
              onClick={() => onSize({ width: size.width, height: size.height })}
            >
              {say(`sizes.${size.key}`)}
            </Button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
        {(['width', 'height'] as const).map(side => (
          <Input
            key={side}
            inputMode="numeric"
            aria-label={say(side)}
            title={say(side)}
            aria-invalid={sideOf(sides[side]) === null}
            className="h-8 min-w-0"
            value={sides[side]}
            onChange={event => setSides({ ...sides, [side]: event.target.value.trim() })}
          />
        ))}
        <Button type="submit" size="sm" disabled={!width || !height}>
          {say('applySize')}
        </Button>
      </div>
      <p className={cn('text-xs text-muted-foreground', (!width || !height) && 'text-destructive')}>
        {say(width && height ? 'sizeHint' : 'sizeRange')}
      </p>
    </form>
  );
}

/** The name and size above a board, and what can be done with the board as a whole. */
export default function BoardHead({ board, active, at, count, backgroundNow, onChange, onMove, onCopy, onRemove }: Props) {
  const { t } = useTranslation();
  const say = (key: string) => t(`aiArtifact.design.edit.${key}`, { name: board.name });
  const [name, setName] = useState<string | null>(null);
  const [background, setBackground] = useState('#ffffff');
  const [open, setOpen] = useState(false);
  const [hasRoom, setHasRoom] = useState(true);
  const field = useRef<HTMLInputElement>(null);
  const head = useRef<HTMLDivElement>(null);
  useEffect(() => field.current?.select(), [name === null]);
  const rename = () => {
    const next = name?.trim();
    setName(null);
    if (next && next !== board.name) onChange({ name: next });
  };
  /** The board may go to another place or away, and its menu with it. */
  const leaving = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <div
      ref={head}
      className={cn('flex h-8 min-w-0 items-center gap-1 text-xs', active ? 'text-primary' : 'text-muted-foreground')}
    >
      {name === null ? (
        <button
          type="button"
          aria-label={say('rename')}
          title={say('rename')}
          className="min-w-8 truncate rounded text-left font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => setName(board.name)}
        >
          {board.name}
        </button>
      ) : (
        <Input
          ref={field}
          autoFocus
          aria-label={say('name')}
          maxLength={DESIGN_LIMITS.name}
          className="h-7 min-w-24 bg-background text-xs text-foreground"
          value={name}
          onChange={event => setName(event.target.value)}
          onBlur={rename}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter') rename();
            if (event.key === 'Escape') setName(null);
          }}
        />
      )}
      <span className="min-w-0 shrink-[9] truncate tabular-nums">
        {board.width} × {board.height}
      </span>
      <Popover
        open={open}
        onOpenChange={next => {
          if (next) {
            setBackground(backgroundNow());
            const { left, right } = head.current.getBoundingClientRect();
            setHasRoom(Math.max(left, window.innerWidth - right) >= MENU);
          }
          setOpen(next);
        }}
      >
        <PopoverAnchor virtualRef={head} />
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label={say('menu')}
            title={say('menu')}
          >
            <Ellipsis />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          // Beside the board, which shows what is changed.
          side={hasRoom ? 'right' : 'bottom'}
          align={hasRoom ? 'start' : 'end'}
          className="gap-3"
          aria-label={say('menu')}
        >
          <SizeForm board={board} onSize={size => onChange(size)} />
          <label className="flex items-center justify-between gap-2 font-medium">
            {say('background')}
            <input
              type="color"
              className="h-8 w-14 cursor-pointer rounded-lg border border-input bg-background p-1"
              value={background}
              onChange={event => {
                setBackground(event.target.value);
                onChange({ background: event.target.value }, 'background');
              }}
            />
          </label>
          <div className="grid grid-cols-2 gap-1 border-t border-border pt-2">
            <Button type="button" variant="ghost" size="sm" disabled={at === 0} onClick={leaving(() => onMove(-1))}>
              <ArrowLeft />
              {say('left')}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={at === count - 1} onClick={leaving(() => onMove(1))}>
              <ArrowRight />
              {say('right')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={count >= DESIGN_LIMITS.boards}
              onClick={leaving(onCopy)}
            >
              <Copy />
              {say('copy')}
            </Button>
            <Button type="button" variant="ghost" size="sm" disabled={count === 1} onClick={leaving(onRemove)}>
              <Trash2 />
              {say('remove')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
