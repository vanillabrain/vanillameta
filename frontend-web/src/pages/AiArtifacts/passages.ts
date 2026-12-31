import type { Element, ElementContent, Root, RootContent } from 'hast';
import type { MarkdownTree } from './parseMarkdown';
import { ANCHOR_LIMITS, TextAnchor, textAnchorAt } from '../Reports/reportAnchor';

/**
 * A comment is kept at a place in the Markdown, and people mark words on the page. Both hold the same letters in the
 * same order, whatever stands around them: signs and addresses in the Markdown, spaces and line breaks on the page.
 */
export type SourceLetters = { text: string; from: number[]; to: number[] };
export type PageLetters = { text: string; nodes: Text[]; before: number[] };

const SPACE_ENTITY = /^\s*&(?:nbsp|ensp|emsp|thinsp|#0*(?:32|160|819[2-9]|820[0-3])|#x0*(?:20|a0|200[0-9ab]));/i;
const isSpace = (unit: string) => /[\s\u200b\ufeff]/.test(unit);

type Nodes = Root | RootContent | ElementContent;
type Place = { start: number; end: number } | null;
const placeOf = (node: Nodes): Place => {
  const [start, end] = [node.position?.start.offset, node.position?.end.offset];
  return start === undefined || end === undefined ? null : { start, end };
};

/** Where each letter of the document stands in its Markdown, and -1 for a letter that is not in there. */
export function lettersOfSource(tree: MarkdownTree, markdown: string): SourceLetters {
  const units: string[] = [];
  const [from, to]: [number[], number[]] = [[], []];
  const add = (value: string, place: Place, isCode: boolean) => {
    let at = place?.start ?? -1;
    for (const unit of Array.from({ length: value.length }, (_, index) => value.charAt(index))) {
      if (isSpace(unit)) {
        if (place && !isCode) at += SPACE_ENTITY.exec(markdown.slice(at, at + 40))?.[0].length ?? 0;
        continue;
      }
      let [start, end] = [-1, -1];
      if (place) {
        // Source spaces are not letters, so they are passed over before an entity such as &lt; is looked for.
        if (!isCode) while (at < place.end && /\s/.test(markdown.charAt(at))) at += 1;
        // Code shows its source as it is, so an entity there is only text.
        const entity = isCode ? null : /^&(?:#\d+|#x[\da-f]+|\w+);/i.exec(markdown.slice(at, at + 40));
        const found = markdown.indexOf(unit, at);
        if (entity && (found < 0 || found >= at + entity[0].length || unit === '&'))
          [start, end] = [at, at + entity[0].length];
        else if (found >= 0 && found < place.end) [start, end] = [found, found + 1];
        else if (found >= 0) {
          const next = /&(?:#\d+|#x[\da-f]+|\w+);/i.exec(markdown.slice(at, place.end));
          if (next) [start, end] = [at + next.index, at + next.index + next[0].length];
        }
        if (end > 0) at = end;
      }
      units.push(unit);
      from.push(start);
      to.push(end);
    }
  };
  const walk = (node: Nodes, code: Place) => {
    if (node.type === 'text' || (node as { type: string }).type === 'raw')
      add((node as { value: string }).value, placeOf(node) ?? code, !!code);
    if (!('children' in node)) return;
    let inside = code;
    if ((node as Element).tagName === 'code' && placeOf(node)) {
      inside = placeOf(node) as { start: number; end: number };
      // The line that opens a block of code names its language.
      const fence = /^\s*(?:`{3,}|~{3,})[^\n]*\n/.exec(markdown.slice(inside.start, inside.end));
      if (fence) inside = { ...inside, start: inside.start + fence[0].length };
    }
    (node.children as Nodes[]).forEach(child => walk(child, inside));
  };
  walk(tree as Root, null);
  return { text: units.join(''), from, to };
}

export function lettersOfPage(root: Node): PageLetters {
  const nodes: Text[] = [];
  const before: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    nodes.push(node);
    before.push(text.length);
    text += node.data.replace(/[\s\u200b\ufeff]+/g, '');
  }
  return { text, nodes, before };
}

/** Which letters of the page are marked. */
export function lettersIn(page: PageLetters, marked: Range): [number, number] | null {
  let [start, end] = [-1, -1];
  page.nodes.forEach((node, index) => {
    if (!marked.intersectsNode(node)) return;
    const first = node === marked.startContainer ? marked.startOffset : 0;
    const last = node === marked.endContainer ? marked.endOffset : node.length;
    const count = (words: string) => words.replace(/[\s\u200b\ufeff]+/g, '').length;
    const from = page.before[index] + count(node.data.slice(0, first));
    const to = from + count(node.data.slice(first, last));
    if (to === from) return;
    if (start < 0) start = from;
    end = to;
  });
  return start < 0 ? null : [start, end];
}

/** The same letters in another text that may differ elsewhere. Null when they are not in one certain place. */
export function sameIn(text: string, [start, end]: [number, number], other: string): [number, number] | null {
  if (text === other) return [start, end];
  for (const around of [0, 8, 32, 128, 512]) {
    const first = Math.max(0, start - around);
    const words = text.slice(first, end + around);
    const at = other.indexOf(words);
    if (at < 0) return null;
    if (other.indexOf(words, at + 1) < 0) return [at + start - first, at + end - first];
  }
  return null;
}

/** What a comment is about, or why it cannot be. */
export function anchorOf(
  letters: SourceLetters,
  markdown: string,
  [start, end]: [number, number],
): TextAnchor | 'long' | 'unclear' {
  const places = letters.from.slice(start, end).filter(at => at >= 0);
  if (!places.length) return 'unclear';
  const last = letters.to.slice(start, end).reduce((most, at) => Math.max(most, at), 0);
  // Footnotes stand at the end of the page, wherever they were written.
  const first = places.reduce((least, at) => Math.min(least, at), places[0]);
  if (last - first > ANCHOR_LIMITS.quote) return 'long';
  return textAnchorAt(markdown, first, last);
}

/** Where on the page a part of the Markdown stands. */
export function rangeOf(page: PageLetters, letters: SourceLetters, start: number, end: number): Range | null {
  let [first, last] = [-1, -1];
  letters.from.forEach((from, index) => {
    if (from < start || letters.to[index] > end) return;
    if (first < 0) first = index;
    last = index;
  });
  if (first < 0) return null;
  const there = sameIn(letters.text, [first, last + 1], page.text);
  if (!there) return null;
  const pointAt = (letter: number, after: number): [Text, number] => {
    let index = page.before.length - 1;
    while (page.before[index] > letter) index -= 1;
    const node = page.nodes[index];
    let left = letter - page.before[index];
    let offset = 0;
    for (; offset < node.length; offset += 1) {
      if (isSpace(node.data.charAt(offset))) continue;
      if (left === 0) break;
      left -= 1;
    }
    return [node, offset + after];
  };
  const range = document.createRange();
  range.setStart(...pointAt(there[0], 0));
  range.setEnd(...pointAt(there[1] - 1, 1));
  return range;
}

/** A quote from the Markdown as people read it. */
export const plainQuote = (quote: string) =>
  quote
    .replace(/!?\[([^\]]*)\]\([^)]*\)?/g, '$1')
    .replace(/\]\([^)]*\)?/g, '')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(^|[^\\])(?:\*{1,3}|~~|`+)/g, '$1')
    .replace(/\\([^\w\s])/g, '$1')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s*\|\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
