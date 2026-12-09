// No imports: the server and the MCP Apps page (mcp-view) both build screens from this file.

export const BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

export type A2uiMessage = Record<string, unknown>;

/** A sheet's header and cell text, ready for a markdown Text, and its full row count. */
type Table = { columns: string[]; rows: string[][]; total: number };

type Artifact = {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  /** A document's markdown, a sheet's table, or null for kinds only opened in VanillaMeta. */
  body: { markdown: string } | { table: Table } | null;
};

const OPEN_IN_PRODUCT = 'VanillaMeta에서 열어 보세요.';
const UNREADABLE = '결과를 표시할 수 없습니다.';

type Summary = { id: string; title: string; kind: Kind; revision: number; updatedAt: string };
type Kind = 'document' | 'html' | 'sheet' | 'chart';

const KIND_LABEL: Record<Kind, string> = {
  document: '문서',
  html: 'HTML',
  sheet: '시트',
  chart: '차트',
};
const NO_ARTIFACTS = '아직 아티팩트가 없습니다.';
/**
 * A sheet can hold 40 columns of 1,000 rows. The screen shows at most 50 rows and 400 cells, each cell
 * cut to 100 characters with control characters replaced, so the largest sheet stays under the 256 KB result limit (see screen.spec.ts).
 */
const SHEET_ROWS = 50;
const SHEET_CELLS = 400;
const CELL_CHARACTERS = 100;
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
  const known = typeof kind === 'string' && Object.prototype.hasOwnProperty.call(KIND_LABEL, kind);
  if (!known) return null;
  return { id, title, kind: kind as Kind, revision, updatedAt };
}

function artifactOf(value: Record<string, unknown> | null): Artifact | null {
  const summary = summaryOf(value);
  if (!summary || !value) return null;
  const { id, title, revision, updatedAt } = summary;
  const base = { id, title, revision, updatedAt };
  if (summary.kind === 'sheet') {
    const table = tableOf(value.content);
    return table ? { ...base, body: { table } } : null;
  }
  if (summary.kind !== 'document') return { ...base, body: null };
  const markdown = (value.content as { markdown?: unknown } | undefined)?.markdown;
  return typeof markdown === 'string' ? { ...base, body: { markdown } } : null;
}

/** A sheet's content as text cells, written as VanillaMeta's sheet view writes them. */
function tableOf(content: unknown): Table | null {
  const { columns, rows } = (content ?? {}) as Record<string, unknown>;
  if (!Array.isArray(columns) || columns.length === 0) return null;
  if (!columns.every(column => typeof column === 'string')) return null;
  if (!Array.isArray(rows)) return null;
  const limit = Math.max(1, Math.min(SHEET_ROWS, Math.floor(SHEET_CELLS / columns.length)));
  // JSON writes a control character other than tab, newline and return, or a lone surrogate, as six
  // bytes; both become U+FFFD, the second after the cut so that it cannot split a pair.
  const short = (value: string) => {
    const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '\ufffd');
    const cut = clean.length > CELL_CHARACTERS ? `${clean.slice(0, CELL_CHARACTERS)}…` : clean;
    // A pair is kept and anything else in the surrogate range replaced, without a lookbehind,
    // which Safari before 16.4 cannot parse.
    return cut.replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, unit =>
      unit.length === 2 ? unit : '\ufffd',
    );
  };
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
    if (shown.length < limit) shown.push(texts as string[]);
  }
  return {
    columns: columns.map(column => literal(short(column))),
    rows: shown,
    total: rows.length,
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
  table?: { after: string; table: Table },
): A2uiMessage[] {
  const grid = table ? gridOf(table.table) : null;
  const texts = Object.keys(data).map(name => ({
    id: name,
    component: 'Text',
    text: { '@path': `/${name}` },
    ...(name.startsWith('meta') || name === 'note' ? { variant: 'caption' } : {}),
  }));
  const children = Object.keys(data).flatMap(name => [
    name,
    ...(table?.after === name ? ['table'] : []),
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
  const components = [...texts, ...(grid?.components ?? []), ...controls];
  return [
    { version: '1.0', deleteSurface: { surfaceId } },
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: BASIC_CATALOG_ID,
        dataModel: { ...data, ...grid?.data },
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
  { neutralize = false, back = false }: { neutralize?: boolean; back?: boolean } = {},
): A2uiMessage[] {
  const buttons: Button[] = back
    ? [{ id: 'back', label: '목록으로', event: BACK_TO_LIST_EVENT }]
    : [];
  const artifact = artifactOf(valueOf(result));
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
  const { total, rows } = body.table;
  const note =
    total === 0
      ? NO_ROWS
      : total > rows.length
      ? `전체 ${total}행 중 처음 ${rows.length}행입니다. 나머지는 ${OPEN_IN_PRODUCT}`
      : null;
  return surface(id, note ? { ...head, note } : head, buttons, {
    after: 'meta',
    table: body.table,
  });
}

/** The screen for one `vm_list_artifacts` result: each artifact's title over its kind and revision. */
export function artifactListScreen(
  result: unknown,
  { neutralize = false, open = false }: { neutralize?: boolean; open?: boolean } = {},
): A2uiMessage[] {
  const items = summariesOf(valueOf(result));
  if (!items) return surface('vm-artifacts', { body: UNREADABLE });
  const text = neutralize ? defused : (value: string) => value;
  // The service returns at most the 50 most recently updated, so the count is not a total.
  const data: Record<string, string> = { title: `최근 아티팩트 ${items.length}개` };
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
    data[`meta${index}`] = `${KIND_LABEL[item.kind]} · 리비전 ${item.revision} · 갱신 ${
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
    : artifactScreen(result, { back });
}

/** Whether a tool result is a well-formed `vm_list_artifacts` result. */
export function isArtifactList(result: unknown): boolean {
  return summariesOf(valueOf(result)) !== null;
}
