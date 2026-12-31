// Ported to frontend-web/src/pages/AiArtifacts/carriedAnchors.ts; both run shared/carried-anchor-vectors.json.
import { textAnchorAt } from '../reports/report-anchor';
import type { ReportTextAnchor } from '../reports/report-comment-contract';

/** Letters of a text without its spaces, and where each of them stands in it. */
type Letters = { text: string; at: number[] };
type Line = { start: number; end: number; key: string };

const lettersOf = (text: string, start: number, end: number): Letters => {
  const at: number[] = [];
  const units: string[] = [];
  for (let index = start; index < end; index += 1) {
    const unit = text.charAt(index);
    if (/\S/.test(unit)) {
      units.push(unit);
      at.push(index);
    }
  }
  return { text: units.join(''), at };
};

/** The editor writes these anew on lines nobody touched: the numbers of a list, the widths of a table. */
const keyOf = (line: string) =>
  line
    .replace(/^([\s>]*)\d+([.)]\s)/, (_, before: string, after: string) => `${before}1${after}`)
    .replace(/^([\s>]*(?:[-*+]|1[.)])\s+)\[[ xX]\]/, (_, mark: string) => `${mark}[]`)
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, '');

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  text.split('\n').forEach(line => {
    const key = keyOf(line);
    if (key) lines.push({ start, end: start + line.length, key });
    start += line.length + 1;
  });
  return lines;
}

/** Where each key stands, and -1 when it stands in more than one line. */
function placesOf(lines: Line[]) {
  const places = new Map<string, number>();
  lines.forEach(({ key }, index) => places.set(key, places.has(key) ? -1 : index));
  return places;
}

/** For each line of the old text the same line of the new one, or -1. */
function sameLines(old: Line[], now: Line[]): number[] {
  const to = old.map(() => -1);
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old[head].key === now[head].key) head += 1;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail].key === now[now.length - 1 - tail].key)
    tail += 1;
  if (head + tail === shorter) {
    // Lines were only added, or only taken away.
    return to.map((_, index) => {
      if (index < head) return index;
      return index >= old.length - tail ? index + now.length - old.length : -1;
    });
  }
  const [before, after] = [placesOf(old), placesOf(now)];
  const taken = now.map(() => false);
  const match = (from: number, there: number) => {
    to[from] = there;
    taken[there] = true;
  };
  before.forEach((from, key) => {
    const there = after.get(key);
    if (from >= 0 && there !== undefined && there >= 0) match(from, there);
  });
  // A line that stands in several places belongs to what is above it: a heading, or the name of a list.
  for (let index = 1; index < old.length; index += 1) {
    const there = to[index - 1] + 1;
    const goesOn = to[index] < 0 && there > 0 && there < now.length && !taken[there];
    if (goesOn && old[index].key === now[there].key) match(index, there);
  }
  return to;
}

/** How many letters two texts have in common at the start and at the end. */
function ends(old: string, now: string): [number, number] {
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old.charAt(head) === now.charAt(head)) head += 1;
  let tail = 0;
  while (
    tail < shorter - head &&
    old.charAt(old.length - 1 - tail) === now.charAt(now.length - 1 - tail)
  )
    tail += 1;
  return [head, tail];
}

