import { HttpException } from '@nestjs/common';
import { z } from 'zod';
import { DatabaseTableColumns } from './database-metric';
import { MetricCondition, normalizeConditions } from './metric-condition';
import { columnName } from '../utils/column-name.util';

const proposalSchema = z.object({
  label: z.string().trim().min(1).max(100),
  aggregation: z.enum(['SUM', 'COUNT', 'AVG']),
  // An empty one is as good as none: an answer often keeps a field that it does not need.
  column: z.string().max(255).nullish(),
  table: z.string().max(255).nullish(),
  unit: z
    .string()
    .trim()
    .max(12)
    .nullish()
    .transform(unit => unit ?? ''),
  decimalPlaces: z
    .number()
    .int()
    .min(0)
    .max(6)
    .nullish()
    .transform(places => places ?? 0),
  where: z.array(z.unknown()).nullish(),
});
/** Programs that pass a link on cut longer ones, and without its end it has no condition. */
const MAX_LINK = 2000;

/** A saved metric that an AI suggests. Nothing is stored of it but these words: a person makes the metric. */
export type MetricProposal = {
  sourceId: number;
  /** Only of a company database. */
  schemaName?: string;
  tableName?: string;
  label: string;
  aggregation: 'SUM' | 'COUNT' | 'AVG';
  /** None when rows are counted. */
  column?: string;
  /** What people read for the column, for the card in the chat. */
  columnLabel?: string;
  unit: string;
  decimalPlaces: number;
  /** Which rows count. Whether the file has the values is checked when the metric is saved. */
  where?: MetricCondition[];
};

type NamedColumn = { name: string; label?: string; numeric?: boolean; nonAdditive?: boolean };

/** Whether a metric can add up a column. */
export const isMeasure = ({ numeric, nonAdditive }: NamedColumn) => !!numeric && !nonAdditive;

/** The name that people gave a column in the source catalog, where it says more than its own. */
export const givenLabel = ({ name, label }: NamedColumn) =>
  label && label !== name ? { label } : {};

/**
 * What people read for a column that they named: that name, with its own only where that says something or tells two
 * apart. An upload turns 금액(원) into 금액_원_, and once turned it into _____.
 */
export function shownName(
  { name, label }: NamedColumn,
  columns: NamedColumn[],
): string | undefined {
  if (!label || label === name) return undefined;
  const isAlone = columns.filter(other => (other.label || other.name) === label).length === 1;
  const saysMore = !/^[_\d]+$/.test(name) && name !== columnName(label);
  return isAlone && !saysMore ? label : `${label} · ${name}`;
}

/** What an AI was told of a source: the columns of a file, or the tables that the metrics of a company database use. */
export type MetricPlaces = {
  sourceId: number;
  columns: NamedColumn[];
  tables: DatabaseTableColumns[] | null;
};

/** The proposal, or as a text why it cannot be one. It names nothing of the source that the AI was not told. */
export function metricProposal(
  raw: unknown,
  { sourceId, columns, tables }: MetricPlaces,
): MetricProposal | string {
  const read = proposalSchema.safeParse(raw);
  if (!read.success) return `${read.error.issues[0].path.join('.') || 'metric'}: not valid`;
  const { table: tableName, column, aggregation, where: asked, ...shown } = read.data;
  const table = tables?.find(known => known.name === tableName);
  if (tables && !tables.length)
    return 'table: no table of this company database can be used here yet. A person has to make a metric on it in the app first, on the page 데이터 > 메트릭. Tell the user.';
  if (tables && !table)
    return 'table: one of the tables that vm_describe_source lists is needed. For another table a person has to make its first metric in the app, on the page 데이터 > 메트릭. If the user wants one, tell them.';
  const all: NamedColumn[] = table?.columns ?? columns;
  const measures = all.filter(isMeasure);
  const field = measures.find(known => known.name === column);
  if (aggregation !== 'COUNT' && !field) {
    const labelled = measures.filter(({ label }) => label === column).map(({ name }) => name);
    return labelled.length
      ? `column: this is a label. Use the name, which is ${labelled.join(' or ')}`
      : 'column: a number column of this source is needed';
  }
  let where: MetricCondition[] | undefined;
  if (asked?.length) {
    if (table) return 'where: a metric of a company database cannot have a condition yet';
    try {
      where = normalizeConditions(asked, columns);
    } catch (error) {
      if (error instanceof HttpException) return `where: ${error.message}`;
      throw error;
    }
  }
  const proposal: MetricProposal = {
    sourceId,
    ...(table && { schemaName: table.schemaName, tableName: table.tableName }),
    ...(shown as Pick<MetricProposal, 'label' | 'unit' | 'decimalPlaces'>),
    aggregation,
    ...(aggregation !== 'COUNT' && { column, columnLabel: shownName(field, all) }),
    ...(where && { where }),
  };
  return where && proposalPath(proposal).length > MAX_LINK
    ? 'where: the link would be too long with these values. Propose fewer or shorter ones, or tell the user to make the metric in the app.'
    : proposal;
}

/** Read by metricProposal.ts of the web app. All of it is behind the #, so it is in no access log. */
export function proposalPath({ sourceId, decimalPlaces, where, ...texts }: MetricProposal): string {
  const fields = new URLSearchParams({ sourceId: String(sourceId), ...texts });
  fields.set('decimalPlaces', String(decimalPlaces));
  if (where) fields.set('where', JSON.stringify(where));
  // The app reads it from the source where the link opens, so that a link cannot call a column something else.
  fields.delete('columnLabel');
  return `/data/metric#${fields}`;
}
