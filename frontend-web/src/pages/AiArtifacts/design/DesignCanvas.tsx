import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Board } from './boards';

const GAP = 80;
const LEAST_GAP = 24;
const ZOOM = { min: 0.05, max: 4, step: 1.25 };
/** Narrower than this, one board fills the width at first, and the edge of the next one tells that there are more. */
const NARROW = 640;
const PEEK = 20;
/** Screen px around the boards, and above each for its name. */
const EDGE = 32;
const NARROW_EDGE = 12;
const HEAD = 38;
/** Screen px before a press becomes a pan. */
const STILL = 4;
/** Without a new scroll for so long, scrolling is over. */
const SETTLED_MS = 150;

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

type Point = { x: number; y: number };
type Room = { width: number; height: number };
/** A point of a board that stays under a point of the window while the zoom changes. */
type Anchor = { id: string; on: Point; at: Point };
/** Where an anchor was left. Until something else scrolls, the next step of the zoom goes on with it. */
type Kept = { anchor: Anchor; zoom: number; left: number; top: number };
type Pan = { id: number; from: Point; left: number; top: number; moved: boolean };

const within = (zoom: number) => Math.min(ZOOM.max, Math.max(ZOOM.min, zoom));
const between = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** As large as all boards fit side by side in the width, and each in the height. */
function wholeRow(boards: Board[], { width, height }: Room, edge: number) {
  const across = boards.reduce((total, board) => total + board.width, 0);
  const tallest = Math.max(...boards.map(board => board.height));
  const gaps = boards.length - 1;
  const inside = width - 2 * edge - 1;
  const wide = inside / (across + GAP * gaps);
  const zoom = wide * GAP >= LEAST_GAP ? wide : (inside - LEAST_GAP * gaps) / across;
  return within(Math.min(1, zoom, (height - 2 * edge - HEAD) / tallest));
}

/** What stands in the menu of a board is not on the canvas, but its events come by too. */
const isOn = ({ currentTarget, target }: React.SyntheticEvent) => currentTarget.contains(target as Node);

/** Whether the space bar belongs to what has the keyboard. A button that was only clicked has no more use for it. */
const takesSpace = (target: EventTarget | null) =>
  target instanceof Element && target.matches('input, textarea, select, [contenteditable], :focus-visible:is(button, a)');