const wordsIn = (text: string) => text.replace(/[|>*#_.:;,()[\]`~+-]/g, '').length;
/** How many letters of the old line the new one still has. */
const kept = (old: string, now: string) => {
  const [head, tail] = ends(old, now);
  return wordsIn(old.slice(0, head)) + wordsIn(old.slice(old.length - tail));
};
/** More changed lines than this at one place are not compared with each other. */
const MOST_CHANGED = 40;

/** Says for a letter of the old text where it stands in the new one, or -1. */
function letterMap(oldText: string, nowText: string) {
  const [old, now] = [linesOf(oldText), linesOf(nowText)];
  const to = sameLines(old, now);
  const taken = now.map(() => false);
  to.forEach(there => {
    if (there >= 0) taken[there] = true;
  });

  // Comments often stand near each other, and what changed around them may be the whole document.
  let changed: { first: number; parts: [Letters, Letters] | null } | undefined;
  /** The parts of both texts that belong together around a line: the line itself, or all that changed there. */
  const partsAround = (index: number): [Letters, Letters] | null => {
    const one = (line: Line, text: string) => lettersOf(text, line.start, line.end);
    if (to[index] >= 0) return [one(old[index], oldText), one(now[to[index]], nowText)];
    let [first, last] = [index, index];
    while (first > 0 && to[first - 1] < 0) first -= 1;
    while (last < old.length - 1 && to[last + 1] < 0) last += 1;
    const from = first > 0 ? to[first - 1] + 1 : 0;
    const until = last < old.length - 1 ? to[last + 1] : now.length;
    if (from >= until || taken.slice(from, until).some(Boolean)) return null;
    if (changed?.first !== first) {
      const all = lettersOf(oldText, old[first].start, old[last].end);
      const there = lettersOf(nowText, now[from].start, now[until - 1].end);
      const [head, tail] = ends(all.text, there.text);
      const isOneStep = head + tail === Math.min(all.at.length, there.at.length);
      changed = { first, parts: isOneStep ? [all, there] : null };
    }
    // Letters were only added, or only taken away: also when one line became two.
    if (changed.parts) return changed.parts;
    if (last - first >= MOST_CHANGED || until - from > MOST_CHANGED) return null;
    // Two lines are the same one when each is more like the other than like any other line.
    const olds = old.slice(first, last + 1).map(line => one(line, oldText));
    const news = now.slice(from, until).map(line => one(line, nowText));
    const mine = olds[index - first];
    const alike = news.map(line => kept(mine.text, line.text));
    const most = Math.max(...alike);
    const best = news[alike.indexOf(most)];
    const isTheOne =
      most * 2 > wordsIn(mine.text) &&
      alike.filter(same => same === most).length === 1 &&
      olds.every(line => line === mine || kept(line.text, best.text) < most);
    return isTheOne ? [mine, best] : null;
  };

  return (position: number): number => {
    const index = old.findIndex(({ start, end }) => position >= start && position < end);
    const parts = index < 0 ? null : partsAround(index);
    if (!parts) return -1;
    const [mine, there] = parts;
    const letter = mine.at.indexOf(position);
    const [head, tail] = ends(mine.text, there.text);
    if (letter < 0) return -1;
    if (letter < head) return there.at[letter];
    const fromEnd = mine.at.length - letter;
    return fromEnd <= tail ? there.at[there.at.length - fromEnd] : -1;
  };
}

const wordsOf = (text: string) => text.split('\n').map(keyOf).join('');

/**
 * Takes the places of comments from one text of a document to the next. The same words often stand in several rows, so
 * where a comment belongs is known only while both texts are at hand. Null when its words were changed or taken away.
 */
export function carryAnchors(
  anchors: readonly ReportTextAnchor[],
  oldText: string,
  nowText: string,
): (ReportTextAnchor | null)[] {
  if (!anchors.length || oldText === nowText) return anchors.slice();
  const map = letterMap(oldText, nowText);
  return anchors.map(anchor => {
    const { at } = lettersOf(oldText, anchor.start, anchor.end);
    if (!at.length) return null;
    const start = map(at[0]);
    const last = map(at[at.length - 1]);
    if (start < 0 || last < start) return null;
    const isSame =
      wordsOf(nowText.slice(start, last + 1)) ===
      wordsOf(oldText.slice(at[0], at[at.length - 1] + 1));
    return isSame ? textAnchorAt(nowText, start, last + 1) : null;
  });
}

/** Where the words stand with all that was around them, when that is one place. */
export function placeAsWritten(
  { start, quote, prefix, suffix }: Pick<ReportTextAnchor, 'start' | 'quote' | 'prefix' | 'suffix'>,
  text: string,
): ReportTextAnchor | null {
  const whole = prefix + quote + suffix;
  const place = (at: number) =>
    textAnchorAt(text, at + prefix.length, at + prefix.length + quote.length);
  if (!quote) return null;
  if (start >= prefix.length && text.startsWith(whole, start - prefix.length))
    return place(start - prefix.length);
  const at = text.indexOf(whole);
  return at >= 0 && text.indexOf(whole, at + 1) < 0 ? place(at) : null;
}
