import React, { useEffect, useRef, useState } from 'react';
import { dressMarked } from '../design/dress';
import type { Look } from '../design/look';
import { lookOf } from '../design/look';
import { back, Shape, shapeOf } from '../design/shape';
import {
  Blocked,
  blockedAt,
  Box,
  boxOf,
  cellOf,
  changeTable,
  duplicate,
  Guide,
  hasWordsAt,
  insert,
  isBoard,
  isSeenOn,
  isWordsField,
  moveBy,
  NewObject,
  notesIn,
  objectOf,
  objectsOf,
  outOfLine,
  pasteOnBoard,
  putCopy,
  resizeShape,
  resizeTo,
  sectionOf,
  seenAt,
  setFill,
  slideText,
  snapped,
  styleText,
  surfaceOf,
  TableChange,
  TextStyle,
  textBoxAt,
  textBoxes,
  tidyTyped,
  toLayer,
  wordsOf,
  writtenOf,
} from './edit';
import type { ShownImages } from '../shownImages';
import { setNotes, SLIDE } from './deck';

type Point = { x: number; y: number };
/** Which sides a handle moves: -1 the first, 1 the last, 0 none. */
export type Handle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };
type Drag = {
  from: Point;
  start: Box[];
  moved: boolean;
  handle?: Handle;
  others: Box[];
  /** What a press without a move picks: something inside the selection. */
  inner?: HTMLElement | null;
  /** On a board: how the one that is resized stood. */
  shape?: Shape;
  /** On a board: what puts each one back where it started. */
  restore?: (() => void)[];
};

/** Screen px before a press becomes a move. */
const STILL = 4;
/** One px for a handle on a board, where few of them make up something small. A whole px can be measured a hair short. */
const HANDLE_STILL = 0.99;
const SMALLEST = 8;
/** Screen px from which a guide pulls on a board, which may be shown at any size. */
const NEAR = 6;
const TWICE_MS = 350;

/** Starts the tag of a step that changes two boards. */
export const ACROSS = 'across:';

/** One thing copied on a slide, for another slide or another deck in this tab. */
let clip: { html: string; text: string; at: Box; shape: Shape; look: Look; from: Element; images: ShownImages } | null =
  null;

const around = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map(box => box.x));
  const y = Math.min(...boxes.map(box => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map(box => box.x + box.width)) - x,
    height: Math.max(...boxes.map(box => box.y + box.height)) - y,
  };
};

type Options = {
  skipped: boolean;
  /** The pictures of the deck by name. */
  images: ShownImages;
  onChange: (section: string, tag?: string) => void;
  /** Pictures that come along with something pasted, before `onChange` hears of it. */
  onImages: (images: ShownImages) => void;
  /** Someone wants to type where nobody can. */
  onBlocked?: (why: Blocked) => void;
  /** A font of a design is chosen for something on this page. */
  onFont?: (page: Document, family: string) => void;
  /** The other board that lies the most under a place of the window, for what is let go there. */
  boardUnder?: (place: DOMRect) => Stage | null;
};

/**
 * What is selected, moved and typed on the slide in the frame. The slide in the frame is the truth while someone
 * works on it; `onChange` hears its text after each step. The same `tag` twice in a row is one step to undo.
 */
