import { BadRequestException } from '@nestjs/common';
import type { BiService } from '../bi/bi.service';
import { isDatabaseMetric, metricTable } from '../bi/database-metric';
import { asData } from './ai-artifact-files';

/**
 * How an html artifact reads a saved metric. The web app answers the call (artifactMetrics.ts), and both the AI in
 * the app and the one behind MCP are told about it in these words.
 */
export const METRIC_CALL = [
  "An html page can show live numbers of the company: await vanillameta.metric(id) in its script gives {label, unit, decimalPlaces, rows: [{value}], complete}, and vanillameta.metric(id, {by: 'column name'}) gives one row {name, value} per value of that column, the largest first, or by date when it is a date column.",
  "With a date column, add per: 'day', 'week', 'month', 'quarter' or 'year', as in {by: 'order date', per: 'month'}: each name is then the first day of the period as YYYY-MM-DD, with a time that has a zone counted in UTC. A date column of a company database goes by day without per, and a date like infinity or one before Christ comes as that database writes it.",
  'The numbers are read each time the page opens, with the rights of the person who looks. A name or a value can be null. A value of more than 15 digits comes as text: show it as it is or through Intl.NumberFormat, and do not calculate with it. The texts NaN, Infinity and -Infinity mean that the data of that name holds something that is no number: say there that it cannot be calculated. At most 500 rows come back: the largest values, or the newest dates. complete is false when others were cut off: say so on the page, or use a longer per. A page can ask for at most 30 different things.',
  'The call fails, with the reason in error.message, for a person without access to the data, behind a public link and in a browser other than a current Chrome or Edge. Show that message in the place of the number, and show that a number is loading until it is there.',
  'In a sheet the formula =METRIC(id) is the whole value, =METRIC(id, "column name", "Seoul") the value of one name in that column, and =METRIC(id, "date column", "2026-12-01", "month") that of one period by its first day. The name can also be a cell that holds it, as in =METRIC(7, "branch", A2). One cell gets one value, and other formulas can use it. A person without access sees #N/A there and in every total over it: do not hide that with IFERROR.',
  'Never write a number of such a metric into the page or the sheet as text or as a fallback, and never make one up.',
].join(' ');

const MAX_METRICS = 100;

const typeOf = ({ numeric, temporal }: { numeric?: boolean; temporal?: boolean }) =>
  temporal ? 'date' : numeric ? 'number' : 'text';

const columnsOf = (columns: { name: string; numeric?: boolean; temporal?: boolean }[]) =>
  columns.map(column => ({ name: column.name, type: typeOf(column) }));

/** The names of what one source can answer, for the prompt. No value of the data goes to the model. */
export async function metricsBlock(
  bi: BiService,
  sourceId: unknown,
  actor: number,
): Promise<string[]> {
  if (sourceId === undefined) return [];
  const [metrics, source] = await Promise.all([
    bi.metrics(sourceId, actor),
    bi.metricColumns(sourceId, actor),
  ]);
  if (!metrics.length)
    throw new BadRequestException({
      error: 'NO_SAVED_METRIC',
      message: '이 데이터에는 저장한 지표가 없습니다.',
    });
  const tables = metrics.some(({ definition }) => isDatabaseMetric(definition))
    ? await bi.metricTables(sourceId, actor)
    : [];
  const catalog = {
    source: source.name,
    metrics: metrics.slice(0, MAX_METRICS).map(({ id, label, definition }) => ({
      id,
      label,
      unit: definition.unit || undefined,
      aggregation: definition.aggregation,
      ...(isDatabaseMetric(definition) ? metricTable(definition, tables) : {}),
    })),
    ...(metrics.length > MAX_METRICS ? { moreMetrics: metrics.length - MAX_METRICS } : {}),
    ...(tables.length
      ? { tables: tables.map(({ name, columns }) => ({ name, columns: columnsOf(columns) })) }
      : { columns: columnsOf(source.columns) }),
  };
  return [`<metrics>\n${asData(JSON.stringify(catalog))}\n</metrics>`];
}
