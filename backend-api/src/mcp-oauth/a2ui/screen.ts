// Only a type is imported: the server and the MCP Apps page (mcp-view) both build screens from this file.
import type { AiArtifactKind } from '../../ai-artifacts/ai-artifact-kinds';

export const BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

export type A2uiMessage = Record<string, unknown>;

/** A sheet's header and cell text, ready for a markdown Text, and its full row count. */
type Table = { columns: string[]; rows: string[][]; total: number; keepsLast: boolean };

/** A chart's content, checked: every series has one finite value per label. */
type Chart = {
  chartType: 'bar' | 'line' | 'area' | 'pie';
  labels: string[];
  series: { name: string; data: number[] }[];
};

type Artifact = {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  /** A document's markdown, the list of a design's boards, a sheet's table, or null for kinds only opened in VanillaMeta. */
  body: { markdown: string } | { table: Table; chart?: Chart } | null;
};

const OPEN_IN_PRODUCT = 'VanillaMeta에서 열어 보세요.';
const PICTURE_READ = 'AI가 이 아티팩트의 그림을 읽었습니다. 그림은 VanillaMeta에서 열어 보세요.';
const UNREADABLE = '결과를 표시할 수 없습니다.';

type Summary = { id: string; title: string; kind: string; revision: number; updatedAt: string };

const KIND_LABEL: Record<AiArtifactKind, string> = {
  document: '문서',
  html: 'HTML',
  sheet: '시트',
  chart: '차트',
  slides: '슬라이드',
  design: '디자인',
};
/** The page can be older than the server that sends it the list. */
const labelOf = (kind: string) =>
  Object.prototype.hasOwnProperty.call(KIND_LABEL, kind) ? KIND_LABEL[kind] : '모르는 종류';
const NO_ARTIFACTS = '보여 줄 아티팩트가 없습니다.';
/**
 * A sheet can hold 40 columns of 1,000 rows. The screen shows at most 50 rows and 400 cells, each cell
 * cut to 100 characters with control characters replaced, so the largest sheet stays under the 256 KB result limit (see screen.spec.ts).
 */
const SHEET_ROWS = 50;
const SHEET_CELLS = 400;
const CELL_CHARACTERS = 100;
const NOT_CALCULATED = '(VanillaMeta에서 확인)';
const NO_ROWS = '행이 없습니다.';

