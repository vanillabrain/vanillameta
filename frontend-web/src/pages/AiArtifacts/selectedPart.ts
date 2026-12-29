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

/** The same steps as tellSelection in public/artifact-frame.html. */
function wordsAround(root: Node, node: Node, offset: number, step: 'previousNode' | 'nextNode'): string {
  const back = step === 'previousNode';
  const own = node.nodeType === Node.TEXT_NODE ? node.textContent ?? '' : '';
  let words = back ? own.slice(0, offset) : own.slice(offset);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  walker.currentNode = node;
  while (words.length < MAX_AROUND && walker[step]()) {
    const more = walker.currentNode.textContent ?? '';
    words = back ? `${more} ${words}` : `${words} ${more}`;
  }
  return words;
}

export function partIn(root: Node, selection: Selection | null): SelectedPart | null {
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.commonAncestorContainer)) return null;
  return shortened({
    text: selection.toString(),
    before: wordsAround(root, range.startContainer, range.startOffset, 'previousNode'),
    after: wordsAround(root, range.endContainer, range.endOffset, 'nextNode'),
  });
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
