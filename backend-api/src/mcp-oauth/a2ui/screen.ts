// No imports: the server and the MCP Apps page (mcp-view) both build screens from this file.

export const BASIC_CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json';

export type A2uiMessage = Record<string, unknown>;

type Artifact = {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  /** The markdown of a document. Other kinds are only opened in VanillaMeta. */
  markdown: string | null;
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
  if (summary.kind !== 'document') return { ...base, markdown: null };
  const markdown = (value.content as { markdown?: unknown } | undefined)?.markdown;
  return typeof markdown === 'string' ? { ...base, markdown } : null;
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
): A2uiMessage[] {
  const texts = Object.keys(data).map(name => ({
    id: name,
    component: 'Text',
    text: { '@path': `/${name}` },
    ...(name.startsWith('meta') ? { variant: 'caption' } : {}),
  }));
  const children = Object.keys(data).flatMap(name => [
    name,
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
  const components = [...texts, ...controls];
  return [
    { version: '1.0', deleteSurface: { surfaceId } },
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: BASIC_CATALOG_ID,
        dataModel: data,
        components: [{ id: 'root', component: 'Column', children }, ...components],
      },
    },
  ];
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
  return surface(
    `vm-artifact-${artifact.id}`,
    {
      title: text(artifact.title),
      meta: text(`리비전 ${artifact.revision} · 갱신 ${artifact.updatedAt}`),
      body: artifact.markdown === null ? OPEN_IN_PRODUCT : text(artifact.markdown),
    },
    buttons,
  );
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
