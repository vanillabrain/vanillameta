import { z } from 'zod';
import { DatabaseTableColumns } from './database-metric';

const proposalSchema = z.object({
  label: z.string().trim().min(1).max(100),
  aggregation: z.enum(['SUM', 'COUNT', 'AVG']),
  column: z.string().min(1).max(255).nullish(),
  table: z.string().min(1).max(255).nullish(),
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
});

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
  unit: string;
  decimalPlaces: number;
};

/** What an AI was told of a source: the columns of a file, or the tables that the metrics of a company database use. */
export type MetricPlaces = {
  sourceId: number;
  columns: { name: string; numeric?: boolean; nonAdditive?: boolean }[];
  tables: DatabaseTableColumns[] | null;
};

/** The proposal, or as a text why it cannot be one. It names nothing of the source that the AI was not told. */
export function metricProposal(
  raw: unknown,
  { sourceId, columns, tables }: MetricPlaces,
): MetricProposal | string {
  const read = proposalSchema.safeParse(raw);
  if (!read.success) return `${read.error.issues[0].path.join('.') || 'metric'}: not valid`;
  const { table: name, column, aggregation, ...shown } = read.data;
  const table = tables?.find(known => known.name === name);
  if (tables && !table) return 'table: one of the tables that vm_describe_source lists is needed';
  if (aggregation !== 'COUNT') {
    const field = (table?.columns ?? columns).find(known => known.name === column);
    if (!field?.numeric || ('nonAdditive' in field && field.nonAdditive))
      return 'column: a number column of this source is needed';
  }
  return {
    sourceId,
    ...(table && { schemaName: table.schemaName, tableName: table.tableName }),
    ...(shown as Pick<MetricProposal, 'label' | 'unit' | 'decimalPlaces'>),
    aggregation,
    ...(aggregation !== 'COUNT' && { column }),
  };
}

/** Read by metricProposal.ts of the web app. All of it is behind the #, so it is in no access log. */
export function proposalPath({ sourceId, decimalPlaces, ...texts }: MetricProposal): string {
  const fields = new URLSearchParams({ sourceId: String(sourceId), ...texts });
  fields.set('decimalPlaces', String(decimalPlaces));
  return `/data/metric#${fields}`;
}
