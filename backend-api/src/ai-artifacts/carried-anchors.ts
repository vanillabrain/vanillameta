// Ported to frontend-web/src/pages/AiArtifacts/carriedAnchors.ts; both run shared/carried-anchor-vectors.json.
import { textAnchorAt } from '../reports/report-anchor';
import type { ReportTextAnchor } from '../reports/report-comment-contract';

/** Letters of a part of a text without its spaces and the marks of bold and code, and where each of them stands. */
type Letters = { text: string; at: number[] };
type Line = {
  start: number;
  end: number;
  key: string;
  /** Lower for what stands above: a heading, then a paragraph, then a list or table and what is further in. */
  level: number;
  isPlain: boolean;
};

const MARKS = /[\s*_~`]/;
const lettersOf = (text: string, start: number, end: number): Letters => {
  const at: number[] = [];
  const units: string[] = [];
  for (let index = start; index < end; index += 1) {
    const unit = text.charAt(index);
    if (!MARKS.test(unit)) {
      units.push(unit);
      at.push(index);
    }
  }
  return { text: units.join(''), at };
};

/** The editor writes these anew on lines nobody touched: the marks and numbers of a list, the widths of a table. */
const keyOf = (line: string) =>
  line
    .replace(/^([\s>]*)[*+](\s)/, (_, before: string, after: string) => `${before}-${after}`)
    .replace(/^([\s>]*)\d+([.)]\s)/, (_, before: string, after: string) => `${before}1${after}`)
    .replace(/^([\s>]*(?:-|1[.)])\s+)\[[ xX]\]/, (_, mark: string) => `${mark}[]`)
    .replace(/-{2,}/g, '-')
    .replace(/[\s*_~`]+/g, '');

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  text.split('\n').forEach(line => {
    const key = keyOf(line);
    if (key) {
      const heading = /^ {0,3}(#{1,6})\s/.exec(line);
      const isPlain = !heading && !/^[\s>]*(?:[-*+]\s|\d+[.)]\s|\|)/.test(line);
      const indent = (/^\s*/.exec(line) as RegExpExecArray)[0].replace(/\t/g, '    ').length;
      const level = heading ? heading[1].length : 10 + 2 * indent + (isPlain ? 0 : 1);
      lines.push({ start, end: start + line.length, key, level, isPlain });
    }
    start += line.length + 1;
  });
  return lines;
}

/** For each line the one it stands under, or -1. */
function parentsOf(lines: Line[]): number[] {
  const above: number[] = [];
  return lines.map(({ level }, index) => {
    while (above.length && lines[above[above.length - 1]].level >= level) above.pop();
    const parent = above.length ? above[above.length - 1] : -1;
    above.push(index);
    return parent;
  });
}

/** Where each key stands, and -1 when it stands in more than one line. */
function placesOf(lines: Line[]) {
  const places = new Map<string, number>();
  lines.forEach(({ key }, index) => places.set(key, places.has(key) ? -1 : index));
  return places;
}

