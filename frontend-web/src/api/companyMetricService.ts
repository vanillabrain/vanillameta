import { z } from 'zod';
import { get, post } from '@/helpers/apiHelper';

/** The server waits for its turn at the company database and then calculates; the default client timeout is 10 s. */
const TIMEOUT_MS = 60_000;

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

export async function createCompanyMetric(metric: CompanyMetric): Promise<ListedMetric> {
  const made = await post('/bi/metrics', { ...metric, numberNotation: 'plain' }, { timeout: TIMEOUT_MS });
  const { id, definition } = made.data.data;
  return { id: z.number().parse(id), name: metric.label, definition: JSON.stringify(definition) };
}
