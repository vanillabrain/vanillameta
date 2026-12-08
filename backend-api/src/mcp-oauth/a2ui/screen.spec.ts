import { artifactScreen, BASIC_CATALOG_ID } from './screen';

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