/** The parsed JSON text of a successful tool result, or null. */
function valueOf(result: unknown): Record<string, unknown> | null {
  try {
    const { isError, content } = result as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
    if (isError || content[0].type !== 'text') return null;
    const value = JSON.parse(content[0].text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function summaryOf(value: unknown): Summary | null {
  const { id, title, kind, revision, updatedAt } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || typeof title !== 'string') return null;
  if (typeof revision !== 'number' || typeof updatedAt !== 'string') return null;
  if (typeof kind !== 'string') return null;
  return { id, title, kind, revision, updatedAt };
}

function artifactOf(value: Record<string, unknown> | null): Artifact | null {
  const summary = summaryOf(value);
  if (!summary || !value) return null;
  const { id, title, revision, updatedAt } = summary;
  const base = { id, title, revision, updatedAt };
  if (summary.kind === 'sheet') {
    const table = tableOf(calculated(value), 'values' in value || 'valuesError' in value);
    return table ? { ...base, body: { table } } : null;
  }
  if (summary.kind === 'chart') {
    const chart = chartOf(value.content);
    const table = chart && tableOf(chartTable(chart));
    return chart && table ? { ...base, body: { table, chart } } : null;
  }
  if (summary.kind === 'design' && Array.isArray(value.boards))
    return { ...base, body: { markdown: boardList(value.boards) } };
  if (summary.kind !== 'document') return { ...base, body: null };
  const markdown = (value.content as { markdown?: unknown } | undefined)?.markdown;
  return typeof markdown === 'string' ? { ...base, body: { markdown } } : null;
}

/** The names and sizes of the boards of a design. They are drawn only in VanillaMeta. */
function boardList(boards: unknown[]): string {
  const lines = boards.map(board => {
    const { name, width, height } = (board ?? {}) as Record<string, unknown>;
    return `- ${literal(cutText(String(name).replace(/\s+/g, ' '), CELL_CHARACTERS))} ${Number(
      width,
    )} × ${Number(height)}`;
  });
  return [...lines, '', OPEN_IN_PRODUCT].join('\n');
}

const isChartType = (value: unknown): value is Chart['chartType'] =>
  typeof value === 'string' && Object.keys(CHART_KIND).includes(value);

function chartOf(content: unknown): Chart | null {
  const { chartType, labels, series } = (content ?? {}) as Record<string, unknown>;
  if (!isChartType(chartType)) return null;
  if (!Array.isArray(labels) || labels.length === 0) return null;
  if (!labels.every(label => typeof label === 'string')) return null;
  if (!Array.isArray(series) || series.length === 0) return null;
  const valid = series.every(item => {
    const { name, data } = (item ?? {}) as Record<string, unknown>;
    return (
      typeof name === 'string' &&
      Array.isArray(data) &&
      data.length === labels.length &&
      data.every(value => typeof value === 'number' && Number.isFinite(value))
    );
  });
  if (!valid) return null;
  if (chartType === 'pie') {
    const data = series[0].data as number[];
    if (series.length !== 1 || data.some(value => value < 0) || !data.some(value => value > 0))
      return null;
  }
  return { chartType, labels, series };
}

/** The values table VanillaMeta shows under a chart: a label per row, a series per column. */
function chartTable({ labels, series }: Chart) {
  return {
    columns: ['구분', ...series.map(item => item.name)],
    rows: labels.map((label, index) => [label, ...series.map(item => item.data[index])]),
  };
}

const CHART_KIND: Record<Chart['chartType'], string> = {
  bar: '막대 차트',
  line: '선 차트',
  area: '영역 차트',
  pie: '원형 차트',
};
const CHART_VALUES = 400;
const CHART_SKIPPED = '값이 많아 차트 그림은 생략했습니다. VanillaMeta에서 열어 보세요.';
const CHART_COLORS = [
  '#5470c6',
  '#91cc75',
  '#fac858',
  '#ee6666',
  '#73c0de',
  '#3ba272',
  '#fc8452',
  '#9a60b4',
];

/**
 * Text cut to `length` characters with control characters (other than tab, newline and return), the
 * noncharacters U+FFFE and U+FFFF, and
 * lone surrogates replaced by U+FFFD: JSON writes each as six bytes, XML forbids the first, and
 * encodeURIComponent throws on the second. Surrogates are fixed after the cut so it cannot split a pair,
 * and without a lookbehind, which Safari before 16.4 cannot parse.
 */
function cutText(value: string, length: number) {
  const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '\ufffd');
  const cut = clean.length > length ? `${clean.slice(0, length)}…` : clean;
  return cut.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, unit =>
    unit.length === 2 ? unit : '\ufffd',
  );
}

/** Text for SVG character data or a quoted attribute. */
function xml(value: string) {
  return value.replace(
    /[&<>"']/g,
    mark =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[mark] as string),
  );
}

/** A number for an axis label: at most four significant digits, without a trailing exponent mess. */
function tick(value: number) {
  const short = value.toPrecision(4);
  const number = Number(short);
  // Rounding Number.MAX_VALUE up to four digits overflows to Infinity, so the string is kept then.
  return Number.isFinite(number) ? String(number) : short;
}

/**
 * The chart as one SVG image for the MCP Apps page. Only shapes and text: an SVG shown by <img> runs no
 * script and loads nothing, and every label is written as escaped text.
 */
