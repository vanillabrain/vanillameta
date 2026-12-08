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

function artifactOf(result: unknown): Artifact | null {
  try {
    const { isError, content } = result as {
      isError?: boolean;
      content: { type: string; text: string }[];
    };
    if (isError || content[0].type !== 'text') return null;
    const value = JSON.parse(content[0].text);
    const { id, title, kind, revision, updatedAt } = value;
    if (typeof id !== 'string' || typeof title !== 'string') return null;
    if (typeof revision !== 'number' || typeof updatedAt !== 'string') return null;
    const base = { id, title, revision, updatedAt };
    if (kind === 'html' || kind === 'sheet' || kind === 'chart') return { ...base, markdown: null };
    const markdown = value.content.markdown;
    return kind === 'document' && typeof markdown === 'string' ? { ...base, markdown } : null;
  } catch {
    return null;
  }
}

/**
 * Splits image, link, reference-definition and HTML syntax with a zero-width space, for a markdown
 * renderer we do not control. It does not stop a renderer from linking a bare address.
 */
function defused(value: string) {
  return value.replace(/!(?=\[)|\](?=[([:])|</g, mark => `${mark}​`);
}

/** `createSurface` alone fails on a surface that already exists, so the old one is deleted first. */
function surface(surfaceId: string, data: Record<string, string>): A2uiMessage[] {
  const components = Object.keys(data).map(name => ({
    id: name,
    component: 'Text',
    text: { '@path': `/${name}` },
    ...(name === 'meta' ? { variant: 'caption' } : {}),
  }));
  return [
    { version: '1.0', deleteSurface: { surfaceId } },
    {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: BASIC_CATALOG_ID,
        dataModel: data,
        components: [
          { id: 'root', component: 'Column', children: Object.keys(data) },
          ...components,
        ],
      },
    },
  ];
}

/** The screen for one `vm_get_artifact` result. Its text only ever travels in the data model. */
export function artifactScreen(
  result: unknown,
  { neutralize = false }: { neutralize?: boolean } = {},
): A2uiMessage[] {
  const artifact = artifactOf(result);
  if (!artifact) return surface('vm-artifact', { body: UNREADABLE });
  const text = neutralize ? defused : (value: string) => value;
  return surface(`vm-artifact-${artifact.id}`, {
    title: text(artifact.title),
    meta: text(`리비전 ${artifact.revision} · 갱신 ${artifact.updatedAt}`),
    body: artifact.markdown === null ? OPEN_IN_PRODUCT : text(artifact.markdown),
  });
}
