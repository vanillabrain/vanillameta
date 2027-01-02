/** A number never stands without its condition: a widget has it as `condition`, and its description ends with it. */
type Conditioned = { description?: string; condition?: string };

const SEPARATOR = ' · ';
const MAX_DESCRIPTION = 1000;
/** With a name of 100 characters it still fits a title. */
const MAX_NOTE = 190;
/** Stands for the note while others are taken out. */
const PLACE = '\u0000';

export const conditionNote = (condition: string) =>
  condition.length > MAX_NOTE ? `${condition.slice(0, MAX_NOTE - 1)}…` : condition;

/** Notes stand between separators, so a longer condition that has this one in it is left alone. */
function replaceNote(text: string, note: string, place: string) {
  const padded = `${SEPARATOR}${text}${SEPARATOR}`;
  const found = `${SEPARATOR}${note}${SEPARATOR}`;
  const start = padded.indexOf(found);
  if (start < 0) return text;
  return (
    padded.slice(0, start) +
    SEPARATOR +
    (place && place + SEPARATOR) +
    padded.slice(start + found.length)
  ).slice(SEPARATOR.length, -SEPARATOR.length);
}
function withoutNote(text: string, note: string): string {
  const next = replaceNote(text, note, '');
  return next === text ? text : withoutNote(next, note);
}

export const hasNote = (text: string, condition: string) =>
  replaceNote(text, conditionNote(condition), '') !== text;

/** What the person wrote with the condition beside it, once. `stale` are conditions that it may still name. */
export function describeCondition(
  description: string,
  condition?: string,
  stale: (string | undefined)[] = [],
): string {
  const note = condition && conditionNote(condition);
  let text = description;
  // The longest first: «완료 · 강남» has «완료» in it, whichever of them is the one to stay.
  for (const each of [condition, ...stale]
    .flatMap(one => (one ? [conditionNote(one)] : []))
    .sort((a, b) => b.length - a.length)) {
    if (each === note && !text.includes(PLACE)) text = replaceNote(text, each, PLACE);
    text = withoutNote(text, each);
  }
  if (!note) return text;
  if (text.includes(PLACE)) return text.replace(PLACE, () => note);
  if (!text.trim()) return note;
  return text.slice(0, MAX_DESCRIPTION - SEPARATOR.length - note.length) + SEPARATOR + note;
}

/** The same widget with this condition and no other. */
export function withCondition<T extends Conditioned>(
  widget: T,
  condition?: string,
  stale: (string | undefined)[] = [],
): T {
  const { condition: before, ...rest } = widget;
  return {
    ...rest,
    description: describeCondition(widget.description ?? '', condition, [before, ...stale]),
    ...(condition ? { condition } : {}),
  } as T;
}

const words = (sql: string): string[] =>
  (String(sql).match(/'[^']*'|"[^"]*"|\d+\.\d+|\w+|[^\s\w'"]/g) ?? []).map(word =>
    /^['"]/.test(word) ? word : word.toUpperCase(),
  );
/**
 * Each condition once, as SQL has it: only is THEN x, except is THEN NULL ELSE x.
 * ELSE and TOTAL stand for what counts other rows too: another ELSE, and an aggregate with no condition in it.
 */
function cases(sql: string): string[] {
  const all = words(sql);
  const found = new Set<string>();
  const open: { aggregate?: string; conditioned?: boolean }[] = [];
  let start = -1;
  for (let at = 0; at < all.length; at++) {
    const word = all[at];
    if (word === '(') {
      const aggregate = /^(SUM|COUNT|AVG|MIN|MAX|MEDIAN)$/.test(all[at - 1]) && all[at - 1];
      open.push(aggregate ? { aggregate } : {});
    } else if (word === ')') {
      const closed = open.pop();
      if (closed?.aggregate && !closed.conditioned) found.add('TOTAL');
      else if (closed?.conditioned && !closed.aggregate && open.length)
        open[open.length - 1].conditioned = true;
    } else if (word === 'WHEN' && start < 0) start = all[at - 1] === 'CASE' ? at - 1 : at;
    else if (word === 'THEN' && start >= 0) {
      if (all[at + 1] === 'NULL' && all[at + 2] === 'ELSE') at += 2;
      found.add(all.slice(start, at + 1).join(' '));
      start = -1;
      if (open.length) open[open.length - 1].conditioned = true;
    } else if (word === 'ELSE') {
      const around = [...open].reverse().find(({ aggregate }) => aggregate)?.aggregate;
      const nothing =
        all[at + 1] === 'NULL' || (around === 'SUM' && /^0(\.0+)?$/.test(all[at + 1]));
      if (!nothing || all[at + 2] !== 'END') found.add('ELSE');
    }
  }
  return [...found].sort();
}
const sameCases = (one: string, other: string) => cases(one).join('\n') === cases(other).join('\n');
/** Whether SQL can have a condition at all: one that someone only claims is not shown. */
export const hasCases = (sql: string) => cases(sql).some(part => part.includes('WHEN '));
/** The widget that this one still counts like: without a linked metric, its condition is known only from there. */
export const conditionedLike = <T extends { sql: string; blockId?: string; condition?: string }>(
  widget: { sql: string; blockId?: string },
  previous: T[] = [],
): T | undefined =>
  previous
    .filter(({ sql, condition }) => condition && hasCases(sql) && sameCases(sql, widget.sql))
    .sort((a, b) => Number(b.blockId === widget.blockId) - Number(a.blockId === widget.blockId))[0];
