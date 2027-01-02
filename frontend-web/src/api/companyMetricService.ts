import type { TFunction } from 'i18next';
import { z } from 'zod';
import { commentFailure } from '@/components/comments/commentModel';
import type { MetricCondition } from '@/api/metricCondition';
import { get, post, put } from '@/helpers/apiHelper';
import { metricArtifactsSchema, metricDeletionDependencyLabels } from '@/api/metricDeletionService';

/** The server waits for its turn at the company database and then calculates; the default client timeout is 10 s. */
const TIMEOUT_MS = 60_000;

/** Why a metric could not be read or saved, in the language of the screen where the server gives a code. */
export function metricFailure(t: TFunction, error: unknown, otherwise: string): string {
  const { code, detail } = commentFailure(error);
  return code === 'SOURCE_TYPE_OFF' ? t('metric.company.typeOff') : detail || t(otherwise);
}

const sources = z.array(z.object({ id: z.number(), name: z.string(), databaseMetrics: z.boolean().optional() }));
const tables = z.array(z.object({ schemaName: z.string(), tableName: z.string() }));
const columns = z.object({
  columns: z.array(z.object({ name: z.string(), numeric: z.boolean(), temporal: z.boolean() })),
});

export type CompanyTable = z.infer<typeof tables>[number];
/** A metric on a table of a company database, or on an uploaded file, which has no table to name. */
export type CompanyMetric = Partial<CompanyTable> & {
  sourceId: number;
  label: string;
  aggregation: 'SUM' | 'COUNT' | 'AVG';
  column?: string;
  unit: string;
  decimalPlaces: number;
  /** Of a proposal. A change that leaves it out keeps the one that the metric has. */
  where?: MetricCondition[];
};

/** A row of the metric list; the definition is JSON there. */
export type ListedMetric = { id: number; name: string; definition?: string | null };

const read = async (path: string, params: object | undefined, signal: AbortSignal) =>
  (await get(path, params, { signal, timeout: TIMEOUT_MS })).data.data;

export const companySources = async (signal: AbortSignal) =>
  sources.parse(await read('/bi/sources', undefined, signal)).filter(({ databaseMetrics }) => databaseMetrics);

export const companyTables = async (sourceId: number, signal: AbortSignal) =>
  tables.parse(await read(`/bi/sources/${sourceId}/tables`, undefined, signal));

export const companyColumns = async (sourceId: number, table: CompanyTable, signal: AbortSignal) =>
  columns.parse(await read(`/bi/sources/${sourceId}/tables/columns`, table, signal));

/** Makes a metric, or gives the one of `change` another calculation, name, unit or number of decimals. */
export async function saveCompanyMetric(
  metric: CompanyMetric,
  change?: { id: number; expectedRevision: string },
): Promise<ListedMetric> {
  const body = { ...metric, numberNotation: 'plain' };
  const saved = change
    ? await put(`/bi/metrics/${change.id}`, { ...body, expectedRevision: change.expectedRevision }, { timeout: TIMEOUT_MS })
    : await post('/bi/metrics', body, { timeout: TIMEOUT_MS });
  // The label of the server says the condition of a metric too.
  const { id, label, definition } = saved.data.data;
  return { id: z.number().parse(id), name: label ?? metric.label, definition: JSON.stringify(definition) };
}

const definition = z.object({
  schemaName: z.string().optional(),
  tableName: z.string().optional(),
  label: z.string(),
  aggregation: z.enum(['SUM', 'COUNT', 'AVG']),
  column: z.string().optional(),
  unit: z.string().nullish(),
  decimalPlaces: z.number().optional(),
  where: z.array(z.custom<MetricCondition>()).optional(),
  businessBasis: z.any(),
});
const kinds = Object.keys(metricDeletionDependencyLabels) as (keyof typeof metricDeletionDependencyLabels)[];
const changeImpact = z.object({
  revision: z.string(),
  definition,
  dependencies: z.array(z.object({ kind: z.enum(kinds as [(typeof kinds)[number]]), count: z.number() })),
  formulas: z.number(),
  weekReports: z.number(),
  artifacts: metricArtifactsSchema,
});
export type MetricChangeImpact = z.infer<typeof changeImpact>;

/** What a new calculation reaches, with the definition that it would replace. */
export const metricChangeImpact = async (id: number, signal: AbortSignal): Promise<MetricChangeImpact> =>
  changeImpact.parse(await read(`/metric/${id}/change-impact`, undefined, signal));

const saved = z.array(z.object({ id: z.number(), label: z.string(), definition: z.record(z.unknown()) }));
/** The saved metrics of a source. */
export const savedMetrics = async (sourceId: number, signal: AbortSignal) =>
  saved.parse(await read('/bi/metrics', { sourceId }, signal));
