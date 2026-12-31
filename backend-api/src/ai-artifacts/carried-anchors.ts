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
  /** The key without the number of a row, which changes when a row is added above it. */
  unnumbered: string;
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

const wordsIn = (text: string) => text.replace(/[|>#.:;,()[\]+-]/g, '').length;
/** 1 to 6 for a heading, 7 for a line that is all bold, which people write as one, and 0 for any other line. */
function headingLevel(line: string, below = ''): number {
  const marks = /^ {0,3}(#{1,6})\s/.exec(line);
  if (marks) return marks[1].length;
  if (/^(\*\*|__)[^*_]+\1\s*:?$/.test(line.trim())) return 7;
  if (!line.trim() || /^\s*([-*+>|]|\d+[.)])/.test(line)) return 0;
  return /^ {0,3}=+\s*$/.test(below) ? 1 : /^ {0,3}-{2,}\s*$/.test(below) ? 2 : 0;
}

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let [start, rows] = [0, 0];
  text.split('\n').forEach((line, index, all) => {
    const key = keyOf(line);
    if (key) {
      const heading = headingLevel(line, all[index + 1]);
      const isPlain = !heading && !/^[\s>]*(?:[-*+]\s|\d+[.)]\s|\|)/.test(line);
      const indent = (/^\s*/.exec(line) as RegExpExecArray)[0].replace(/\t/g, '    ').length;
      const level = heading || 10 + 2 * indent + (isPlain ? 0 : 1);
      // `3월` or `2026` says which row it is, and so may a number that does not count the rows from the top.
      const number = /^\|(\d+)\|/.exec(key);
      rows = key.charAt(0) !== '|' ? 0 : number && +number[1] === rows + 1 ? rows + 1 : rows;
      const unnumbered = number && +number[1] === rows ? key.slice(number[0].length - 1) : key;
      lines.push({ start, end: start + line.length, key, level, isPlain, unnumbered });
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

/** What a paragraph stands under: the one right above it, or else what they both stand under. */
const above = (lines: Line[], under: number[], index: number) =>
  index > 0 && lines[index - 1].isPlain && lines[index - 1].level === lines[index].level
    ? index - 1
    : under[index];

/** Where each text stands, and -1 when it stands in more than one line. */
function placesOf(texts: string[]) {
  const places = new Map<string, number>();
  texts.forEach((text, index) => places.set(text, places.has(text) ? -1 : index));
  return places;
}

/** A paragraph shorter than this may say the same of something else. */
const TELLING = 20;

type SameLines = {
  /** For each line of the old text the same line of the new one, or -1. */
  to: number[];
  /** For each line of the new text, whether an old line is there. */
  taken: boolean[];
  /** Whether what an old line stands under can be what a new line stands under. */
  isUnderTheSame: (from: number, there: number) => boolean;
};

function sameLines(old: Line[], now: Line[]): SameLines {
  const to = old.map(() => -1);
  const taken = now.map(() => false);
  const match = (from: number, there: number) => {
    to[from] = there;
    taken[there] = true;
  };
  const [under, nowUnder] = [parentsOf(old), parentsOf(now)];
  /** `late` may be the only late row in both texts, and still be the state of another project. */
  const isUnderTheSame = (from: number, there: number) => {
    let [parent, nowParent] = [under[from], nowUnder[there]];
    // A paragraph that was written or taken away above a list is not what the list is about.
    while (parent >= 0 && to[parent] < 0 && old[parent].isPlain) parent = above(old, under, parent);
    while (nowParent >= 0 && !taken[nowParent] && now[nowParent].isPlain)
      nowParent = above(now, nowUnder, nowParent);
    if (parent >= 0 && to[parent] >= 0) return to[parent] === nowParent;
    return nowParent < 0 || !taken[nowParent];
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
    // When these are paragraphs, all others are the lines that they were.
    const isText = [old, now].every(lines =>
      lines.slice(head, lines.length - tail).every(({ isPlain }) => isPlain),
    );
    if (isText) return { to, taken, isUnderTheSame };
    // A section put in between may end like the one before it.
    to.forEach((there, from) => {
      if (there < 0 || isUnderTheSame(from, there)) return;
      const [parent, nowParent] = [under[from], nowUnder[there]];
      if (parent >= 0 && nowParent >= 0 && old[parent].key === now[nowParent].key) return;
      to[from] = -1;
      taken[there] = false;
    });
    return { to, taken, isUnderTheSame };
  }
  // Rows are numbered anew when there are more or fewer of them. Otherwise 1, 2 and 3 may be weeks.
  const [rows, nowRows] = [old, now].map(
    lines => lines.filter(({ key, unnumbered }) => key !== unnumbered).length,
  );
  const texts = [({ key }: Line) => key];
  if (rows !== nowRows) texts.push(({ unnumbered }) => unnumbered);
  texts.forEach(textOf => {
    const [before, after] = [old, now].map(lines => placesOf(lines.map(textOf)));
    before.forEach((from, text) => {
      const there = after.get(text) ?? -1;
      if (from >= 0 && there >= 0 && to[from] < 0 && !taken[there]) match(from, there);
    });
  });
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
  });
  // A line that stands in several places belongs to what is above it: a heading, or the name of a list.
  for (let index = 1; index < old.length; index += 1) {
    const there = to[index - 1] + 1;
    const goesOn = to[index] < 0 && there > 0 && there < now.length && !taken[there];
    if (goesOn && old[index].key === now[there].key && isUnderTheSame(index, there))
      match(index, there);
  }
  return { to, taken, isUnderTheSame };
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
/**
 * Where letters of the old part stand in the new one, when all before them or all after them is the same. Null when
 * both are, for different places: a sentence that starts like the next one was taken away, or put before it.
 */
function rangeByEnds(old: string, now: string, [start, end]: Range): Range | null {
  const [head, tail] = ends(old, now);
  const moved = now.length - old.length;
  if (end <= head) {
    const isAtEnd = moved > 0 ? now.endsWith(old.slice(start)) : old.endsWith(now.slice(start));
    return moved && isAtEnd ? null : [start, end];
  }
  return start >= old.length - tail ? [start + moved, end + moved] : null;
}

/** How many letters around words tell that they are the same ones, in a line that is known to be the same. */
const AROUND = 8;
function rangeByWords(old: string, now: string, [start, end]: Range): Range | null {
  const quote = old.slice(start, end);
  const sides: Range[] = [
    [AROUND, AROUND],
    [2 * AROUND, 0],
    [0, 2 * AROUND],
  ];
  const found = sides.map(([lead, trail]) => {
    const from = Math.max(0, start - lead);
    const words = old.slice(from, end + trail);
    const at = now.indexOf(words);
    const isOne =
      at >= 0 && now.indexOf(words, at + 1) < 0 && old.indexOf(words) === old.lastIndexOf(words);
    return isOne && wordsIn(words) - wordsIn(quote) >= AROUND ? at + start - from : -1;
  });
  const [both, byLead, byTrail] = found;
  const isAt = (at: number): Range => [at, at + end - start];
  if (both >= 0) return isAt(both);
  if (byLead >= 0 && byTrail >= 0) return byLead === byTrail ? isAt(byLead) : null;
  // The words after a name say what is told about it: all others mean another sentence.
  const goesOn = (at: number) =>
    old.slice(end, end + 2) === now.slice(at + quote.length, at + quote.length + 2);
  const comesFrom = (at: number) =>
    old.slice(Math.max(0, start - 2), start) === now.slice(Math.max(0, at - 2), at);
  if (byLead >= 0) return goesOn(byLead) ? isAt(byLead) : null;
  if (
    byTrail >= 0 &&
    (comesFrom(byTrail) || old.indexOf(quote) === old.lastIndexOf(quote) || !start)
  )
    return isAt(byTrail);
  // Words this long hardly ever stand for something else in the same line.
  const at = now.indexOf(quote);
  const isOnlyOne = old.indexOf(quote) === old.lastIndexOf(quote) && at === now.lastIndexOf(quote);
  return at >= 0 && isOnlyOne && wordsIn(quote) >= 5 ? isAt(at) : null;
}

const rangeInText = (old: string, now: string, range: Range) =>
  rangeByEnds(old, now, range) ?? rangeByWords(old, now, range);

/** In a row of a table with as many cells as before, words stay in their cell. */
function rangeInLine(old: string, now: string, range: Range): Range | null {
  const [cells, nowCells] = [old.split('|'), now.split('|')];
  const isRow = old.charAt(0) === '|' && now.charAt(0) === '|' && cells.length === nowCells.length;
  let [from, there] = [0, 0];
  for (let index = 0; isRow && index < cells.length; index += 1) {
    const [cell, nowCell] = [cells[index], nowCells[index]];
    if (range[0] >= from && range[1] <= from + cell.length) {
      const inside: Range = [range[0] - from, range[1] - from];
      const found = rangeInText(cell, nowCell, inside);
      return found && [found[0] + there, found[1] + there];
    }
    from += cell.length + 1;
    there += nowCell.length + 1;
  }
  return rangeInText(old, now, range);
}

/** The words of a line, how often each is there, and with which two letters they start. */
type Words = { times: Map<string, number>; stems: Set<string>; count: number };
/** A number at the start of a word is often the place of a row, and says less about which row it is. */
const weightOf = (word: string) => (/^[0-9]/.test(word) ? word.length / 2 : word.length);

function wordsWithout(line: string, quote: string): Words {
  const times = new Map<string, number>();
  const stems = new Set<string>();
  let count = 0;
  const plain = line.replace(/[*_~`]/g, '');
  (quote ? plain.split(quote).join(' ') : plain)
    .split(/[^0-9A-Za-z\u00c0-\uffff]+/)
    .filter(Boolean)
    .forEach(word => {
      times.set(word, (times.get(word) ?? 0) + 1);
      stems.add(word.slice(0, 2));
      count += weightOf(word);
    });
  return { times, stems, count };
}

/** How much of one line another one has: its words, or at least how they start. */
function likeness(mine: Words, other: Words): number {
  let same = 0;
  mine.times.forEach((times, word) => {
    const both = Math.min(times, other.times.get(word) ?? 0);
    same += both * weightOf(word);
    if (!both && word.length > 1 && other.stems.has(word.slice(0, 2)))
      same += weightOf(word.slice(0, 2));
  });
  return same;
}

/** More changed lines than this at one place are not compared with each other. */
const MOST_CHANGED = 100;
/** What changed between two lines that are the same in both texts. */
type Change = {
  olds: number[];
  news: number[];
  /** All of it, when letters were only added or only taken away: also when one line became two. */
  whole: [Letters, Letters] | null;
};

function textMap(oldText: string, nowText: string) {
  const [old, now] = [linesOf(oldText), linesOf(nowText)];
  const { to, taken, isUnderTheSame } = sameLines(old, now);
  const reader = (text: string, lines: Line[]) => {
    const letters = new Map<number, Letters>();
    const words = new Map<string, Words>();
    return {
      letters(index: number): Letters {
        const { start, end } = lines[index];
        const found = letters.get(index) ?? lettersOf(text, start, end);
        letters.set(index, found);
        return found;
      },
      words(index: number, quote: string): Words {
        const { start, end } = lines[index];
        const key = `${index} ${quote}`;
        const found = words.get(key) ?? wordsWithout(text.slice(start, end), quote);
        words.set(key, found);
        return found;
      },
    };
  };
  const [before, after] = [reader(oldText, old), reader(nowText, now)];

  const without = (lines: Line[], isSame: (index: number) => boolean) =>
    lines.map((_, index) => index).filter(index => !isSame(index));
  const goneOlds = without(old, index => to[index] >= 0);
  const newNews = without(now, index => taken[index]);
  // A row may also have moved past rows that stayed.
  const isFew = goneOlds.length <= MOST_CHANGED && newNews.length <= MOST_CHANGED;
  const changes = new Map<number, Change>();
  const changeAround = (index: number): Change => {
    let [first, last] = [index, index];
    while (first > 0 && to[first - 1] < 0) first -= 1;
    const known = changes.get(first);
    if (known) return known;
    while (last < old.length - 1 && to[last + 1] < 0) last += 1;
    const change: Change = { olds: [], news: [], whole: null };
    changes.set(first, change);
    const from = first > 0 ? to[first - 1] + 1 : 0;
    const until = last < old.length - 1 ? to[last + 1] : now.length;
    if (from >= until || taken.slice(from, until).some(Boolean)) return change;
    const all = lettersOf(oldText, old[first].start, old[last].end);
    const there = lettersOf(nowText, now[from].start, now[until - 1].end);
    const [head, tail] = ends(all.text, there.text);
    if (head + tail === Math.min(all.at.length, there.at.length)) change.whole = [all, there];
    if (last - first >= MOST_CHANGED || until - from > MOST_CHANGED) return change;
    for (let line = first; line <= last; line += 1) change.olds.push(line);
    for (let line = from; line < until; line += 1) change.news.push(line);
    return change;
  };

  const wholeLikeness = new Map<string, number>();
  /** At least `least`, or less than that and not exact: most lines are not near, and lines may be long. */
  const likenessOf = (from: number, there: number, quote: string, least: number): number => {
    const key = `${from} ${there}`;
    const whole =
      wholeLikeness.get(key) ?? likeness(before.words(from, ''), after.words(there, ''));
    wholeLikeness.set(key, whole);
    return whole < least ? whole : likeness(before.words(from, quote), after.words(there, quote));
  };
  /**
   * The new line that an old one became, or -1. What the comment is about is left out: `late` moves from row to row,
   * and the rest of a row says which row it is.
   */
  const lineNow = (index: number, { olds, news }: Change, quote: string): number => {
    const mine = before.words(index, quote);
    const near = (isFew ? newNews : news).filter(line => isUnderTheSame(index, line));
    let most = 0;
    const alike = near.map(line => {
      const same = likenessOf(index, line, quote, most);
      most = Math.max(most, same);
      return same;
    });
    // One line in the place of one line is that line, unless another one is more like it.
    const isInPlace = olds.length === 1 && news.length === 1 && near.indexOf(news[0]) >= 0;
    const inPlace = isInPlace && alike[near.indexOf(news[0])] === most;
    const best = inPlace ? news[0] : near[alike.indexOf(most)];
    const isAlone = alike.filter(same => same === most).length === 1;
    if (!inPlace && (!most || most * 2 < mine.count || !isAlone)) return -1;
    const isOther = (line: number) => {
      if (line === index || !isUnderTheSame(line, best)) return false;
      const same = likenessOf(line, best, quote, most);
      return inPlace ? same > most : same >= most;
    };
    return (isFew ? goneOlds : olds).some(isOther) ? -1 : best;
  };

  /** Where letters stand that are all in one line of the old text. */
  const inLine = (index: number, start: number, end: number): Range | null => {
    const place = (mine: Letters, there: Letters, rangeIn: typeof rangeInLine): Range | null => {
      const range: Range = [mine.at.indexOf(start), mine.at.indexOf(end) + 1];
      const found = rangeIn(mine.text, there.text, range);
      return found && [there.at[found[0]], there.at[found[1] - 1]];
    };
    if (to[index] >= 0) return place(before.letters(index), after.letters(to[index]), rangeInLine);
    const change = changeAround(index);
    const quote = oldText.slice(start, end + 1).replace(/[*_~`]/g, '');
    const there = lineNow(index, change, quote);
    const inIt = there < 0 ? null : place(before.letters(index), after.letters(there), rangeInLine);
    // One line may have become two.
    if (inIt || (there >= 0 && change.olds.length > 1)) return inIt;
    const found =
      change.whole &&
      place(change.whole[0], change.whole[1], change.olds.length === 1 ? rangeInText : rangeByEnds);
    if (!found) return null;
    const line = now.findIndex(other => found[0] >= other.start && found[0] < other.end);
    if (!isUnderTheSame(index, line)) return null;
    // The end of a row that was deleted may be the end of the row above it.
    const lead = lettersOf(oldText, old[index].start, start).text.slice(-AROUND);
    const nowLead = lettersOf(nowText, now[line].start, found[0]).text;
    const shared = Math.min(lead.length, nowLead.length);
    const isSameLead = lead.slice(lead.length - shared) === nowLead.slice(nowLead.length - shared);
    return isSameLead ? found : null;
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
