import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  boxOf,
  changeTable,
  duplicate,
  Guide,
  insert,
  moveBy,
  NewObject,
  objectOf,
  objectsOf,
  putCopy,
  resizeTo,
  sectionOf,
  setFill,
  slideText,
  snapped,
  styleText,
  TableChange,
  TextStyle,
  textBoxAt,
  textBoxes,
  tidyTyped,
  toLayer,
} from './edit';
import type { ShownImages } from '../shownImages';
import { setNotes } from './deck';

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
};

/** Screen px before a press becomes a move. */
const STILL = 4;
const SMALLEST = 8;

/** One thing copied on a slide, for another slide or another deck in this tab. */
let clip: { html: string; text: string; at: Box; images: ShownImages } | null = null;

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
};

/**
 * What is selected, moved and typed on the slide in the frame. The slide in the frame is the truth while someone
 * works on it; `onChange` hears its text after each step. The same `tag` twice in a row is one step to undo.
 */
export function useStage({ skipped, images, onChange, onImages }: Options) {
  const [page, setPage] = useState<Document | null>(null);
  const [selected, setSelected] = useState<HTMLElement[]>([]);
  const [typing, setTyping] = useState<HTMLElement | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [, redraw] = useState(0);
  const drag = useRef<Drag | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const round = useRef(0);
  const refresh = () => redraw(value => value + 1);
  const focus = () => overlay.current?.focus({ preventScroll: true });

  const section = page && sectionOf(page);
  const commit = (tag?: string) => {
    const now = page && sectionOf(page);
    if (now) onChange(slideText(now, skipped), tag);
    refresh();
  };

  const stopTyping = () => {
    if (!typing) return;
    typing.removeAttribute('contenteditable');
    tidyTyped(typing);
    page?.getSelection()?.removeAllRanges();
    typing.blur();
    commit(`type:${round.current}`);
    // An empty text box that someone added and left is only in the way.
    if (!typing.textContent.trim() && typing.parentElement === section && !typing.children.length) {
      typing.remove();
      setSelected([]);
      commit(`type:${round.current}`);
    } else setSelected([typing.closest<HTMLElement>('table') ?? typing]);
    setTyping(null);
  };

  const type = (box: HTMLElement | null, at?: Point) => {
    if (!box || !page) return;
    if (typing && typing !== box) {
      typing.removeAttribute('contenteditable');
      tidyTyped(typing);
    }
    round.current += 1;
    box.setAttribute('contenteditable', 'true');
    box.focus({ preventScroll: true });
    const selection = page.getSelection();
    const caret = at && page.caretRangeFromPoint?.(at.x, at.y);
    if (caret && box.contains(caret.startContainer)) {
      selection?.removeAllRanges();
      selection?.addRange(caret);
    } else selection?.selectAllChildren(box);
    setSelected([box.closest<HTMLElement>('table') ?? box]);
    setTyping(box);
  };

  const select = (items: HTMLElement[]) => {
    round.current += 1;
    setSelected(items);
  };

  /** Runs on what is selected, then saves the step. */
  const each = (change: (item: HTMLElement) => void, tag?: string) => {
    if (!selected.length) return;
    selected.forEach(change);
    commit(tag && `${tag}:${round.current}`);
  };

  const remove = () => {
    if (!selected.length) return;
    selected.forEach(item => item.remove());
    setSelected([]);
    commit();
  };

  const add = (kind: NewObject, options?: Parameters<typeof insert>[2]) => {
    if (!section) return;
    stopTyping();
    const element = insert(section, kind, options);
    commit();
    if (kind === 'text') type(element);
    else {
      select([element]);
      focus();
    }
  };

  /** Only the marked words while someone types, otherwise every word that is selected. */
  const look = (name: TextStyle, value: string) => {
    const selection = typing && page?.getSelection();
    const command = { fontWeight: 'bold', fontStyle: 'italic', textDecorationLine: 'underline', color: 'foreColor' }[
      name as string
    ];
    if (selection && !selection.isCollapsed && command) {
      page.execCommand('styleWithCSS', false, 'true');
      page.execCommand(command, false, value);
      commit(`type:${round.current}`);
      return;
    }
    if (typing) {
      styleText(typing, name, value);
      commit(`type:${round.current}`);
    } else each(item => styleText(item, name, value), name);
  };

  const cell = typing?.closest<HTMLTableCellElement>('td, th') ?? null;
  const table = selected.length === 1 && selected[0].tagName === 'TABLE' ? (selected[0] as HTMLTableElement) : null;
  const tableChange = (change: TableChange) => {
    if (!table) return;
    const leaves = change.startsWith('remove') && cell;
    if (!changeTable(table, cell, change)) return;
    if (leaves) setTyping(null);
    commit();
  };

  const nextCell = (back: boolean) => {
    const cells = Array.from(typing.closest('table').querySelectorAll<HTMLElement>('td, th'));
    type(cells[cells.indexOf(cell) + (back ? -1 : 1)] ?? null);
  };

  // Inside the frame: only while someone types.
  const inFrame = (event: Event) => {
    if (!typing) return;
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
    } else if (key === 'Tab' && cell) {
      event.preventDefault();
      nextCell(shiftKey);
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
    const names = ['input', 'drop', 'paste', 'keydown'];
    const listen = (event: Event) => heard.current(event);
    names.forEach(name => page.addEventListener(name, listen));
    return () => names.forEach(name => page.removeEventListener(name, listen));
  }, [page]);

  const at = (event: { clientX: number; clientY: number }): Point => {
    const place = overlay.current.getBoundingClientRect();
    const scale = place.width / 1920;
    return { x: (event.clientX - place.left) / scale, y: (event.clientY - place.top) / scale };
  };

  const begin = (event: React.PointerEvent, handle?: Handle) => {
    if (event.button !== 0 || !section) return;
    stopTyping();
    const from = at(event);
    let items = selected;
    let inner: HTMLElement | null | undefined;
    if (!handle) {
      const hit = objectOf(page.elementFromPoint(from.x, from.y), section);
      if (event.shiftKey) {
        if (hit) select(selected.includes(hit) ? selected.filter(item => item !== hit) : [...selected, hit]);
        return;
      }
      if (hit && selected.some(item => item !== hit && item.contains(hit))) inner = hit;
      else if (!selected.includes(hit)) {
        items = hit ? [hit] : [];
        select(items);
      }
    }
    if (!items.length) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const near = [...Array.from(section.children), ...textBoxes(section)].filter(
      other => other.tagName !== 'ASIDE' && !items.some(item => item.contains(other) || other.contains(item)),
    );
    drag.current = {
      from,
      handle,
      inner,
      moved: false,
      start: items.map(boxOf),
      others: near.map(boxOf).filter(box => box.width && box.height),
    };
  };

  const move = (event: React.PointerEvent) => {
    const now = drag.current;
    if (!now) return;
    const point = at(event);
    let dx = point.x - now.from.x;
    let dy = point.y - now.from.y;
    const scale = overlay.current.getBoundingClientRect().width / 1920;
    if (!now.moved && Math.hypot(dx, dy) * scale < STILL) return;
    now.moved = true;
    if (now.handle) {
      const { x, y } = now.handle;
      const [box] = now.start;
      let width = Math.max(SMALLEST, box.width + x * dx);
      let height = Math.max(SMALLEST, box.height + y * dy);
      // A picture keeps its shape at a corner, and anything else does with Shift.
      if (x && y && (event.shiftKey || ['IMG', 'svg'].includes(selected[0].tagName))) {
        const grown = Math.max(width / box.width, height / box.height);
        width = box.width * grown;
        height = box.height * grown;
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
        : snapped({ ...whole, x: whole.x + dx, y: whole.y + dy }, now.others);
    setGuides(pull.guides);
    selected.forEach((item, index) => {
      const box = boxOf(item);
      moveBy(item, now.start[index].x + dx + pull.dx - box.x, now.start[index].y + dy + pull.dy - box.y);
    });
    refresh();
  };

  const end = () => {
    const now = drag.current;
    drag.current = null;
    setGuides([]);
    if (now?.moved) commit();
    else if (now?.inner) select([now.inner]);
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
      each(item => resizeTo(item, grown(item)), 'size');
    } else if (step && !command) {
      const by = event.shiftKey ? 10 : 1;
      each(item => moveBy(item, step[0] * by, step[1] * by), 'nudge');
    } else if (key === 'delete' || key === 'backspace') remove();
    else if (key === 'escape') {
      const up = selected[0].parentElement;
      select(selected.length === 1 && up && up !== section ? [up] : []);
    } else if (key === 'enter') type(textBoxes(selected[0])[0] ?? null);
    else if (command && key === 'd') copyHere();
    else return;
    event.preventDefault();
    event.stopPropagation();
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
    clip = { html, text: item.textContent.trim(), at: boxOf(item), images: Object.fromEntries(shown) };
    event.clipboardData.setData('text/plain', clip.text);
    event.preventDefault();
    if (cut) remove();
  };

  /** False when nothing here can be pasted, such as a file. */
  const onPaste = (event: React.ClipboardEvent) => {
    const text = event.clipboardData.getData('text/plain').trim();
    // The same words on the clipboard: nothing else was copied since.
    if (clip && section && clip.text === text) {
      const copy = putCopy(section, clip.html, clip.at);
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
    /** For a slide that was drawn anew: nothing on it is selected yet. */
    onDrawn: (next: Document) => {
      setPage(next);
      setSelected([]);
      setTyping(null);
      drag.current = null;
      refresh();
    },
    focus,
    stopTyping,
    begin,
    move,
    end,
    onDoubleClick: (event: React.MouseEvent) => {
      if (!section) return;
      const point = at(event);
      type(textBoxAt(page.elementFromPoint(point.x, point.y), section), point);
    },
    onKeyDown,
    onCopy,
    onPaste,
    add,
    remove,
    copyHere,
    look,
    tableChange,
    fill: (color: string) => each(item => setFill(item, color), 'fill'),
    layer: (to: 'front' | 'back') => each(item => toLayer(item, to)),
    notes: (text: string) => {
      if (!section) return;
      setNotes(section, text);
      commit('notes');
    },
  };
}

export type Stage = ReturnType<typeof useStage>;
