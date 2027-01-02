import { BadRequestException } from '@nestjs/common';
import type { BiService } from '../bi/bi.service';
import { isDatabaseMetric, metricTable } from '../bi/database-metric';
import { givenLabel, MetricPlaces } from '../bi/metric-proposal';
import { asData } from './ai-artifact-files';
import { AiArtifactKind, KIND_FACTS } from './ai-artifact-kinds';
import { metricReads } from './page-metric-reads';
import { isFormula, SheetContent } from './sheet-cells';
import { conditionColumns } from '../bi/metric-condition';

/**
 * How an html artifact reads a saved metric. The web app answers the call (artifactMetrics.ts), and both the AI in
 * the app and the one behind MCP are told about it in these words.
 */
export const METRIC_CALL = [
  "An html page can show live numbers of the company: await vanillameta.metric(id) in its script gives {label, unit, decimalPlaces, rows: [{value}], complete}, and vanillameta.metric(id, {by: 'column name'}) gives one row {name, value} per value of that column, the largest first, or by date when it is a date column.",
  "With a date column, add per: 'day', 'week', 'month', 'quarter' or 'year', as in {by: 'order date', per: 'month'}: each name is then the first day of the period as YYYY-MM-DD, weeks start on Monday, and the answer also has current, the name of the period that is still running: mark that period on the page as in progress, and do not work out which one it is from the clock of the browser. It may have no row yet. A time that has a zone is counted in the time zone of the company, and the answer then also has timeZone, such as 'Asia/Seoul', and timeZoneSet. When timeZoneSet is false, no admin has set the zone and UTC stands in for it: say on the page that days are counted in UTC. A date, and a time without a zone, stay on the day that is written, and the answer has no timeZone: say nothing of a zone then. A data source made from JSON files before the app kept their zones counts such times by the UTC day, also after its file is replaced, and the answer has no timeZone: if the user finds a time on the wrong day there, tell them to connect the file as a new data source. A date column of a company database goes by day without per, and a date like infinity or one before Christ comes as that database writes it.",
  "Write the id as a number in the call itself, as in vanillameta.metric(12, {by: 'branch'}), not through a variable, an object or an address: from that the app tells the owner which people can see the numbers. In {by} the label of a column works too when no other column has it.",
  'The numbers are read each time the page opens, with the rights of the person who looks. A name or a value can be null. A value of more than 15 digits comes as text: show it as it is or through Intl.NumberFormat, and do not calculate with it. The texts NaN, Infinity and -Infinity mean that the data of that name holds something that is no number: say there that it cannot be calculated. At most 500 rows come back: the largest values, or the newest dates. complete is false when others were cut off: say so on the page, or use a longer per. calculationChangedAt is when the way the metric is calculated last changed, as an ISO time, or null; the app tells people of it next to the page. A page can ask for at most 30 different things.',
  'The call fails, with the reason in error.message, for a person without access to the data, behind a public link and in a browser other than a current Chrome or Edge. Show that message in the place of the number, and show that a number is loading until it is there.',
  'In a sheet the formula =METRIC(id) is the whole value, =METRIC(id, "column name", "Seoul") the value of one name in that column, and =METRIC(id, "date column", "2026-12-01", "month") that of one period by its first day. The name can also be a cell or a formula, as in =METRIC(7, "branch", A2), and a date there stands for its day: =METRIC(7, "date column", TODAY()-WEEKDAY(TODAY(),3), "week") is always the running week and the same with -7 the week before, so a weekly sheet needs no new dates. INDIRECT and CELL do not work inside METRIC. Write the id, the column name and the period literally. In a sheet that reads metrics TODAY() and NOW() go by the time zone of the company, and by UTC while no admin has set one. One cell gets one value, and other formulas can use it. A period has no row until its first data arrives, so the running week gives #N/A until then, and so does every total over it. A person without access sees #N/A too, and IFERROR cannot tell the two apart. Only in a cell that just shows the running period write =IFERROR(METRIC(7, ...), "no value yet, or no access"): that text, never 0 and never empty. Take METRIC itself, not that cell, into a total, because SUM leaves a text out without saying so.',
  'A metric with a condition counts only some of the rows: conditionOn in <metrics> names the columns that limit it, and condition in vm_describe_source says it in words. The label in the answer to the call says the whole condition: show that label beside the number, so that it never looks like the number without the condition. In a sheet, write in a cell beside it which condition it is.',
  'Never write a number of such a metric into the page or the sheet as text or as a fallback, and never make one up.',
].join(' ');