export function useStage({ skipped, images, onChange, onImages, onBlocked, onFont, boardUnder }: Options) {
  const [page, setPage] = useState<Document | null>(null);
  const [selected, setSelected] = useState<HTMLElement[]>([]);
  const [typing, setTyping] = useState<HTMLElement | null>(null);
  /** On a board: the one cell of the selected table that words, colours and fonts go to. */
  const [marked, setMarked] = useState<HTMLElement | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [, redraw] = useState(0);
  const drag = useRef<Drag | null>(null);
  /** A finger that has not moved yet: it may pick something, or pan. */
  const touched = useRef<{ under: Element | null } | null>(null);
  const lastTap = useRef({ time: 0, x: 0, y: 0 });
  const overlay = useRef<HTMLDivElement>(null);
  const round = useRef(0);
  const refresh = () => redraw(value => value + 1);
  const focus = () => overlay.current?.focus({ preventScroll: true });

  const section = page && sectionOf(page);
  const board = !!section && isBoard(section);
  const surface = section ? surfaceOf(section) : SLIDE;
  const commit = (tag?: string) => {
    const now = page && sectionOf(page);
    if (now) onChange(slideText(now, skipped), tag);
    refresh();
  };

  const stopTyping = () => {
    if (!typing) return;
    const whole = typing.closest<HTMLElement>('table') ?? (board && objectOf(typing, section)) ?? typing;
    typing.removeAttribute('contenteditable');
    if (!board) tidyTyped(typing);
    page?.getSelection()?.removeAllRanges();
    typing.blur();
    // What was made only to type in goes away here, and the caret must have left it.
    if (board) tidyTyped(typing);
    commit(`type:${round.current}`);
    // An empty text box that someone added and left is only in the way.
    if (!typing.textContent.trim() && typing.parentElement === section && !typing.children.length) {
      typing.remove();
      setSelected([]);
      commit(`type:${round.current}`);
    } else setSelected([whole || typing]);
    setMarked(board ? cellOf(typing, whole || undefined) : null);
    setTyping(null);
  };

  const type = (hit: HTMLElement | null, at?: Point) => {
    if (!hit || !page) return;
    const caretAt = () => (at && page.caretRangeFromPoint?.(at.x, at.y)) || null;
    const box = board ? wordsOf(hit, caretAt()?.startContainer) : hit;
    if (typing && typing !== box) {
      typing.removeAttribute('contenteditable');
      tidyTyped(typing);
    }
    round.current += 1;
    box.setAttribute('contenteditable', 'true');
    box.focus({ preventScroll: true });
    const selection = page.getSelection();
    const caret = caretAt();
    if (caret && box.contains(caret.startContainer)) {
      selection?.removeAllRanges();
      selection?.addRange(caret);
    } else selection?.selectAllChildren(box);
    setSelected([box.closest<HTMLElement>('table') ?? hit]);
    setMarked(null);
    setTyping(box);
  };

  const select = (items: HTMLElement[]) => {
    round.current += 1;
    setSelected(items);
    setMarked(null);
  };

  /** Runs on what is selected, then saves the step. */
  const each = (change: (item: HTMLElement) => void, tag?: string, items = selected) => {
    if (!items.length) return;
    items.forEach(change);
    commit(tag && `${tag}:${round.current}`);
  };

  const remove = () => {
    if (!selected.length) return;
    selected.forEach(item => item.remove());
    setSelected([]);
    commit();
  };

  /** What the window and what the board scrolls in show of it. */
  const inSight = (): Box | undefined => {
    const own = overlay.current.getBoundingClientRect();
    let [left, top, right, bottom] = [
      Math.max(own.left, 0),
      Math.max(own.top, 0),
      Math.min(own.right, window.innerWidth),
      Math.min(own.bottom, window.innerHeight),
    ];
    for (let up = overlay.current.parentElement; up && up !== document.body; up = up.parentElement) {
      if (/^(|visible)$/.test(getComputedStyle(up).overflowX)) continue; // eslint-disable-line no-continue
      const box = up.getBoundingClientRect();
      [left, top] = [Math.max(left, box.left), Math.max(top, box.top)];
      [right, bottom] = [Math.min(right, box.right), Math.min(bottom, box.bottom)];
    }
    if (right <= left || bottom <= top) return undefined;
    const scale = own.width / surface.width;
    return {
      x: (left - own.left) / scale,
      y: (top - own.top) / scale,
      width: (right - left) / scale,
      height: (bottom - top) / scale,
    };
  };

  const add = (kind: NewObject, options?: Parameters<typeof insert>[2]) => {
    if (!section) return;
    stopTyping();
    const element = insert(section, kind, board ? { ...options, seen: inSight() } : options);
    commit();
    if (kind === 'text') type(element);
    else {
      select([element]);
      focus();
    }
  };

  /** Only the marked words while someone types, otherwise every word that is selected. */
  const look = (name: TextStyle, value: string) => {
    if (name === 'fontFamily') onFont?.(page, value);
    const selection = typing && page?.getSelection();
    const command = {
      fontFamily: 'fontName',
      fontWeight: 'bold',
      fontStyle: 'italic',
      textDecorationLine: 'underline',
      color: 'foreColor',
    }[name as string];
    if (selection && !selection.isCollapsed && command) {
      page.execCommand('styleWithCSS', false, 'true');
      page.execCommand(command, false, value);
      if (board) dressMarked(typing, name, value);
      commit(`type:${round.current}`);
      return;
    }
    if (typing) {
      // Words that were opened alone stand in a line, and only the box around them has sides.
      styleText((board && name === 'textAlign' && objectOf(typing, section)) || typing, name, value);
      commit(`type:${round.current}`);
    } else each(item => styleText(item, name, value), name, marked ? [marked] : undefined);
  };

  const cell = typing?.closest<HTMLElement>('td, th') ?? marked;
  const table = selected.length === 1 && selected[0].tagName === 'TABLE' ? (selected[0] as HTMLTableElement) : null;
  const tableChange = (change: TableChange) => {
    if (!table) return;
    const leaves = change.startsWith('remove') && cell;
    // At the caption someone is in no row.
    if (!changeTable(table, cell?.tagName === 'CAPTION' ? null : (cell as HTMLTableCellElement), change)) return;
    if (leaves) setTyping(null);
    if (marked && !marked.isConnected) setMarked(null);
    commit();
  };

  const nextCell = (back: boolean) => {
    const cells = Array.from(typing.closest('table').querySelectorAll<HTMLElement>('td, th'));
    type(cells[cells.indexOf(cell) + (back ? -1 : 1)] ?? null);
  };

  // Inside the frame: only while someone types.
  const inFrame = (event: Event) => {
    if (!typing) return;
    // The tools show how the marked words look.
    if (event.type === 'selectionchange' && board) refresh();
    if (event.type === 'input') commit(`type:${round.current}`);
    if (event.type === 'drop') event.preventDefault();
    if (event.type === 'paste') {
      event.preventDefault();
      page.execCommand('insertText', false, (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '');
    }
    if (event.type !== 'keydown') return;
    const { key, shiftKey, isComposing } = event as KeyboardEvent;
    // The key that ends a Korean syllable belongs to the keyboard.
    if (isComposing) return;
    if (key === 'Escape') {
      event.preventDefault();
      stopTyping();
      focus();
    } else if (key === ' ' && board && typing.closest('button')) {
      // A button takes the space bar for a press.
      event.preventDefault();
      page.execCommand('insertText', false, ' ');
    } else if (key === 'Tab' && cell) {
      event.preventDefault();
      nextCell(shiftKey);
    } else if (key === 'Tab' && board) {
      // It would lead into a drawn field.
      event.preventDefault();
    } else if (key === 'Enter') {
      event.preventDefault();
      const line = typing.tagName === 'LI' && !shiftKey;
      if (!line) {
        page.execCommand('insertLineBreak');
        return;
      }
      const next = typing.cloneNode(false) as HTMLElement;
      next.removeAttribute('contenteditable');
      next.append(page.createElement('br'));
      typing.after(next);
      type(next);
      commit();
    }
  };
  const heard = useRef(inFrame);
  heard.current = inFrame;
  useEffect(() => {
    if (!page) return undefined;
    const names = ['input', 'drop', 'paste', 'keydown', 'selectionchange'];
    const listen = (event: Event) => heard.current(event);
    names.forEach(name => page.addEventListener(name, listen));
    return () => names.forEach(name => page.removeEventListener(name, listen));
  }, [page]);

  const at = (event: { clientX: number; clientY: number }): Point => {
    const place = overlay.current.getBoundingClientRect();
    const scale = place.width / surface.width;
    return { x: (event.clientX - place.left) / scale, y: (event.clientY - place.top) / scale };
  };

  const under = ({ x, y }: Point) => (board ? seenAt(section, { x, y }) : page.elementFromPoint(x, y));

  const blocked = (why: Blocked | null) => why && onBlocked?.(why);
  const openAt = (point: Point) => {
    const seen = under(point);
    const box = textBoxAt(seen, section);
    if (box) type(box, point);
    else if (board) blocked(blockedAt(seen) ?? (hasWordsAt(section, point) ? 'loose' : null));
  };

  /** The tools have no colour for the words in a field, and it says so when one is picked. */
  const tellOf = (item: HTMLElement | null) => board && item && isWordsField(item) && blocked('field');

  const begin = (event: React.PointerEvent, handle?: Handle) => {
    if (event.button !== 0 || !section) return;
    stopTyping();
    touched.current = null;
    const from = at(event);
    const pressed = board || !handle ? under(from) : null;
    if (board && event.pointerType === 'touch' && !handle && !selected.some(item => item.contains(pressed))) {
      touched.current = { under: pressed };
      return;
    }
    let items = selected;
    let inner: HTMLElement | null | undefined;
    if (!handle) {
      const hit = objectOf(pressed, section);
      if (event.shiftKey) {
        if (hit) select(selected.includes(hit) ? selected.filter(item => item !== hit) : [...selected, hit]);
        return;
      }
      if (hit && selected.some(item => item !== hit && item.contains(hit))) inner = hit;
      else if (!selected.includes(hit)) {
        items = hit ? [hit] : [];
        select(items);
      }
      if (board) setMarked(cellOf(pressed, items.length === 1 ? items[0] : undefined));
    } else if (board) {
      // The handles of something small lie over what stands beside it.
      const hit = objectOf(pressed, section);
      if (hit && !selected.includes(hit)) inner = hit;
    }
    if (!items.length) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // Any other finger pans the boards.
    if (board && event.pointerType === 'touch') event.stopPropagation();
    const near = [...Array.from(section.children), ...textBoxes(section)].filter(
      other => other !== notesIn(section) && !items.some(item => item.contains(other) || other.contains(item)),
    );
    drag.current = {
      from,
      handle,
      inner,
      moved: false,
      start: items.map(boxOf),
      others: near.map(boxOf).filter(box => box.width && box.height),
      ...(board && { restore: items.map(writtenOf) }),
      ...(board && handle && { shape: shapeOf(items[0]) }),
    };
  };

  const move = (event: React.PointerEvent) => {
    const now = drag.current;
    if (!now) return;
    const point = at(event);
    let dx = point.x - now.from.x;
    let dy = point.y - now.from.y;
    const scale = overlay.current.getBoundingClientRect().width / surface.width;
    // A finger is never as still as a mouse, and would change the size by a tap.
    const still = board && now.handle && event.pointerType !== 'touch' ? HANDLE_STILL : STILL;
    if (!now.moved && Math.hypot(dx, dy) * scale < still) return;
    if (board && !now.moved && !now.handle) {
      selected.forEach(outOfLine);
      now.start = selected.map(boxOf);
    }
    now.moved = true;
    if (now.handle) {
      const { x, y } = now.handle;
      const box = now.shape ?? now.start[0];
      if (now.shape) ({ x: dx, y: dy } = back(now.shape.linear, { x: dx, y: dy }));
      let width = Math.max(SMALLEST, box.width + x * dx);
      let height = Math.max(SMALLEST, box.height + y * dy);
      // A picture keeps its shape at a corner, and anything else does with Shift.
      if (x && y && (event.shiftKey || ['IMG', 'svg'].includes(selected[0].tagName))) {
        const grown = Math.max(width / box.width, height / box.height);
        width = box.width * grown;
        height = box.height * grown;
      }
      if (now.shape) {
        // Always from where it started, so that the way there leaves nothing behind.
        now.restore[0]();
        if (width !== box.width || height !== box.height) resizeShape(selected[0], now.shape, { width, height }, now.handle);
        refresh();
        return;
      }
      resizeTo(selected[0], {
        x: x < 0 ? box.x + box.width - width : box.x,
        y: y < 0 ? box.y + box.height - height : box.y,
        width,
        height,
      });
      refresh();
      return;
    }
    if (event.shiftKey) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    const whole = around(now.start);
    // Ctrl or Cmd lets go of the guides.
    const pull =
      event.ctrlKey || event.metaKey
        ? { dx: 0, dy: 0, guides: [] }
        : snapped({ ...whole, x: whole.x + dx, y: whole.y + dy }, now.others, surface, board ? NEAR / scale : undefined);
    setGuides(pull.guides);
    selected.forEach((item, index) => {
      const box = boxOf(item);
      moveBy(item, now.start[index].x + dx + pull.dx - box.x, now.start[index].y + dy + pull.dy - box.y);
    });
    refresh();
  };

  /** What was let go beside this board is seen no more: it goes to the board that it lies on, or back. */
  const letGo = (now: Drag, event: React.PointerEvent) => {
    const gone = selected.filter(item => !isSeenOn(item, surface));
    const own = overlay.current.getBoundingClientRect();
    const scale = own.width / surface.width;
    const seen = gone.length ? around(gone.map(boxOf)) : null;
    const other =
      seen && event.type === 'pointerup'
        ? boardUnder?.(
            new DOMRect(own.left + seen.x * scale, own.top + seen.y * scale, seen.width * scale, seen.height * scale),
          )
        : null;
    const its = other?.overlay.current.getBoundingClientRect() ?? own;
    const from = { x: (its.left - own.left) / scale, y: (its.top - own.top) / scale };
    const taken = gone.filter(item => other && isSeenOn(item, surfaceOf(other.section), from));
    selected.forEach((item, index) => gone.includes(item) && !taken.includes(item) && now.restore[index]());
    const pieces = taken.map(item => {
      const at = shapeOf(item);
      return { look: lookOf(item), at: { ...at, x: at.x - from.x, y: at.y - from.y } };
    });
    taken.forEach(item => item.remove());
    if (taken.length) select(selected.filter(item => !taken.includes(item)));
    const tag = `${ACROSS}${event.timeStamp}`;
    commit(taken.length ? tag : undefined);
    if (taken.length) other.take(pieces, tag);
    if (event.type === 'pointerup' && gone.length > taken.length) blocked('outside');
  };

  const end = (event: React.PointerEvent) => {
    if (touched.current) {
      const { under: tapped } = touched.current;
      touched.current = null;
      if (event.type === 'pointercancel') return;
      const hit = objectOf(tapped, section);
      select(hit ? [hit] : []);
      setMarked(cellOf(tapped, hit ?? undefined));
      tellOf(hit);
      focus();
    }
    // Not every browser makes a double click of two taps.
    if (board && event.pointerType === 'touch' && event.type === 'pointerup' && !drag.current?.moved) {
      const { time, x, y } = lastTap.current;
      const isSecond = event.timeStamp - time < TWICE_MS && Math.hypot(event.clientX - x, event.clientY - y) < 24;
      lastTap.current = { time: isSecond ? 0 : event.timeStamp, x: event.clientX, y: event.clientY };
      if (isSecond) {
        drag.current = null;
        openAt(at(event));
        return;
      }
    }
    const now = drag.current;
    drag.current = null;
    setGuides([]);
    if (now?.moved && board && !now.handle) letGo(now, event);
    else if (now?.moved) commit();
    else if (now?.inner) {
      select([now.inner]);
      tellOf(now.inner);
    } else if (now && !now.handle) tellOf(selected[0]);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const step = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
    if (!section) return;
    if (!selected.length) {
      // From here on Tab goes through the slide, and Escape lets go of it again.
      if (key !== 'enter') return;
      select(objectsOf(section).slice(0, 1));
    } else if (key === 'tab' && marked && besideMarked(event.shiftKey)) {
      setMarked(besideMarked(event.shiftKey));
    } else if (key === 'tab') {
      const all = objectsOf(section);
      const now = all.findIndex(item => selected[0].contains(item));
      const next = all[now + (event.shiftKey ? -1 : 1)];
      if (!next) return;
      select([next]);
    } else if (step && event.altKey && !command) {
      const by = event.shiftKey ? 10 : 1;
      const grown = (item: HTMLElement) => {
        const box = boxOf(item);
        const [width, height] = [box.width + step[0] * by, box.height + step[1] * by];
        return { ...box, width: Math.max(SMALLEST, width), height: Math.max(SMALLEST, height) };
      };
      const grow = (item: HTMLElement) => {
        const shape = shapeOf(item);
        const [width, height] = [shape.width + step[0] * by, shape.height + step[1] * by];
        resizeShape(item, shape, { width: Math.max(SMALLEST, width), height: Math.max(SMALLEST, height) });
      };
      each(item => (board ? grow(item) : resizeTo(item, grown(item))), 'size');
    } else if (step && !command) {
      const by = event.shiftKey ? 10 : 1;
      each(item => moveBy(item, step[0] * by, step[1] * by), 'nudge');
    } else if ((key === 'delete' || key === 'backspace') && marked) {
      // As in a spreadsheet: the words of the cell go, not the table.
      marked.replaceChildren(page.createElement('br'));
      commit();
    } else if (key === 'delete' || key === 'backspace') remove();
    else if (key === 'escape' && marked) setMarked(null);
    else if (key === 'escape') {
      const up = selected[0].parentElement;
      select(selected.length === 1 && up && up !== section ? [up] : []);
    } else if (key === 'enter') {
      const [box] = textBoxes(marked ?? selected[0]);
      if (box || marked) type(box ?? marked);
      else if (board) blocked(blockedAt(selected[0]));
    } else if (command && key === 'd') copyHere();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const besideMarked = (isBack: boolean) => {
    const cells = Array.from(selected[0].querySelectorAll<HTMLElement>('td, th'));
    return cells[cells.indexOf(marked) + (isBack ? -1 : 1)] ?? null;
  };

  const copyHere = () => {
    if (!selected.length) return;
    select(selected.map(duplicate));
    commit();
  };

  const onCopy = (event: React.ClipboardEvent, cut: boolean) => {
    if (selected.length !== 1) return;
    const [item] = selected;
    const html = item.outerHTML;
    const shown = Object.entries(images).filter(([, url]) => html.includes(url));
    clip = {
      html,
      text: item.textContent.trim(),
      at: boxOf(item),
      shape: shapeOf(item),
      look: lookOf(item),
      from: section,
      images: Object.fromEntries(shown),
    };
    event.clipboardData.setData('text/plain', clip.text);
    event.preventDefault();
    if (cut) remove();
  };

  /** False when nothing here can be pasted, such as a file. */
  const onPaste = (event: React.ClipboardEvent) => {
    const text = event.clipboardData.getData('text/plain').trim();
    // The same words on the clipboard: nothing else was copied since.
    if (clip && section && clip.text === text) {
      const isOwn = clip.from.id === section.id && clip.from.ownerDocument === page;
      if (board) onFont?.(page, clip.look.html);
      const copy = board
        ? pasteOnBoard(section, clip.html, clip.shape, isOwn ? undefined : clip.look)
        : putCopy(section, isBoard(clip.from) ? clip.look.html : clip.html, clip.at);
      if (copy) {
        select([copy]);
        focus();
        onImages(clip.images);
        commit();
      }
    } else if (text) {
      add('text', { words: text });
    } else return false;
    event.preventDefault();
    return true;
  };

  return {
    page,
    section,
    selected,
    typing,
    guides,
    overlay,
    table,
    board,
    cell: marked,
    refresh,
    /** For a slide that was drawn anew: nothing on it is selected yet. */
    onDrawn: (next: Document) => {
      setPage(next);
      setSelected([]);
      setMarked(null);
      touched.current = null;
      setTyping(null);
      drag.current = null;
      refresh();
    },
    focus,
    stopTyping,
    /** Someone goes on to another board. */
    leave: () => {
      stopTyping();
      setSelected([]);
      setMarked(null);
    },
    begin,
    move,
    end,
    onDoubleClick: (event: React.MouseEvent) => {
      if (section) openAt(at(event));
    },
    /** Something from another board, at its place on this one. */
    take: (pieces: { look: Look; at: Shape }[], tag: string) => {
      const copies = pieces.map(({ look: seen, at: place }) => {
        onFont?.(page, seen.html);
        return pasteOnBoard(section, seen.html, place, seen, true);
      });
      select(copies.filter(Boolean));
      commit(tag);
      focus();
    },
    onKeyDown,
    onCopy,
    onPaste,
    add,
    remove,
    copyHere,
    look,
    tableChange,
    fill: (color: string) => each(item => setFill(item, color), 'fill', marked ? [marked] : undefined),
    layer: (to: 'front' | 'back') => each(item => toLayer(item, to)),
    notes: (text: string) => {
      if (!section) return;
      setNotes(section, text);
      commit('notes');
    },
  };
}

export type Stage = ReturnType<typeof useStage>;
