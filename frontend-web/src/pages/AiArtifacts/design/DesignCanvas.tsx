import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { Board } from './boards';

const GAP = 80;
const LEAST_GAP = 24;
const LEAST_ZOOM = 0.05;
/** Narrower than this, one board fills the width. */
const NARROW = 640;

type CanvasProps = {
  boards: Board[];
  active: string;
  onActive: (id: string) => void;
  label: string;
  draw: (board: Board, zoom: number) => React.ReactNode;
  /** Above a board, instead of its name and size. */
  head?: (board: Board) => React.ReactNode;
  tools?: React.ReactNode;
};
export type CanvasHandle = {
  /** Scrolls the board into sight. */
  show: (id: string) => void;
};

/** As large as all boards fit side by side in the width, and each in the height. */
function fitting(boards: Board[], { width, height }: { width: number; height: number }, active: Board) {
  if (width < NARROW) return width / active.width;
  const across = boards.reduce((total, board) => total + board.width, 0);
  const tallest = Math.max(...boards.map(board => board.height));
  const gaps = boards.length - 1;
  const wide = width / (across + GAP * gaps);
  const zoom = wide * GAP >= LEAST_GAP ? wide : (width - LEAST_GAP * gaps) / across;
  return Math.max(LEAST_ZOOM, Math.min(1, zoom, height / tallest));
}

/** The boards of a design in one row, for the reader, the public page and the editor. */
const DesignCanvas = forwardRef<CanvasHandle, CanvasProps>(function DesignCanvas(
  { boards, active, onActive, label, draw, head, tools },
  handle,
) {
  const place = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLElement>());
  const [room, setRoom] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const measure = () =>
      setRoom({ width: place.current?.clientWidth ?? 0, height: Math.max(320, window.innerHeight - 260) });
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(place.current);
    return () => watcher.disconnect();
  }, []);
  useImperativeHandle(handle, () => ({
    show: id => items.current.get(id)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }),
  }));

  const zoom = fitting(boards, room, boards.find(({ id }) => id === active) ?? boards[0]);
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-3">
      {tools}
      {/* The padding keeps the ring of a board in sight; the margin takes it back from the width. */}
      <div className="-m-1 overflow-x-auto p-1">
        <div ref={place} className="w-full" />
        <ul className="flex w-max min-w-full items-start justify-center" style={{ gap: Math.max(LEAST_GAP, GAP * zoom) }}>
          {boards.map(board => (
            <li
              key={board.id}
              ref={element => {
                if (element) items.current.set(board.id, element);
                else items.current.delete(board.id);
              }}
              className="flex shrink-0 flex-col gap-1.5"
              style={{ width: board.width * zoom }}
              onPointerDown={() => onActive(board.id)}
            >
              {head ? (
                head(board)
              ) : (
                <button
                  type="button"
                  aria-current={board.id === active ? 'true' : undefined}
                  title={`${board.name}, ${board.width} × ${board.height}`}
                  onClick={() => onActive(board.id)}
                  className={cn(
                    'flex h-6 min-w-0 items-baseline gap-1.5 rounded text-left text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                    board.id === active && 'text-primary',
                  )}
                >
                  <span className="truncate font-medium">{board.name}</span>
                  <span className="shrink-[9] truncate tabular-nums">
                    {board.width} × {board.height}
                  </span>
                </button>
              )}
              {draw(board, zoom)}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
});

export default DesignCanvas;
