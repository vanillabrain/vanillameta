import type { TFunction } from 'i18next';
import { z } from 'zod';
import { get } from '@/helpers/apiHelper';

const text = z.string().min(1).max(255);
/** A saved metric that an AI suggests. A person checks it in the form of Data > Metrics and makes it there. */
export const metricProposalSchema = z
  .object({
    sourceId: z.number().int().positive(),
    /** Only of a company database. */
    schemaName: text.optional(),
    tableName: text.optional(),
    label: z.string().trim().min(1).max(100),
    aggregation: z.enum(['SUM', 'COUNT', 'AVG']),
    /** None when rows are counted. */
    column: text.optional(),
    unit: z.string().max(12),
    decimalPlaces: z.number().int().min(0).max(6),
  })
  .refine(({ aggregation, column }) => aggregation === 'COUNT' || !!column)
  .refine(({ schemaName, tableName }) => !schemaName === !tableName);
export type MetricProposal = z.infer<typeof metricProposalSchema>;
/** As a conversation keeps it, with what people called the column. */
export const keptProposalSchema = metricProposalSchema.and(z.object({ columnLabel: text.optional() }));
type KeptProposal = z.infer<typeof keptProposalSchema>;

/** In step with proposalPath in the backend's metric-proposal.ts, which writes the links of an external AI. */
export function proposalPath({ sourceId, decimalPlaces, ...texts }: KeptProposal): string {
  const fields = new URLSearchParams({ sourceId: String(sourceId), ...texts });
  fields.set('decimalPlaces', String(decimalPlaces));
  fields.delete('columnLabel');
  return `/data/metric#${fields}`;
}

const count = (value: string | null) => (/^\d{1,10}$/.test(value ?? '') ? Number(value) : undefined);

/** Reads the part of the address behind the #. Anyone can write such a link, so nothing in it is taken on trust. */
export function proposalIn(hash: string): MetricProposal | 'broken' | null {
  if (hash.length < 2) return null;
  const fields = new URLSearchParams(hash.slice(1));
  const read = metricProposalSchema.safeParse({
    ...Object.fromEntries(fields),
    sourceId: count(fields.get('sourceId')),
    decimalPlaces: count(fields.get('decimalPlaces')),
  });
  return read.success ? read.data : 'broken';
}

const makingSchema = z.object({
  name: z.string(),
  owner: z.string().nullable(),
  /** False for a source that no metric can be saved on. */
  supported: z.boolean(),
  canMake: z.boolean(),
  /** Of a file; null for a company database, which has tables. */
  columns: z
    .array(
      z.object({
        name: z.string(),
        label: z.string().optional(),
        numeric: z.boolean().optional(),
        nonAdditive: z.boolean().optional(),
      }),
    )
    .nullable(),
});
export type MetricMaking = z.infer<typeof makingSchema>;

/** Whether this person may make a metric on the source, and who owns it. */
export const metricMaking = async (sourceId: number, signal: AbortSignal): Promise<MetricMaking> =>
  makingSchema.parse((await get(`/bi/sources/${sourceId}/metric-making`, undefined, { signal })).data.data);

/** A column by the name that people gave it, with its own, as Explore shows it. An upload turns 금액 into __. */
export const columnName = (name: string, label?: string) => (label && label !== name ? `${label} · ${name}` : name);

type Calculation = Pick<KeptProposal, 'aggregation' | 'column' | 'columnLabel' | 'schemaName' | 'tableName'>;

/** The calculation in words, for someone who decides whether it is the right one. */
export function calculationOf(t: TFunction, calculation: Calculation): string {
  const { aggregation, column, columnLabel, schemaName, tableName } = calculation;
  const words = t(`metric.proposal.${aggregation}`, { column: column && columnName(column, columnLabel) });
  return tableName ? t('metric.proposal.inTable', { words, table: `${schemaName}.${tableName}` }) : words;
}