/** In step with MAX_ASKED in the web app's artifactMetrics.ts: a page gets no more than this. */
export const MAX_ASKED = 30;
/** The largest id the metadata databases can hold. */
const MAX_ID = 2_147_483_647;
/** In step with ANY_CALL and CALLS in the web app's metricCells.ts: texts come first, so nothing in them is a call. */
const SHEET_READ = /"(?:[^"]|"")*"|(?<![\w.])METRIC\s*\(([^,)]*)/gi;

/**
 * The saved metrics a page or a sheet reads, by id. `unknown` is set when the text does not show which ones, such as
 * for an id held in a variable or a cell, and when it names more than a page can ask for. null when it reads none.
 */
export function metricsNamedBy(
  kind: AiArtifactKind,
  content: Record<string, unknown>,
): { ids: number[]; unknown: boolean } | null {
  const readsMetrics = KIND_FACTS[kind]?.readsMetrics;
  const asked = readsMetrics === 'script' ? metricReads(String(content.html ?? '')) : [];
  if (readsMetrics === 'formula')
    for (const row of (content as SheetContent).rows)
      for (const cell of row)
        if (isFormula(cell))
          for (const [, id] of cell.matchAll(SHEET_READ))
            if (id !== undefined) asked.push(/^\s*[1-9]\d*\s*$/.test(id) ? Number(id) : null);
  if (!asked.length) return null;
  const ids = new Set(asked.filter(id => Number.isInteger(id) && id > 0 && id <= MAX_ID));
  const unknown = asked.some(id => !ids.has(id));
  return { ids: [...ids], unknown: unknown || ids.size > MAX_ASKED };
}

const MAX_METRICS = 100;

const typeOf = ({ numeric, temporal }: { numeric?: boolean; temporal?: boolean }) =>
  temporal ? 'date' : numeric ? 'number' : 'text';

const columnsOf = (
  columns: { name: string; label?: string; numeric?: boolean; temporal?: boolean }[],
) => columns.map(column => ({ name: column.name, ...givenLabel(column), type: typeOf(column) }));

/** The names of what one source can answer, for the prompt and for what the model proposes. No value goes to the model. */
export async function metricsBlock(
  bi: BiService,
  sourceId: unknown,
  actor: number,
): Promise<{ block: string[]; places: MetricPlaces | null }> {
  if (sourceId === undefined) return { block: [], places: null };
  const [metrics, source] = await Promise.all([
    bi.metrics(sourceId, actor),
    bi.metricColumns(sourceId, actor),
  ]);
  // The columns of a file are enough to propose its first metric.
  if (!metrics.length && !source.columns.length)
    throw new BadRequestException({
      error: 'NO_SAVED_METRIC',
      message: '이 데이터에는 저장한 지표가 없습니다.',
    });
  const tables = metrics.some(({ definition }) => isDatabaseMetric(definition))
    ? await bi.metricTables(sourceId, actor)
    : null;
  const catalog = {
    source: source.name,
    metrics: metrics.slice(0, MAX_METRICS).map(({ id, definition }) => ({
      id,
      label: definition.label,
      // Its rows are limited by values of these columns, which the answer to the page names.
      ...(definition.where ? { conditionOn: conditionColumns(definition.where) } : {}),
      unit: definition.unit || undefined,
      aggregation: definition.aggregation,
      ...(isDatabaseMetric(definition) ? metricTable(definition, tables) : {}),
    })),
    ...(metrics.length > MAX_METRICS ? { moreMetrics: metrics.length - MAX_METRICS } : {}),
    ...(tables?.length
      ? { tables: tables.map(({ name, columns }) => ({ name, columns: columnsOf(columns) })) }
      : { columns: columnsOf(source.columns) }),
  };
  return {
    block: [`<metrics>\n${asData(JSON.stringify(catalog))}\n</metrics>`],
    places: { sourceId: Number(sourceId), columns: source.columns, tables },
  };
}
