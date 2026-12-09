import {
  artifactListScreen,
  artifactScreen,
  BACK_TO_LIST_EVENT,
  BASIC_CATALOG_ID,
  isArtifactList,
  OPEN_ARTIFACT_EVENT,
  screenOf,
} from './screen';

const ID = '3f2b8a52-6c1e-4a57-9d3a-1f0c6f6a9b10';
const result = (artifact: Record<string, unknown>) => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        id: ID,
        title: 'Q3 note',
        revision: 2,
        updatedAt: '2026-12-08T10:00:00.000Z',
        ...artifact,
      }),
    },
  ],
});
const document = (markdown: string, extra: Record<string, unknown> = {}) =>
  result({ kind: 'document', content: { markdown }, ...extra });

const surfaceOf = (messages: any[]) => messages.find(m => m.createSurface).createSurface;

describe('artifact screen', () => {
  it('replaces the surface of that artifact, so reading it again does not fail', () => {
    const messages = artifactScreen(document('# Hello')) as any[];

    expect(messages).toEqual([
      { version: '1.0', deleteSurface: { surfaceId: `vm-artifact-${ID}` } },
      {
        version: '1.0',
        createSurface: expect.objectContaining({
          surfaceId: `vm-artifact-${ID}`,
          catalogId: BASIC_CATALOG_ID,
        }),
      },
    ]);
  });

  it('shows a document with its title, revision and body', () => {
    const surface = surfaceOf(artifactScreen(document('# Hello')));

    expect(surface.dataModel).toEqual({
      title: 'Q3 note',
      meta: '리비전 2 · 갱신 2026-12-08T10:00:00.000Z',
      body: '# Hello',
    });
    expect(surface.components).toEqual([
      { id: 'root', component: 'Column', children: ['title', 'meta', 'body'] },
      { id: 'title', component: 'Text', text: { '@path': '/title' } },
      { id: 'meta', component: 'Text', text: { '@path': '/meta' }, variant: 'caption' },
      { id: 'body', component: 'Text', text: { '@path': '/body' } },
    ]);
  });

  it.each([
    ['html', { html: '<h1>SECRET-MARKUP</h1>' }],
    ['sheet', { columns: ['SECRET-MARKUP'], rows: [] }],
    ['chart', { chartType: 'bar', labels: ['SECRET-MARKUP'], series: [] }],
  ])('sends none of the content of a %s artifact, only where to open it', (kind, content) => {
    const messages = artifactScreen(result({ kind, content }));

    expect(JSON.stringify(messages)).not.toContain('SECRET-MARKUP');
    expect(surfaceOf(messages).dataModel.body).toBe('VanillaMeta에서 열어 보세요.');
  });

  it.each([
    ['a failed call', { isError: true, content: [{ type: 'text', text: 'nope' }] }],
    ['text that is not JSON', { content: [{ type: 'text', text: 'not json' }] }],
    ['no content', {}],
    ['a result that is not an artifact', { content: [{ type: 'text', text: '{"items":[]}' }] }],
    ['a document without markdown', result({ kind: 'document', content: {} })],
  ])('shows one fixed message for %s', (_name, value) => {
    const messages = artifactScreen(value);

    expect(surfaceOf(messages).dataModel).toEqual({ body: '결과를 표시할 수 없습니다.' });
  });

  it('leaves the text as written unless asked to defuse it', () => {
    const markdown = '![a](https://x.test/a.png) <img src=x> `List<T>`';

    expect(surfaceOf(artifactScreen(document(markdown))).dataModel.body).toBe(markdown);
  });

  it.each([
    '![a](https://x.test/a.png)',
    '![a][r]\n\n[r]: https://x.test/a.png',
    '![r]\n\n[r]: https://x.test/a.png',
    '[a](https://x.test)',
    '<img src="https://x.test/a.png">',
    '<https://x.test>',
  ])('defuses %j for a renderer we do not control', attack => {
    const surface = surfaceOf(
      artifactScreen(document(attack, { title: attack }), { neutralize: true }),
    );

    for (const value of [surface.dataModel.title, surface.dataModel.body]) {
      expect(value).not.toMatch(/!\[|\][([:]|<(?!​)/);
      expect(value.replace(/​/g, '')).toBe(attack);
    }
  });
});

const listing = (items: unknown[]) => ({
  content: [{ type: 'text', text: JSON.stringify({ items }) }],
});
const item = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  title: 'Q3 note',
  kind: 'sheet',
  revision: 3,
  updatedAt: '2026-12-08T10:00:00.000Z',
  ...extra,
});

