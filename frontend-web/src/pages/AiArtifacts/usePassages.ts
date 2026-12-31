import { useCallback, useEffect, useRef, useState } from 'react';
import type { TextAnchor } from '../Reports/reportAnchor';
import { anchorOf, lettersIn, lettersOfPage, lettersOfSource, rangeOf, sameIn, SourceLetters } from './passages';
import { readMarkdown } from './readMarkdown';
import './passages.css';

/** Selecting by mouse or keyboard changes the selection many times in a row. */
const SETTLED_MS = 200;

export type Passage = { id: string; anchor: TextAnchor };
type Options = {
  /** The element around the document. Another one stands there while it is edited. */
  root: HTMLElement | null;
  /** The Markdown on the page. Null while there is none to comment on. */
  markdown: string | null;
  /** The passages of this Markdown to show, and the one the person looks at. */
  passages: Passage[];
  active: string | null;
  onPick: (id: string) => void;
};

// Shown without a change to the page: the editor and React own its elements. Browsers without it show the quotes only.
type Registry = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
const highlights = (): Registry | undefined => (window.CSS as any)?.highlights;
const NAMES = { all: 'artifact-comment', active: 'artifact-comment-active' };

function markedIn(root: Node | null): Range | null {
  const selection = document.getSelection();
  if (!root || !selection?.rangeCount || selection.isCollapsed) return null;
  const marked = selection.getRangeAt(0).cloneRange();
  // Firefox makes one range for each cell of a table.
  const last = selection.getRangeAt(selection.rangeCount - 1);
  marked.setEnd(last.endContainer, last.endOffset);
  return marked.intersectsNode(root) && lettersIn(lettersOfPage(root), marked) ? marked : null;
}

/** Comments on words of a document: shows where they stand, and says what the person marked. */
export function usePassages({ root, markdown, passages, active, onPick }: Options) {
  const [isMarked, setIsMarked] = useState(false);
  const [letters, setLetters] = useState<{ of: string; found: SourceLetters }>();
  const enabled = markdown !== null;
  const wanted = enabled && (isMarked || passages.length > 0);
  useEffect(() => {
    if (!wanted || letters?.of === markdown) return undefined;
    // What cannot be drawn has no page to mark words on.
    return readMarkdown(markdown, answer => {
      if ('tree' in answer) setLetters({ of: markdown, found: lettersOfSource(answer.tree, markdown) });
    });
  }, [wanted, markdown]);

  useEffect(() => {
    if (!enabled) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setIsMarked(!!markedIn(root)), SETTLED_MS);
    };
    document.addEventListener('selectionchange', settle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', settle);
      setIsMarked(false);
    };
  }, [enabled, root]);

  // The page is drawn after its text is known, and again when it is written on.
  const [drawn, setDrawn] = useState(0);
  const hasPassages = passages.length > 0;
  useEffect(() => {
    if (!root || !hasPassages) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => setDrawn(count => count + 1), SETTLED_MS);
    });
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [root, hasPassages]);

  const shown = useRef<{ id: string; range: Range }[]>([]);
  const list = passages.map(({ id, anchor }) => `${id}:${anchor.start}:${anchor.end}`).join();
  const isRead = letters?.of === markdown;
  useEffect(() => {
    const registry = highlights();
    // What is shown moves with the page until the new text is read.
    if (passages.length && letters && !isRead) return;
    shown.current = [];
    if (root && letters && passages.length) {
      const page = lettersOfPage(root);
      passages.forEach(({ id, anchor }) => {
        const range = rangeOf(page, letters.found, anchor.start, anchor.end);
        if (range) shown.current.push({ id, range });
      });
    }
    const show = (name: string, ranges: Range[]) =>
      ranges.length ? registry?.set(name, new (window as any).Highlight(...ranges)) : registry?.delete(name);
    show(
      NAMES.all,
      shown.current.map(({ range }) => range),
    );
    show(
      NAMES.active,
      shown.current.filter(({ id }) => id === active).map(({ range }) => range),
    );
  }, [letters, isRead, list, active, root, drawn]);
  useEffect(() => () => Object.values(NAMES).forEach(name => highlights()?.delete(name)), []);

  // The passage may be drawn after it was made active, so the scroll waits until it is shown.
  const scrollPending = useRef<string | null>(null);
  useEffect(() => {
    scrollPending.current = active;
  }, [active]);
  useEffect(() => {
    const id = scrollPending.current;
    const place = id === null ? undefined : shown.current.find(item => item.id === id)?.range;
    if (!place) return;
    scrollPending.current = null;
    const box = place.getBoundingClientRect?.();
    if (box && (box.top < 140 || box.bottom > window.innerHeight - 40))
      place.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }, [active, letters, isRead, list, root, drawn]);

  useEffect(() => {
    if (!root || !enabled) return undefined;
    const pick = (event: MouseEvent) => {
      if (!document.getSelection()?.isCollapsed) return;
      const isHere = ({ range }: { range: Range }) =>
        Array.from(range.getClientRects()).some(
          ({ left, right, top, bottom }) =>
            event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom,
        );
      // The shortest one, when one passage stands inside another.
      const [found] = shown.current.filter(isHere).sort((a, b) => a.range.toString().length - b.range.toString().length);
      if (found) onPick(found.id);
    };
    root.addEventListener('click', pick);
    return () => root.removeEventListener('click', pick);
  }, [enabled, onPick, root]);

  /** What is marked now, as the place of a comment. */
  const take = useCallback((): TextAnchor | 'long' | 'unclear' => {
    const marked = markedIn(root);
    if (!marked || !root || !letters || !isRead) return 'unclear';
    const page = lettersOfPage(root);
    const here = lettersIn(page, marked);
    const there = here && sameIn(page.text, here, letters.found.text);
    return there ? anchorOf(letters.found, letters.of, there) : 'unclear';
  }, [letters, isRead, root]);

  return { canTake: isMarked && isRead, take };
}