function chartSvg(chart: Chart): string {
  const { chartType, labels, series } = chart;
  if (chartType === 'pie') return pieSvg(chart);
  const width = 640;
  const height = 320;
  const left = 56;
  const right = 12;
  const top = 32;
  const bottom = 40;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const values = series.flatMap(item => item.data);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values) || (low === 0 ? 1 : 0);
  // Scaled by the largest magnitude first, so values near ±1.7e308 cannot overflow the span.
  const scale = Math.max(Math.abs(low), Math.abs(high));
  const span = high / scale - low / scale;
  // Two decimals are enough for a 640 pixel image and keep a 1,000-label chart small.
  const round = (value: number) => Math.round(value * 100) / 100;
  const y = (value: number) => round(top + ((high / scale - value / scale) / span) * plotHeight);
  const step = plotWidth / labels.length;
  const x = (index: number) => round(left + step * (index + 0.5));
  const cut = cutText;
  const parts: string[] = [];
  series.forEach((item, index) => {
    const color = CHART_COLORS[index % CHART_COLORS.length];
    const at = round(left + index * (plotWidth / series.length));
    parts.push(
      `<rect x="${at}" y="8" width="10" height="10" fill="${color}"/>`,
      `<text x="${at + 14}" y="17" font-size="11">${xml(cut(item.name, 16))}</text>`,
    );
  });
  parts.push(
    `<line x1="${left}" y1="${y(0)}" x2="${width - right}" y2="${y(0)}" stroke="#999"/>`,
    `<text x="${left - 6}" y="${y(high) + 4}" font-size="11" text-anchor="end">${tick(
      high,
    )}</text>`,
    `<text x="${left - 6}" y="${y(low) + 4}" font-size="11" text-anchor="end">${tick(low)}</text>`,
  );
  const every = Math.ceil(labels.length / 12);
  labels.forEach((label, index) => {
    if (index % every === 0)
      parts.push(
        `<text x="${x(index)}" y="${
          height - bottom + 16
        }" font-size="11" text-anchor="middle">${xml(cut(label, 8))}</text>`,
      );
  });
  series.forEach((item, index) => {
    const color = CHART_COLORS[index % CHART_COLORS.length];
    if (chartType === 'line' || chartType === 'area') {
      const points = item.data.map((value, at) => `${x(at)},${y(value)}`).join(' ');
      if (chartType === 'area')
        parts.push(
          `<polygon points="${x(0)},${y(0)} ${points} ${x(labels.length - 1)},${y(
            0,
          )}" fill="${color}" fill-opacity="0.3"/>`,
        );
      parts.push(`<polyline points="${points}" fill="none" stroke="${color}" stroke-width="2"/>`);
      // A point per value, so a one-label line still shows.
      item.data.forEach((value, at) =>
        parts.push(`<circle cx="${x(at)}" cy="${y(value)}" r="3" fill="${color}"/>`),
      );
      return;
    }
    const bar = (step * 0.8) / series.length;
    item.data.forEach((value, at) => {
      const start = round(x(at) - step * 0.4 + bar * index);
      parts.push(
        `<rect x="${start}" y="${Math.min(y(value), y(0))}" width="${round(bar)}" height="${round(
          Math.abs(y(value) - y(0)),
        )}" fill="${color}"/>`,
      );
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif">${parts.join(
    '',
  )}</svg>`;
}

const PIE_LEGEND = 12;

/** One slice per label, clockwise from the top, with a legend of the first labels and their shares. */
function pieSvg({ labels, series }: Chart): string {
  const width = 640;
  const height = 320;
  const [cx, cy, radius] = [170, 160, 130];
  const largest = Math.max(...series[0].data);
  // Scaled by the largest value first, so values near 1.7e308 cannot overflow the total.
  const data = series[0].data.map(value => value / largest);
  const total = data.reduce((sum, value) => sum + value, 0);
  const round = (value: number) => Math.round(value * 100) / 100;
  const point = (share: number) => {
    const angle = share * 2 * Math.PI;
    return `${round(cx + radius * Math.sin(angle))} ${round(cy - radius * Math.cos(angle))}`;
  };
  const parts: string[] = [];
  let before = 0;
  data.forEach((value, index) => {
    const share = value / total;
    const color = CHART_COLORS[index % CHART_COLORS.length];
    // An arc that ends where it starts draws nothing, so a whole circle is a circle.
    if (share > 0.9999) parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}"/>`);
    else if (share > 0)
      parts.push(
        `<path d="M${cx} ${cy}L${point(before)}A${radius} ${radius} 0 ${
          share > 0.5 ? 1 : 0
        } 1 ${point(before + share)}Z" fill="${color}" stroke="#fff"/>`,
      );
    before += share;
    if (index < PIE_LEGEND)
      parts.push(
        `<rect x="350" y="${30 + index * 22}" width="10" height="10" fill="${color}"/>`,
        `<text x="366" y="${39 + index * 22}" font-size="12">${xml(cutText(labels[index], 24))} ${
          Math.round(share * 1000) / 10
        }%</text>`,
      );
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="sans-serif">${parts.join(
    '',
  )}</svg>`;
}

/** The sheet with what its formulas come to in their place. A formula without a value says so, not a number. */
function calculated({ content, values }: Record<string, unknown>) {
  const { columns, rows } = (content ?? {}) as Record<string, unknown>;
  if (!Array.isArray(rows)) return content;
  const known = (values ?? {}) as Record<string, unknown>;
  const valueAt = (row: number, column: number) => {
    const letters = (column < 26 ? '' : 'A') + String.fromCharCode(65 + (column % 26));
    return known[letters + (row + 2)] ?? NOT_CALCULATED;
  };
  return {
    columns,
    rows: rows.map((row, index) =>
      Array.isArray(row)
        ? row.map((cell, column) =>
            typeof cell === 'string' && /^=./.test(cell) ? valueAt(index, column) : cell,
          )
        : row,
    ),
  };
}

/** A sheet's content as text cells, written as VanillaMeta's sheet view writes them. */
function tableOf(content: unknown, keepsLast = false): Table | null {
  const { columns, rows } = (content ?? {}) as Record<string, unknown>;
  if (!Array.isArray(columns) || columns.length === 0) return null;
  if (!columns.every(column => typeof column === 'string')) return null;
  if (!Array.isArray(rows)) return null;
  const limit = Math.max(1, Math.min(SHEET_ROWS, Math.floor(SHEET_CELLS / columns.length)));
  const short = (value: string) => cutText(value, CELL_CHARACTERS);
  // Numbers and booleans cannot make markdown, so only text is escaped.
  const cell = (value: unknown) =>
    value === null
      ? ''
      : typeof value === 'string'
      ? literal(short(value))
      : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : null;
  const shown: string[][] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== columns.length) return null;
    const texts = row.map(cell);
    if (texts.some(text => text === null)) return null;
    shown.push(texts as string[]);
  }
  // The last row of a sheet with formulas stays: it often holds the totals.
  if (shown.length > limit) shown.splice(keepsLast ? limit - 1 : limit, shown.length - limit);
  return {
    columns: columns.map(column => literal(short(column))),
    rows: shown,
    total: rows.length,
    keepsLast,
  };
}

/**
 * Text that a markdown renderer shows as written: every ASCII punctuation mark is backslash-escaped
 * and leading spaces become no-break spaces, so nothing turns into a heading, list, code, link or tag.
 */
function literal(value: string) {
  return value
    .replace(/[!-/:-@[-`{-~]/g, mark => `\\${mark}`)
    .replace(/^[ \t]+/gm, space => '\u00a0'.repeat(space.length));
}