/** The boards of a design in one row, to look at from near and far. For the reader, the public page and the editor. */
const DesignCanvas = forwardRef<CanvasHandle, CanvasProps>(function DesignCanvas(
  { boards, active, onActive, label, draw, head, tools },
  handle,
) {
  const { t } = useTranslation();
  const say = (key: string) => t(`aiArtifact.design.view.${key}`);
  const place = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLElement>());
  const [room, setRoom] = useState<Room>({ width: 0, height: 0 });
  /** `start`: all boards, or on a phone the one that is looked at. A number is the choice of the person. */
  const [mode, setMode] = useState<'start' | 'all' | number>('start');
  const [isHeld, setHeld] = useState(false);
  const [isPanning, setPanning] = useState(false);
  const pan = useRef<Pan | null>(null);
  const fingers = useRef(new Map<number, Point>());
  const pinch = useRef<{ apart: number; zoom: number; anchor: Anchor | null } | null>(null);
  const anchor = useRef<Anchor | null>(null);
  const kept = useRef<Kept | null>(null);
  /** Whether the person scrolls, and whether that led anywhere yet. */
  const byHand = useRef({ now: false, scrolled: false });
  const settling = useRef<ReturnType<typeof setTimeout>>();
  /** The board that someone scrolled to. It stays where it is. */
  const scrolledTo = useRef<string | null>(null);
  const reveal = useRef<string | null>(null);
  const isOver = useRef(false);
  /** Whether the press that goes on has picked its board already. */
  const isPicked = useRef(false);

  const current = boards.find(({ id }) => id === active) ?? boards[0];
  const isNarrow = room.width > 0 && room.width < NARROW;
  const edge = isNarrow ? NARROW_EDGE : EDGE;
  const oneWide = mode === 'start' && isNarrow;
  let zoom = typeof mode === 'number' ? mode : wholeRow(boards, room, edge);
  if (oneWide && boards.length < 2) zoom = within((room.width - 2 * edge) / current.width);
  else if (oneWide) {
    const wide = room.width - edge - PEEK;
    zoom = within(Math.min((wide - LEAST_GAP) / current.width, wide / (current.width + GAP)));
  }
  /** Several turns of a wheel may come before one is drawn. */
  const latest = useRef(zoom);
  latest.current = zoom;

  useLayoutEffect(() => {
    const measure = () => setRoom({ width: place.current?.clientWidth ?? 0, height: place.current?.clientHeight ?? 0 });
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(place.current);
    return () => watcher.disconnect();
  }, []);

  const frameOf = (id: string) => items.current.get(id)?.lastElementChild?.getBoundingClientRect();
  const show = (id: string) => {
    const item = items.current.get(id)?.getBoundingClientRect();
    if (!item) return;
    const box = place.current.getBoundingClientRect();
    const by = (start: number, end: number, first: number, last: number) =>
      start < first || end - start > last - first ? start - first : Math.max(0, end - last);
    place.current.scrollLeft += by(item.left, item.right, box.left + edge, box.left + room.width - edge);
    place.current.scrollTop += by(item.top, item.bottom, box.top + edge, box.top + room.height - edge);
  };
  useImperativeHandle(handle, () => ({ show }));

  const anchorAt = (at: Point): Anchor | null => {
    const near = boards
      .map(({ id }) => ({ id, frame: frameOf(id) }))
      .filter(({ frame }) => frame)
      .map(item => ({ ...item, far: Math.max(item.frame.left - at.x, at.x - item.frame.right, 0) }))
      .sort((a, b) => a.far - b.far)[0];
    if (!near) return null;
    const { left, top } = near.frame;
    return { id: near.id, on: { x: (at.x - left) / zoom, y: (at.y - top) / zoom }, at };
  };
  const zoomTo = (next: number, at?: Point, pinched?: Anchor | null) => {
    const box = place.current.getBoundingClientRect();
    const point = at ?? { x: box.left + room.width / 2, y: box.top + room.height / 2 };
    const { scrollLeft, scrollTop } = place.current;
    const last = kept.current;
    // At an edge it may have moved from under the pointer, and comes back as soon as there is room.
    const isStill =
      last?.zoom === zoom && last.left === scrollLeft && last.top === scrollTop && between(last.anchor.at, point) < STILL;
    const held = pinched ?? anchor.current ?? (isStill ? last.anchor : anchorAt(point));
    latest.current = within(next);
    // Nothing is drawn anew at the largest and the smallest.
    anchor.current = held && latest.current !== zoom ? { ...held, at: held === last?.anchor ? held.at : point } : null;
    setMode(latest.current);
  };
  useLayoutEffect(() => {
    if (reveal.current) show(reveal.current);
    reveal.current = null;
    const held = anchor.current;
    anchor.current = null;
    kept.current = null;
    const frame = held && frameOf(held.id);
    if (!frame) return;
    const { current: canvas } = place;
    canvas.scrollLeft += frame.left + held.on.x * zoom - held.at.x;
    canvas.scrollTop += frame.top + held.on.y * zoom - held.at.y;
    kept.current = { anchor: held, zoom, left: canvas.scrollLeft, top: canvas.scrollTop };
  }, [zoom, mode]);
  // Another board fills the width of a phone now.
  useLayoutEffect(() => {
    if (oneWide && scrolledTo.current !== active) show(active);
    scrolledTo.current = null;
  }, [oneWide, active, zoom]);

  /** On a phone nobody presses the board that they swiped to: what they see is what they mean. */
  const settle = () => {
    if (fingers.current.size) return;
    const { scrolled } = byHand.current;
    byHand.current = { now: false, scrolled: false };
    if (!scrolled || !isNarrow) return;
    const box = place.current.getBoundingClientRect();
    const seen = boards.map(board => {
      const frame = frameOf(board.id) ?? new DOMRect();
      const wide = Math.min(frame.right, box.right) - Math.max(frame.left, box.left);
      const high = Math.min(frame.bottom, box.bottom) - Math.max(frame.top, box.top);
      const area = Math.max(0, wide) * Math.max(0, high);
      return { board, area, isWhole: area > 0 && area >= frame.width * frame.height - 1 };
    });
    const now = seen.find(({ board }) => board === current);
    const [most] = [...seen].sort((a, b) => b.area - a.area);
    if (now.isWhole || most.area <= now.area) return;
    // Another width would be drawn at another size, and what is looked at would jump.
    if (oneWide && most.board.width !== current.width) setMode(zoom);
    scrolledTo.current = most.board.id;
    onActive(most.board.id);
  };
  const settleSoon = () => {
    clearTimeout(settling.current);
    settling.current = setTimeout(() => heard.current.settle(), SETTLED_MS);
  };
  const onScroll = () => {
    if (!byHand.current.now) return;
    byHand.current.scrolled = true;
    settleSoon();
  };
  const pick = (id: string) => {
    byHand.current.scrolled = false;
    onActive(id);
  };

  /** True when it is the second one. */
  const fingerDown = (id: number, at: Point) => {
    fingers.current.set(id, at);
    const [first, second] = Array.from(fingers.current.values());
    if (!second) return false;
    pan.current = null;
    setPanning(false);
    pinch.current = { apart: between(first, second), zoom, anchor: anchorAt(middle(first, second)) };
    return true;
  };
  /** True while two of them zoom. */
  const fingerMove = (id: number, at: Point) => {
    if (fingers.current.has(id)) fingers.current.set(id, at);
    const [first, second] = Array.from(fingers.current.values());
    if (!pinch.current || !second) return false;
    byHand.current.now = true;
    const { apart, zoom: from, anchor: on } = pinch.current;
    zoomTo((from * between(first, second)) / (apart || 1), middle(first, second), on);
    return true;
  };
  const fingerUp = (id: number) => {
    if (!fingers.current.delete(id)) return;
    if (fingers.current.size < 2) pinch.current = null;
    settleSoon();
  };
  /** Fingers on a board that is open for marking words. One of them scrolls by itself there. */
  const onTouch = (event: TouchEvent, at: (point: Point) => Point) => {
    const idOf = (touch: Touch) => -1 - touch.identifier;
    const touches = Array.from(event.changedTouches);
    // A page that went away meanwhile told nobody that its fingers were lifted.
    if (event.type === 'touchstart' && event.touches.length === touches.length)
      Array.from(fingers.current.keys()).forEach(id => id < 0 && fingers.current.delete(id));
    let isPinch = false;
    for (const touch of touches) {
      const point = at({ x: touch.clientX, y: touch.clientY });
      if (event.type === 'touchstart') isPinch = fingerDown(idOf(touch), point) || isPinch;
      else if (event.type === 'touchmove') {
        byHand.current.now = true;
        isPinch = fingerMove(idOf(touch), point) || isPinch;
      } else fingerUp(idOf(touch));
    }
    // The browser would zoom the whole page.
    if (isPinch && event.cancelable) event.preventDefault();
  };

  const onWheel = (event: WheelEvent, at: Point) => {
    byHand.current.now = true;
    settleSoon();
    if (!event.ctrlKey && !event.metaKey) return;
    // The browser would make the whole page larger.
    event.preventDefault();
    const by = Math.max(-30, Math.min(30, event.deltaMode ? event.deltaY * 16 : event.deltaY));
    zoomTo(latest.current * Math.exp(-by / 100), at);
  };
  const heard = useRef({ onWheel, onTouch, settle });
  heard.current = { onWheel, onTouch, settle };
  useEffect(() => () => clearTimeout(settling.current), []);
  useEffect(() => {
    const canvas = place.current;
    const wheel = (event: WheelEvent) => heard.current.onWheel(event, { x: event.clientX, y: event.clientY });
    // Over a board that is open for the pointer the wheel and the fingers are heard only by the page inside.
    const loaded = (event: Event) => {
      const frame = event.target as HTMLIFrameElement;
      const outside = ({ x, y }: Point): Point => {
        const box = frame.getBoundingClientRect();
        const scale = box.width / (frame.offsetWidth || 1);
        return { x: box.left + x * scale, y: box.top + y * scale };
      };
      const page = frame.contentDocument;
      const wheeled = (inner: WheelEvent) => heard.current.onWheel(inner, outside({ x: inner.clientX, y: inner.clientY }));
      page?.addEventListener('wheel', wheeled, { passive: false });
      for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const)
        page?.addEventListener(type, inner => heard.current.onTouch(inner, outside), { passive: false });
    };
    const space = (event: KeyboardEvent) => {
      if (event.key !== ' ') return;
      if (event.type === 'keyup') setHeld(false);
      else if (isOver.current && !takesSpace(event.target)) {
        event.preventDefault();
        setHeld(true);
      }
    };
    const release = () => setHeld(false);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('load', loaded, true);
    document.addEventListener('keydown', space);
    document.addEventListener('keyup', space);
    window.addEventListener('blur', release);
    return () => {
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('load', loaded, true);
      document.removeEventListener('keydown', space);
      document.removeEventListener('keyup', space);
      window.removeEventListener('blur', release);
    };
  }, []);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (!isOn(event) || (event.button !== 0 && event.button !== 1)) return;
    // Something on a board is being dragged. A finger is always captured by what it touches, and is stopped there.
    if (event.pointerType !== 'touch' && target.hasPointerCapture?.(event.pointerId)) return;
    if (event.button === 0 && target.closest('button, input')) return;
    const from = { x: event.clientX, y: event.clientY };
    if (event.pointerType === 'touch' && fingerDown(event.pointerId, from)) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    const { scrollLeft: left, scrollTop: top } = place.current;
    pan.current = { id: event.pointerId, from, left, top, moved: false };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const at = { x: event.clientX, y: event.clientY };
    if (fingerMove(event.pointerId, at)) return;
    const now = pan.current;
    if (now?.id !== event.pointerId) return;
    if (!now.moved) {
      if (between(at, now.from) < STILL) return;
      now.moved = true;
      setPanning(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    byHand.current.now = true;
    const { current: canvas } = place;
    const top = now.top + now.from.y - at.y;
    canvas.scrollLeft = now.left + now.from.x - at.x;
    canvas.scrollTop = top;
    // What a finger pulls farther than the boards go moves the page.
    const rest = top - canvas.scrollTop;
    if (event.pointerType === 'touch' && Math.abs(rest) >= 1) {
      window.scrollBy(0, rest);
      now.top -= rest;
    }
  };
  const onPointerEnd = (event: React.PointerEvent) => {
    fingerUp(event.pointerId);
    if (pan.current?.id !== event.pointerId) return;
    pan.current = null;
    setPanning(false);
  };

  const one = () => {
    const wide = (room.width - 2 * edge) / current.width;
    const next = within(Math.min(wide, (room.height - 2 * edge - HEAD) / current.height));
    if (next === mode) show(current.id);
    else reveal.current = current.id;
    setMode(next);
  };
  return (
    <section aria-label={label} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {tools}
        <div role="group" aria-label={say('zoom')} className="ml-auto flex flex-wrap items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={say('smaller')}
            title={say('smaller')}
            disabled={zoom <= ZOOM.min}
            onClick={() => zoomTo(zoom / ZOOM.step)}
          >
            <Minus />
          </Button>
          <span className="w-11 text-center text-xs text-muted-foreground tabular-nums">{Math.round(zoom * 100)}%</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={say('larger')}
            title={say('larger')}
            disabled={zoom >= ZOOM.max}
            onClick={() => zoomTo(zoom * ZOOM.step)}
          >
            <Plus />
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setMode('all')}>
            {say('all')}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={one}>
            {say('one')}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => zoomTo(1)}>
            100%
          </Button>
        </div>
      </div>
      <div
        className={cn('relative min-w-0', isPanning && 'cursor-grabbing')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onPointerEnter={() => {
          isOver.current = true;
        }}
        onPointerLeave={() => {
          isOver.current = false;
        }}
        // The middle button would start to scroll on its own.
        onMouseDown={event => event.button === 1 && event.preventDefault()}
      >
        <div
          ref={place}
          onScroll={onScroll}
          className="h-[calc(var(--artifact-height)-3rem)] touch-none overflow-auto overscroll-x-contain rounded-xl border border-border bg-muted"
        >
          <ul
            className="flex w-max min-w-full items-start justify-center"
            style={{ gap: Math.max(LEAST_GAP, GAP * zoom), padding: edge }}
          >
            {boards.map(board => (
              <li
                key={board.id}
                ref={element => {
                  if (element) items.current.set(board.id, element);
                  else items.current.delete(board.id);
                }}
                // What stands over the edge of a board, such as a handle, is not hidden by the next board.
                className={cn('relative flex shrink-0 flex-col gap-1.5', board.id === active && 'z-10')}
                style={{ width: board.width * zoom }}
                // A finger may only be panning: it picks a board when it is lifted again.
                onPointerDown={event => {
                  isPicked.current = event.pointerType !== 'touch' && event.button === 0 && isOn(event);
                  if (isPicked.current) pick(board.id);
                }}
                // The click that ends a drag comes here too, though what was dragged may be on another board now.
                onClick={event => isOn(event) && !(event.detail && isPicked.current) && pick(board.id)}
              >
                {head ? (
                  head(board)
                ) : (
                  <button
                    type="button"
                    aria-current={board.id === active ? 'true' : undefined}
                    title={`${board.name}, ${board.width} × ${board.height}`}
                    className={cn(
                      'flex h-8 min-w-0 items-center gap-1.5 rounded text-left text-xs text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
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
        {isHeld && (
          <div data-pan className={cn('absolute inset-0 z-20 cursor-grab touch-none', isPanning && 'cursor-grabbing')} />
        )}
      </div>
    </section>
  );
});

export default DesignCanvas;
