import { useEffect } from 'react';
import { z } from 'zod';

/** What a person marked in an artifact, and the words around it, which tell it from the same words elsewhere. */
export type SelectedPart = { text: string; before: string; after: string };

/** In step with ai-artifact-selection.ts on the server, which refuses more. */
const MAX_PART = 5000;
const MAX_AROUND = 300;
const LEFT_OUT = '\n[...]\n';
/** Selecting by mouse or keyboard changes the selection many times in a row. */
const SETTLED_MS = 200;

const whole = (text: string) => text.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '');

function shortened({ text, before, after }: SelectedPart): SelectedPart | null {
  const words = text.trim();
  if (!words) return null;
  const half = (MAX_PART - LEFT_OUT.length) / 2;
  return {
    text: words.length > MAX_PART ? whole(words.slice(0, half)) + LEFT_OUT + whole(words.slice(-half)) : words,
    before: whole(before.slice(-MAX_AROUND)),
    after: whole(after.slice(0, MAX_AROUND)),
  };
}

const messageSchema = z.object({
  selected: z.object({ text: z.string(), before: z.string(), after: z.string() }).nullable(),
});

/** The selection that the frame of a web page tells of. The page itself may have made it up. */
export function partFromFrame(message: unknown): SelectedPart | null | undefined {
  const known = messageSchema.safeParse(message);
  if (!known.success) return undefined;
  return known.data.selected && shortened(known.data.selected as SelectedPart);
}

/** The same steps as wordsOf in public/artifact-frame.html. */
function wordsOf(root: Node, marked: Range): SelectedPart {
  const words = { text: '', before: '', after: '' };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (words.after.length < MAX_AROUND && walker.nextNode()) {
    const node = walker.currentNode as Text;
    // Where the mark starts and ends in this node. Either end of a mark may also be an element.
    const side = marked.comparePoint(node, 0);
    const outside = side < 0 ? node.length : 0;
    const from = node === marked.startContainer ? marked.startOffset : outside;
    const to = node === marked.endContainer ? marked.endOffset : side > 0 ? 0 : node.length;
    if (from > 0) words.before = `${words.before} ${node.data.slice(0, from)}`.slice(-2 * MAX_AROUND);
    if (to > from) words.text += ` ${node.data.slice(from, to)}`;
    if (to < node.length) words.after += ` ${node.data.slice(to)}`;
  }
  return words;
}

export function partIn(root: Node, selection: Selection | null): SelectedPart | null {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const marked = selection.getRangeAt(0).cloneRange();
  // Firefox makes one range for each cell of a table.
  const last = selection.getRangeAt(selection.rangeCount - 1);
  marked.setEnd(last.endContainer, last.endOffset);
  if (!marked.intersectsNode(root)) return null;
  const words = wordsOf(root, marked);
  if (!words.text.trim()) return null;
  // A drag may start or end next to the artifact; what is outside of it is no part of it.
  const inside = root.contains(marked.commonAncestorContainer);
  return shortened({ ...words, text: inside ? selection.toString() : words.text.replace(/ {2,}/g, ' ') });
}

/** Tells what is marked inside `root`, and null once nothing is. */
export function useSelectedPart(
  root: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  onSelect: (part: SelectedPart | null) => void,
) {
  useEffect(() => {
    if (!enabled) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      timer = setTimeout(() => root.current && onSelect(partIn(root.current, document.getSelection())), SETTLED_MS);
    };
    document.addEventListener('selectionchange', settle);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', settle);
    };
  }, [enabled]);
}
