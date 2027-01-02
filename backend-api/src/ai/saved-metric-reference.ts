import { BadRequestException } from '@nestjs/common';
import { validateDraft } from './dashboard-draft';
import { sqlTokens } from '../utils/column-name.util';

const TOKENS = sqlTokens(String.raw`\d+(?:\.\d+)?|[^\s]`);

export interface SavedMetricReference {
  id: number;
  label: string;
  expression: string;
}

/** Replace only the named aggregate projection; retain user filters, category expressions and sort. */
function canonicalProjection(sql: string, field: string, expression: string) {
  const tokens = [...sql.matchAll(TOKENS)].map(m => ({
    text: m[0],
    start: m.index,
    end: m.index + m[0].length,
  }));
  let depth = 0,
    start = 1;
  const replacements: Array<{ start: number; end: number }> = [];
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i].text.toLowerCase();
    if (depth === 0 && (token === ',' || token === 'from')) {
      const part = tokens.slice(start, i);
      const alias = part[part.length - 1]?.text;
      const name = alias?.startsWith('"') ? alias.slice(1, -1).replace(/""/g, '"') : alias;
      if (part[part.length - 2]?.text.toLowerCase() === 'as' && name === field)
        replacements.push({ start: part[0].start, end: part[part.length - 2].start });
      start = i + 1;
      if (token === 'from') break;
    }
    if (token === '(') depth++;
    else if (token === ')') depth--;
  }
  if (replacements.length !== 1)
    throw new BadRequestException('saved metric requires one explicit value alias');
  const target = replacements[0];
  return sql.slice(0, target.start) + expression + ' ' + sql.slice(target.end);
}

/** UC-002 BR-002/003: persist a canonical calculation snapshot without mutating the stored metric. */
export function applyMetricReferences(
  input: any,
  catalog: SavedMetricReference[],
  columns: string[],
) {
  const draft = validateDraft(input);
  const widgets = draft.widgets.map((w, i) => {
    const id = input.widgets[i].metricId;
    if (id === undefined) return w;
    const metric = catalog.find(m => m.id === id);
    if (!Number.isSafeInteger(id) || !metric)
      throw new BadRequestException('saved metric reference unavailable for this source');
    if (w.type !== 'BOARD_NUMERIC' && !columns.includes(w.categoryField))
      throw new BadRequestException('saved metric chart requires a source category column');
    return { ...w, sql: canonicalProjection(w.sql, w.valueField, metric.expression) };
  });
  return validateDraft({ ...draft, widgets });
}

/** BR-016-02: only title wording in the question makes a rename explicit; shared with batch edit. */
export function explicitRenameRequested(prompt: unknown) {
  return typeof prompt === 'string' && /제목|이름|\btitle\b|\brename\b/i.test(prompt);
}

/** Explicit UI selection targets exactly one chart; unrelated widgets remain immutable. */
export function explicitMetricTarget(
  input: any,
  current: any,
  selectedWidget: any,
  selectedMetricId: any,
  renameRequested = false,
) {
  if (selectedMetricId === undefined) return input;
  if (!current || !Number.isInteger(selectedWidget) || !current.widgets[selectedWidget])
    throw new BadRequestException('selected metric requires a target widget');
  if (!Array.isArray(input?.widgets) || input.widgets.length !== 1)
    throw new BadRequestException('return exactly one selected widget with its original title');
  const returnedTitle = input.widgets[0]?.title;
  // BR-002/003 default: the AI may not retitle the target on its own. An explicit rename request
  // keeps the single-widget contract and still needs one non-empty title; validateDraft bounds it.
  if (renameRequested) {
    if (typeof returnedTitle !== 'string' || !returnedTitle.trim())
      throw new BadRequestException(
        'explicit rename needs one selected widget with a non-empty title',
      );
  } else if (returnedTitle !== current.widgets[selectedWidget].title)
    throw new BadRequestException('return exactly one selected widget with its original title');
  const base = validateDraft(current);
  const widgets = base.widgets.map((w, i) =>
    i === selectedWidget ? { ...input.widgets[0], metricId: selectedMetricId } : w,
  );
  return { ...base, explanation: input.explanation, widgets };
}

/** UC-003 uses a validated persisted chart; retain its category aliases and time expressions. */
export function applyCanonicalCalculation(input: any, index: number, expression: string) {
  const draft = validateDraft(input);
  if (!Number.isInteger(index) || !draft.widgets[index])
    throw new BadRequestException('invalid target widget');
  return validateDraft({
    ...draft,
    widgets: draft.widgets.map((w, i) =>
      i === index ? { ...w, sql: canonicalProjection(w.sql, w.valueField, expression) } : w,
    ),
  });
}