describe('artifact list screen', () => {
  it('shows each artifact title over its kind, revision and update time', () => {
    const surface = surfaceOf(
      artifactListScreen(listing([item(), item({ title: 'B', kind: 'document' })])),
    );

    expect(surface.surfaceId).toBe('vm-artifacts');
    expect(surface.dataModel).toEqual({
      title: '최근 아티팩트 2개',
      item0: 'Q3 note',
      meta0: '시트 · 리비전 3 · 갱신 2026-12-08T10:00:00.000Z',
      item1: 'B',
      meta1: '문서 · 리비전 3 · 갱신 2026-12-08T10:00:00.000Z',
    });
    expect(surface.components[0].children).toEqual(['title', 'item0', 'meta0', 'item1', 'meta1']);
    expect(surface.components.find((c: any) => c.id === 'meta1').variant).toBe('caption');
    expect(surface.components.find((c: any) => c.id === 'item1').variant).toBeUndefined();
  });

  it('says so when there are no artifacts', () => {
    expect(surfaceOf(artifactListScreen(listing([]))).dataModel).toEqual({
      title: '최근 아티팩트 0개',
      body: '아직 아티팩트가 없습니다.',
    });
  });

  it('defuses titles only when asked', () => {
    const result = listing([item({ title: '![x](https://x.test/a.png)<b>' })]);

    expect(surfaceOf(artifactListScreen(result)).dataModel.item0).toBe(
      '![x](https://x.test/a.png)<b>',
    );
    expect(surfaceOf(artifactListScreen(result, { neutralize: true })).dataModel.item0).toBe(
      '!\u200b[x]\u200b(https://x.test/a.png)<\u200bb>',
    );
  });

  it.each([
    ['a failed call', { isError: true, content: [{ type: 'text', text: 'nope' }] }],
    ['an item of unknown kind', listing([item({ kind: 'video' })])],
    ['an item whose kind is an Object.prototype key', listing([item({ kind: 'toString' })])],
    ['an item without a revision', listing([item({ revision: undefined })])],
    ['no items array', { content: [{ type: 'text', text: '{}' }] }],
  ])('shows the fixed unreadable text for %s', (_name, result) => {
    expect(surfaceOf(artifactListScreen(result)).dataModel).toEqual({
      body: '결과를 표시할 수 없습니다.',
    });
  });
});

describe('screen chosen by result shape', () => {
  it('draws a list result as the list and anything else as one artifact', () => {
    expect(surfaceOf(screenOf(listing([item()]))).surfaceId).toBe('vm-artifacts');
    expect(surfaceOf(screenOf(document('# Hi'))).surfaceId).toBe(`vm-artifact-${ID}`);
    expect(surfaceOf(screenOf({ isError: true, content: [] })).surfaceId).toBe('vm-artifact');
  });
});

describe('artifact screen kind check', () => {
  it('treats an Object.prototype key as an unknown kind', () => {
    expect(surfaceOf(artifactScreen(result({ kind: 'constructor' }))).dataModel).toEqual({
      body: '결과를 표시할 수 없습니다.',
    });
  });
});

describe('buttons on the MCP Apps page', () => {
  const component = (surface: any, id: string) => surface.components.find((c: any) => c.id === id);

  it('gives the server list no buttons', () => {
    const json = JSON.stringify(artifactListScreen(listing([item()]), { neutralize: true }));

    expect(json).not.toContain('Button');
    expect(json).not.toContain(OPEN_ARTIFACT_EVENT);
  });

  it('puts an «열기» button after each item that names that artifact', () => {
    const other = '9a1c2b3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
    const surface = surfaceOf(screenOf(listing([item(), item({ id: other, title: 'B' })])));

    expect(surface.components[0].children).toEqual([
      'title',
      'item0',
      'meta0',
      'open0',
      'item1',
      'meta1',
      'open1',
    ]);
    expect(component(surface, 'open1')).toEqual({
      id: 'open1',
      component: 'Button',
      child: 'open1Label',
      variant: 'borderless',
      action: { event: { name: OPEN_ARTIFACT_EVENT, context: { id: other } } },
    });
    expect(component(surface, 'open1Label')).toEqual({
      id: 'open1Label',
      component: 'Text',
      text: '열기',
    });
  });

  it('adds «목록으로» last only when the artifact was opened from a list', () => {
    expect(JSON.stringify(screenOf(document('# Hi')))).not.toContain('Button');

    const surface = surfaceOf(screenOf(document('# Hi'), { back: true }));
    expect(surface.components[0].children).toEqual(['title', 'meta', 'body', 'back']);
    expect(component(surface, 'back').action).toEqual({
      event: { name: BACK_TO_LIST_EVENT, context: {} },
    });
  });

  it('keeps «목록으로» on the unreadable screen, so a failed open can go back', () => {
    const surface = surfaceOf(screenOf({ isError: true, content: [] }, { back: true }));

    expect(surface.dataModel).toEqual({ body: '결과를 표시할 수 없습니다.' });
    expect(surface.components[0].children).toEqual(['body', 'back']);
  });

  it('tells a list from anything else', () => {
    expect(isArtifactList(listing([]))).toBe(true);
    expect(isArtifactList(document('# Hi'))).toBe(false);
    expect(isArtifactList(listing([item({ kind: 'video' })]))).toBe(false);
  });
});

describe('the page without host tool calls', () => {
  it('draws the list with no «열기» when told it cannot open', () => {
    const json = JSON.stringify(screenOf(listing([item()]), { open: false }));

    expect(json).not.toContain('Button');
    expect(json).toContain('Q3 note');
  });
});