/** The items of a `vm_list_artifacts` result, or null when any item is malformed. */
function summariesOf(value: Record<string, unknown> | null): Summary[] | null {
  if (!value || !Array.isArray(value.items)) return null;
  const items = value.items.map(summaryOf);
  return items.every((item): item is Summary => item !== null) ? items : null;
}

/**
 * Splits image, link, reference-definition and HTML syntax with a zero-width space, for a markdown
 * renderer we do not control. It does not stop a renderer from linking a bare address.
 */
function defused(value: string) {
  return value.replace(/!(?=\[)|\](?=[([:])|</g, mark => `${mark}​`);
}

/** The events a screen's buttons send. Only the MCP Apps page handles them; see view.ts. */
export const OPEN_ARTIFACT_EVENT = 'vm_open_artifact';
export const BACK_TO_LIST_EVENT = 'vm_back_to_list';

/** A button placed right after the data field `after`, or at the end when there is none. */
type Button = {
  id: string;
  label: string;
  event: string;
  context?: Record<string, string>;
  after?: string;
};

/** `createSurface` alone fails on a surface that already exists, so the old one is deleted first. */
function surface(
  surfaceId: string,
  data: Record<string, string>,
  buttons: Button[] = [],
  table?: { after: string; table: Table; image?: { chartUrl: string; chartAlt: string } },
): A2uiMessage[] {
  const grid = table ? gridOf(table.table) : null;
  const image = table?.image
    ? [
        {
          id: 'chart',
          component: 'Image',
          url: { '@path': '/chartUrl' },
          description: { '@path': '/chartAlt' },
          fit: 'contain',
          variant: 'largeFeature',
        },
      ]
    : [];
  const texts = Object.keys(data).map(name => ({
    id: name,
    component: 'Text',
    text: { '@path': `/${name}` },
    ...(name.startsWith('meta') || name === 'note' ? { variant: 'caption' } : {}),
  }));
  const children = Object.keys(data).flatMap(name => [
    name,
    ...(table?.after === name ? [...image.map(item => item.id), 'table'] : []),
    ...buttons.filter(button => button.after === name).map(button => button.id),
  ]);
  children.push(...buttons.filter(button => !button.after).map(button => button.id));
  const stray = buttons.find(button => button.after && !(button.after in data));
  if (stray) throw new Error(`button ${stray.id} follows missing field ${stray.after}`);
  const controls = buttons.flatMap(button => [
    {
      id: button.id,
      component: 'Button',
      child: `${button.id}Label`,
      variant: 'borderless',
      action: { event: { name: button.event, context: button.context ?? {} } },
    },
    { id: `${button.id}Label`, component: 'Text', text: button.label },
  ]);
  const components = [...texts, ...image, ...(grid?.components ?? []), ...controls];
  return [
    { version: '1.0', deleteSurface: { surfaceId } },
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: BASIC_CATALOG_ID,
        dataModel: { ...data, ...grid?.data, ...table?.image },
        components: [{ id: 'root', component: 'Column', children }, ...components],
      },
    },
  ];
}

