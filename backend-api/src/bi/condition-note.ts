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

/** Each condition once, with what tells only (THEN x) from except (THEN NULL ELSE x). A value can have THEN in it. */
const cases = (sql: string): string[] => [
  ...new Set(
    String(sql).match(/CASE WHEN (?:'[^']*'|"[^"]*"|[^'"])*?\bTHEN\b(?: NULL ELSE\b)?/gi) ?? [],
  ),
];
const sameCases = (one: string, other: string) =>
  cases(one).sort().join('\n') === cases(other).sort().join('\n');
/** Whether SQL can have a condition at all: one that someone only claims is not shown. */
export const hasCases = (sql: string) => cases(sql).length > 0;
/** The widget that this one still counts like: without a linked metric, its condition is known only from there. */
export const conditionedLike = <T extends { sql: string; blockId?: string; condition?: string }>(
  widget: { sql: string; blockId?: string },
  previous: T[] = [],
): T | undefined =>
  previous
    .filter(({ sql, condition }) => condition && hasCases(sql) && sameCases(sql, widget.sql))
    .sort((a, b) => Number(b.blockId === widget.blockId) - Number(a.blockId === widget.blockId))[0];
