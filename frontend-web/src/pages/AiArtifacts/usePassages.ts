import { useCallback, useEffect, useRef, useState } from 'react';
import { locate, TextAnchor } from '../Reports/reportAnchor';
import { anchorOf, lettersIn, lettersOfPage, lettersOfSource, rangeOf, sameIn, SourceLetters } from './passages';
import { readMarkdown } from './readMarkdown';
import './passages.css';

/** Selecting by mouse or keyboard changes the selection many times in a row. */
const SETTLED_MS = 200;

export type Passage = { id: string; anchor: TextAnchor };
type Options = {
  root: React.RefObject<HTMLElement | null>;
  /** The Markdown on the page. Null while there is none to comment on. */
  markdown: string | null;
  /** The passages to show, and the one the person looks at. */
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
      timer = setTimeout(() => setIsMarked(!!markedIn(root.current)), SETTLED_MS);
    };
    document.addEventListener('selectionchange', settle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', settle);
      setIsMarked(false);
    };
  }, [enabled]);

  const shown = useRef<{ id: string; range: Range }[]>([]);
  const list = passages.map(({ id, anchor }) => `${id}:${anchor.start}:${anchor.end}`).join();
  useEffect(() => {
    const registry = highlights();
    shown.current = [];
    if (root.current && letters && passages.length) {
      const page = lettersOfPage(root.current);
      passages.forEach(({ id, anchor }) => {
        const { start, end } = locate(anchor, letters.of);
        const range = start === undefined || end === undefined ? null : rangeOf(page, letters.found, start, end);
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
    return () => Object.values(NAMES).forEach(name => registry?.delete(name));
  }, [letters, list, active]);

  useEffect(() => {
    const place = shown.current.find(({ id }) => id === active)?.range;
    const box = place?.getBoundingClientRect?.();
    if (box && (box.top < 140 || box.bottom > window.innerHeight - 40))
      place?.startContainer.parentElement?.scrollIntoView({ block: 'center' });
  }, [active, !letters]);

  useEffect(() => {
    const page = root.current;
    if (!page || !enabled) return undefined;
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
    page.addEventListener('click', pick);
    return () => page.removeEventListener('click', pick);
  }, [enabled, onPick]);

  /** What is marked now, as the place of a comment. */
  const take = useCallback((): TextAnchor | 'long' | 'unclear' => {
    const marked = markedIn(root.current);
    if (!marked || !root.current || !letters) return 'unclear';
    const page = lettersOfPage(root.current);
    const here = lettersIn(page, marked);
    const there = here && sameIn(page.text, here, letters.found.text);
    return there ? anchorOf(letters.found, letters.of, there) : 'unclear';
  }, [letters]);

  return { canTake: isMarked && !!letters, take };
}