/**
 * A table as a Column of Rows of equal-width Texts: the basic catalog has no table component. Cell
 * text travels in the data model under th{column} and td{row}_{column}.
 */
function gridOf({ columns, rows }: Table) {
  const data: Record<string, string> = {};
  const components: Record<string, unknown>[] = [];
  const row = (id: string, cells: string[], key: (column: number) => string) => {
    components.push({ id, component: 'Row', children: cells.map((_, column) => key(column)) });
    cells.forEach((text, column) => {
      data[key(column)] = text;
      components.push({
        id: key(column),
        component: 'Text',
        text: { '@path': `/${key(column)}` },
        weight: 1,
      });
    });
  };
  row(
    'thead',
    // Markdown cannot close emphasis next to a space, and **** is a rule, so such a header is left plain.
    columns.map(column => (column && !/^\s|\s$/.test(column) ? `**${column}**` : column)),
    column => `th${column}`,
  );
  rows.forEach((cells, index) => row(`tr${index}`, cells, column => `td${index}_${column}`));
  components.unshift({
    id: 'table',
    component: 'Column',
    children: ['thead', ...rows.map((_, index) => `tr${index}`)],
  });
  return { data, components };
}

/** The screen for one `vm_get_artifact` result. Its text only ever travels in the data model. */
export function artifactScreen(
  result: unknown,
  {
    neutralize = false,
    back = false,
    chart = false,
  }: { neutralize?: boolean; back?: boolean; chart?: boolean } = {},
): A2uiMessage[] {
  const buttons: Button[] = back
    ? [{ id: 'back', label: '목록으로', event: BACK_TO_LIST_EVENT }]
    : [];
  const value = valueOf(result);
  if (typeof value?.image === 'string')
    return surface('vm-artifact', { body: PICTURE_READ }, buttons);
  const artifact = artifactOf(value);
  if (!artifact) return surface('vm-artifact', { body: UNREADABLE }, buttons);
  const text = neutralize ? defused : (value: string) => value;
  const id = `vm-artifact-${artifact.id}`;
  const head = {
    title: text(artifact.title),
    meta: text(`리비전 ${artifact.revision} · 갱신 ${artifact.updatedAt}`),
  };
  const { body } = artifact;
  if (!body) return surface(id, { ...head, body: OPEN_IN_PRODUCT }, buttons);
  if ('markdown' in body) return surface(id, { ...head, body: text(body.markdown) }, buttons);
  const { total, rows, keepsLast } = body.table;
  const note =
    total === 0
      ? NO_ROWS
      : total > rows.length
      ? `전체 ${total}행 중 ${
          keepsLast ? `처음 ${rows.length - 1}행과 마지막 행` : `처음 ${rows.length}행`
        }입니다. 나머지는 ${OPEN_IN_PRODUCT}`
      : null;
  if (!body.chart)
    return surface(id, note ? { ...head, note } : head, buttons, {
      after: 'meta',
      table: body.table,
    });
  const kind = CHART_KIND[body.chart.chartType];
  // Only the MCP Apps page asks for the image; a renderer we do not control gets the type and values.
  // Past CHART_VALUES the bars are thinner than a pixel and the image only costs size.
  const values = body.chart.labels.length * body.chart.series.length;
  const drawn = chart && values <= CHART_VALUES;
  const image = drawn
    ? {
        chartUrl: `data:image/svg+xml,${encodeURIComponent(chartSvg(body.chart))}`,
        chartAlt: `${text(artifact.title)} ${kind}`,
      }
    : undefined;
  const skipped = chart && !drawn ? { metaChart: CHART_SKIPPED } : {};
  return surface(id, { ...head, ...skipped, kind, ...(note ? { note } : {}) }, buttons, {
    after: 'kind',
    table: body.table,
    image,
  });
}