const wordsIn = (text: string) => text.replace(/[|>#.:;,()[\]+-]/g, '').length;
/** A paragraph shorter than this may say the same of something else. */
const TELLING = 20;

type SameLines = {
  /** For each line of the old text the same line of the new one, or -1. */
  to: number[];
  /** For each line of the new text, whether an old line is there. */
  taken: boolean[];
  /** Old lines whose words now stand under something else. */
  strayed: boolean[];
};

function sameLines(old: Line[], now: Line[]): SameLines {
  const to = old.map(() => -1);
  const taken = now.map(() => false);
  const strayed = old.map(() => false);
  const match = (from: number, there: number) => {
    to[from] = there;
    taken[there] = true;
  };
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && old[head].key === now[head].key) head += 1;
  let tail = 0;
  while (tail < shorter - head && old[old.length - 1 - tail].key === now[now.length - 1 - tail].key)
    tail += 1;
  if (head + tail === shorter) {
    // Lines were only added, or only taken away.
    for (let index = 0; index < head; index += 1) match(index, index);
    for (let left = tail; left > 0; left -= 1) match(old.length - left, now.length - left);
    return { to, taken, strayed };
  }
  const [before, after] = [placesOf(old), placesOf(now)];
  before.forEach((from, key) => {
    const there = after.get(key);
    if (from >= 0 && there !== undefined && there >= 0) match(from, there);
  });
  const [under, nowUnder] = [parentsOf(old), parentsOf(now)];
  /** `late` may be the only late row in both texts, and still be the state of another project. */
  const isUnderTheSame = (from: number, there: number) => {
    let [parent, nowParent] = [under[from], nowUnder[there]];
    // A paragraph that was written or taken away above a list is not what the list is about.
    while (parent >= 0 && to[parent] < 0 && old[parent].isPlain) parent = under[parent];
    while (nowParent >= 0 && !taken[nowParent] && now[nowParent].isPlain)
      nowParent = nowUnder[nowParent];
    if (parent >= 0 && to[parent] >= 0) return to[parent] === nowParent;
    return nowParent < 0 || !taken[nowParent];
  };
  const found = to.slice();
  const isInOrder = found.map(() => true);
  let [highest, lowest] = [-1, now.length];
  for (let index = 0; index < found.length; index += 1) {
    if (found[index] >= 0 && found[index] < highest) isInOrder[index] = false;
    highest = Math.max(highest, found[index]);
  }
  for (let index = found.length - 1; index >= 0; index -= 1) {
    if (found[index] > lowest) isInOrder[index] = false;
    if (found[index] >= 0) lowest = Math.min(lowest, found[index]);
  }
  old.forEach((line, from) => {
    const there = found[from];
    if (there < 0) return;
    const hasNeighbour =
      (from > 0 && there > 0 && found[from - 1] === there - 1) ||
      (from < old.length - 1 && there < now.length - 1 && found[from + 1] === there + 1);
    const tells = !line.isPlain || wordsIn(line.key) >= TELLING || isInOrder[from] || hasNeighbour;
    if (tells && isUnderTheSame(from, there)) return;
    to[from] = -1;
    taken[there] = false;
    strayed[from] = true;
  });
  // A line that stands in several places belongs to what is above it: a heading, or the name of a list.
  for (let index = 1; index < old.length; index += 1) {
    const there = to[index - 1] + 1;
    const goesOn = to[index] < 0 && there > 0 && there < now.length && !taken[there];
    if (goesOn && old[index].key === now[there].key && isUnderTheSame(index, there))
      match(index, there);
  }
  return { to, taken, strayed };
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

type Range = [number, number];
/** Where letters of the old part stand in the new one, when all before them or all after them is the same. */
function rangeByEnds(old: string, now: string, [start, end]: Range): Range | null {
  const [head, tail] = ends(old, now);
  if (end <= head) return [start, end];
  const moved = now.length - old.length;
  return start >= old.length - tail ? [start + moved, end + moved] : null;
}

/** How many letters around words tell that they are the same ones, in a line that is known to be the same. */
const AROUND = 8;
function rangeByWords(old: string, now: string, [start, end]: Range): Range | null {
  const sides: Range[] = [
    [AROUND, AROUND],
    [2 * AROUND, 0],
    [0, 2 * AROUND],
  ];
  for (let index = 0; index < sides.length; index += 1) {
    const from = Math.max(0, start - sides[index][0]);
    const words = old.slice(from, end + sides[index][1]);
    const at = now.indexOf(words);
    const isOne =
      at >= 0 && now.indexOf(words, at + 1) < 0 && old.indexOf(words) === old.lastIndexOf(words);
    if (isOne && wordsIn(words) - wordsIn(old.slice(start, end)) >= AROUND)
      return [at + start - from, at + end - from];
  }
  return null;
}

/** In a row of a table with as many cells as before, words stay in their cell. */
function rangeInLine(old: string, now: string, range: Range): Range | null {
  const [cells, nowCells] = [old.split('|'), now.split('|')];
  const isRow = old.charAt(0) === '|' && now.charAt(0) === '|' && cells.length === nowCells.length;
  let [from, there] = [0, 0];
  for (let index = 0; isRow && index < cells.length; index += 1) {
    const [cell, nowCell] = [cells[index], nowCells[index]];
    if (range[0] >= from && range[1] <= from + cell.length) {
      const inside: Range = [range[0] - from, range[1] - from];
      const found = rangeByEnds(cell, nowCell, inside) ?? rangeByWords(cell, nowCell, inside);
      return found && [found[0] + there, found[1] + there];
    }
    from += cell.length + 1;
    there += nowCell.length + 1;
  }
  return rangeByEnds(old, now, range) ?? rangeByWords(old, now, range);
}

type Part = Letters & { words: Map<string, number>; count: number; name: string };
/** How many letters of the old line the new one still has: at its ends, or word by word. */
function kept(old: Part, now: Part): number {
  const [head, tail] = ends(old.text, now.text);
  let inWords = 0;
  old.words.forEach((times, word) => {
    inWords += word.length * Math.min(times, now.words.get(word) ?? 0);
  });
  return Math.max(
    inWords,
    wordsIn(old.text.slice(0, head)) + wordsIn(old.text.slice(old.text.length - tail)),
  );
}

/** More changed lines than this at one place are not compared with each other. */
const MOST_CHANGED = 100;
/** What changed between two lines that are the same in both texts. */
type Change = {
  /** All of it, when letters were only added or only taken away: also when one line became two. */
  whole: [Letters, Letters] | null;
  /** For each old line in it the new line that it became, or -1. */
  became: Map<number, number>;
};

function textMap(oldText: string, nowText: string) {
  const [old, now] = [linesOf(oldText), linesOf(nowText)];
  const { to, taken, strayed } = sameLines(old, now);
  const read = (text: string, lines: Line[]) => {
    const known = new Map<number, Letters>();
    return (index: number): Letters => {
      const found = known.get(index) ?? lettersOf(text, lines[index].start, lines[index].end);
      known.set(index, found);
      return found;
    };
  };
  const [oldLetters, nowLetters] = [read(oldText, old), read(nowText, now)];
  const partOf = (text: string, line: Line, letters: Letters): Part => {
    const words = new Map<string, number>();
    const all = text
      .slice(line.start, line.end)
      .split(/[^0-9A-Za-z\u00c0-\uffff]+/)
      .filter(Boolean);
    all.forEach(word => words.set(word, (words.get(word) ?? 0) + 1));
    return { ...letters, words, count: wordsIn(letters.text), name: all[0] ?? '' };
  };

  const changes = new Map<number, Change>();
  const changeAround = (index: number): Change => {
    let [first, last] = [index, index];
    while (first > 0 && to[first - 1] < 0) first -= 1;
    const known = changes.get(first);
    if (known) return known;
    while (last < old.length - 1 && to[last + 1] < 0) last += 1;
    const change: Change = { whole: null, became: new Map() };
    changes.set(first, change);
    const from = first > 0 ? to[first - 1] + 1 : 0;
    const until = last < old.length - 1 ? to[last + 1] : now.length;
    if (from >= until || taken.slice(from, until).some(Boolean)) return change;
    const all = lettersOf(oldText, old[first].start, old[last].end);
    const there = lettersOf(nowText, now[from].start, now[until - 1].end);
    const [head, tail] = ends(all.text, there.text);
    if (head + tail === Math.min(all.at.length, there.at.length)) change.whole = [all, there];
    if (last - first >= MOST_CHANGED || until - from > MOST_CHANGED) return change;
    // Two lines are the same one when each is more like the other than like any other line.
    const olds = old
      .slice(first, last + 1)
      .map((line, at) => partOf(oldText, line, oldLetters(first + at)));
    const news = now
      .slice(from, until)
      .map((line, at) => partOf(nowText, line, nowLetters(from + at)));
    // A row that kept its name is that row, whatever else is alike.
    const named = olds.map(({ name }) => {
      const same = (line: Part) => line.name === name;
      return name && olds.filter(same).length === 1 && news.filter(same).length === 1
        ? news.findIndex(same)
        : -1;
    });
    const alike = olds.map((line, mine) =>
      news.map((other, at) => (named[mine] < 0 && named.indexOf(at) >= 0 ? 0 : kept(line, other))),
    );
    alike.forEach((row, mine) => {
      const most = Math.max(...row);
      const best = named[mine] < 0 ? row.indexOf(most) : named[mine];
      const isTheOne =
        named[mine] >= 0 ||
        (most * 2 > olds[mine].count &&
          row.lastIndexOf(most) === best &&
          alike.every((other, at) => at === mine || other[best] < most));
      const hasStrayed = strayed[first + mine] && old[first + mine].key === now[from + best].key;
      if (isTheOne && !hasStrayed) change.became.set(first + mine, from + best);
    });
    return change;
  };

  /** Where letters stand that are all in one line of the old text. */
  const inLine = (index: number, start: number, end: number): Range | null => {
    const place = (mine: Letters, there: Letters, isLine: boolean): Range | null => {
      const range: Range = [mine.at.indexOf(start), mine.at.indexOf(end) + 1];
      const found = (isLine ? rangeInLine : rangeByEnds)(mine.text, there.text, range);
      return found && [there.at[found[0]], there.at[found[1] - 1]];
    };
    if (to[index] >= 0) return place(oldLetters(index), nowLetters(to[index]), true);
    const { whole, became } = changeAround(index);
    const there = became.get(index);
    const inIt = there === undefined ? null : place(oldLetters(index), nowLetters(there), true);
    if (inIt || !whole) return inIt;
    const found = place(whole[0], whole[1], false);
    if (!found) return null;
    // The end of a row that was deleted may be the end of the row above it.
    const before = lettersOf(oldText, old[index].start, start).text.slice(-AROUND);
    const line = now.find(other => found[0] >= other.start && found[0] < other.end) as Line;
    const nowBefore = lettersOf(nowText, line.start, found[0]).text;
    return !nowBefore || nowBefore.slice(nowBefore.length - before.length) === before
      ? found
      : null;
  };

  /** The first and the last letter in the new text, for the first and the last letter in the old one. */
  return (start: number, last: number): Range | null => {
    const lineAt = (position: number) =>
      old.findIndex(line => position >= line.start && position < line.end);
    const [from, until] = [lineAt(start), lineAt(last)];
    if (from < 0 || until < 0) return null;
    if (from === until) return inLine(from, start, last);
    const [head, tail] = [inLine(from, start, start), inLine(until, last, last)];
    return head && tail && [head[0], tail[1]];
  };
}

const wordsOf = (text: string) => text.split('\n').map(keyOf).join('');

/** Where the words stand with all that was around them, when that is one place. */
export function placeAsWritten(
  { quote, prefix, suffix }: Pick<ReportTextAnchor, 'quote' | 'prefix' | 'suffix'>,
  text: string,
): ReportTextAnchor | null {
  const whole = prefix + quote + suffix;
  const at = quote ? text.indexOf(whole) : -1;
  if (at < 0 || text.indexOf(whole, at + 1) >= 0) return null;
  return textAnchorAt(text, at + prefix.length, at + prefix.length + quote.length);
}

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
  const map = textMap(oldText, nowText);
  return anchors.map(anchor => {
    const { at } = lettersOf(oldText, anchor.start, anchor.end);
    if (!at.length) return null;
    const [first, last] = [at[0], at[at.length - 1]];
    const found = map(first, last);
    if (found) {
      let [start, end] = [found[0], found[1] + 1];
      if (
        start >= end ||
        wordsOf(nowText.slice(start, end)) !== wordsOf(oldText.slice(first, last + 1))
      )
        return null;
      const [lead, trail] = [
        oldText.slice(anchor.start, first),
        oldText.slice(last + 1, anchor.end),
      ];
      if (nowText.slice(Math.max(0, start - lead.length), start) === lead) start -= lead.length;
      if (nowText.slice(end, end + trail.length) === trail) end += trail.length;
      return textAnchorAt(nowText, start, end);
    }
    // Nothing near it changed, and there is no second place like it.
    const isTold = wordsIn(anchor.prefix) >= AROUND && wordsIn(anchor.suffix) >= AROUND;
    return isTold && placeAsWritten(anchor, oldText) ? placeAsWritten(anchor, nowText) : null;
  });
}