/** The screen for one `vm_list_artifacts` result: each artifact's title over its kind and revision. */
export function artifactListScreen(
  result: unknown,
  { neutralize = false, open = false }: { neutralize?: boolean; open?: boolean } = {},
): A2uiMessage[] {
  const value = valueOf(result);
  const items = summariesOf(value);
  if (!items) return surface('vm-artifacts', { body: UNREADABLE });
  const text = neutralize ? defused : (value: string) => value;
  // One page: the rest is as many as `total` says.
  const total = typeof value?.total === 'number' ? value.total : items.length;
  const data: Record<string, string> = {
    title:
      total > items.length
        ? `아티팩트 ${total}개 중 ${items.length}개`
        : `아티팩트 ${items.length}개`,
  };
  if (items.length === 0) data.body = NO_ARTIFACTS;
  const buttons: Button[] = [];
  items.forEach((item, index) => {
    if (open)
      buttons.push({
        id: `open${index}`,
        label: '열기',
        event: OPEN_ARTIFACT_EVENT,
        context: { id: item.id },
        after: `meta${index}`,
      });
    data[`item${index}`] = text(item.title);
    data[`meta${index}`] = `${labelOf(item.kind)} · 리비전 ${item.revision} · 갱신 ${
      item.updatedAt
    }`;
  });
  return surface('vm-artifacts', data, buttons);
}

/**
 * The MCP Apps page's screen, picked by the result's shape. A list gets an «열기» button per item; an
 * artifact opened from that list gets «목록으로». The server's A2UI branch uses neither: a renderer
 * we do not control would send these events to a tool this server does not have.
 */
export function screenOf(
  result: unknown,
  { back = false, open = true }: { back?: boolean; open?: boolean } = {},
): A2uiMessage[] {
  return isArtifactList(result)
    ? artifactListScreen(result, { open })
    : artifactScreen(result, { back, chart: true });
}

/** Whether a tool result is a well-formed `vm_list_artifacts` result. */
export function isArtifactList(result: unknown): boolean {
  return summariesOf(valueOf(result)) !== null;
}
