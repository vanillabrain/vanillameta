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

  it.each([['html', { html: '<h1>SECRET-MARKUP</h1>' }]])(
    'sends none of the content of a %s artifact, only where to open it',
    (kind, content) => {
      const messages = artifactScreen(result({ kind, content }));

      expect(JSON.stringify(messages)).not.toContain('SECRET-MARKUP');
      expect(surfaceOf(messages).dataModel.body).toBe('VanillaMeta에서 열어 보세요.');
    },
  );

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

  it('does not call a picture that the AI read a failure', () => {
    const messages = artifactScreen({
      content: [
        { type: 'text', text: '{"image":"vm-image:0123456789abcdef"}' },
        { type: 'image', data: 'AAAA', mimeType: 'image/webp' },
      ],
    });

    expect(surfaceOf(messages).dataModel.body).toContain('그림을 읽었습니다');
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

describe('a design', () => {
  const board = (name: string) => ({ id: 'b1', name, width: 1080, height: 1350 });
  const bodyOf = (extra: Record<string, unknown>) =>
    surfaceOf(artifactScreen(result({ kind: 'design', content: { html: '<b>x</b>' }, ...extra })))
      .dataModel.body;

  it('lists the names and sizes of its boards as they are written', () => {
    expect(bodyOf({ boards: [board('A안'), board('# [b](x)\n- c')] })).toBe(
      '- A안 1080 × 1350\n- \\# \\[b\\]\\(x\\) \\- c 1080 × 1350\n\nVanillaMeta에서 열어 보세요.',
    );
  });

  it('only points to the product when an older server sends no list', () => {
    expect(bodyOf({})).toBe('VanillaMeta에서 열어 보세요.');
  });
});

describe('artifact list screen', () => {
  it('shows each artifact title over its kind, revision and update time', () => {
    const surface = surfaceOf(
      artifactListScreen(listing([item(), item({ title: 'B', kind: 'document' })])),
    );

    expect(surface.surfaceId).toBe('vm-artifacts');
    expect(surface.dataModel).toEqual({
      title: '아티팩트 2개',
      item0: 'Q3 note',
      meta0: '시트 · 리비전 3 · 갱신 2026-12-08T10:00:00.000Z',
      item1: 'B',
      meta1: '문서 · 리비전 3 · 갱신 2026-12-08T10:00:00.000Z',
    });
    expect(surface.components[0].children).toEqual(['title', 'item0', 'meta0', 'item1', 'meta1']);
    expect(surface.components.find((c: any) => c.id === 'meta1').variant).toBe('caption');
    expect(surface.components.find((c: any) => c.id === 'item1').variant).toBeUndefined();
  });

  it('says how many there are when it shows only some', () => {
    const page = { items: [item()], total: 60, nextOffset: 50 };
    const result = { content: [{ type: 'text', text: JSON.stringify(page) }] };
    expect(surfaceOf(artifactListScreen(result)).dataModel.title).toBe('아티팩트 60개 중 1개');
  });

  it('says so when there are no artifacts', () => {
    expect(surfaceOf(artifactListScreen(listing([]))).dataModel).toEqual({
      title: '아티팩트 0개',
      body: '보여 줄 아티팩트가 없습니다.',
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
    ['an item without a kind', listing([item({ kind: undefined })])],
    ['an item without a revision', listing([item({ revision: undefined })])],
    ['no items array', { content: [{ type: 'text', text: '{}' }] }],
  ])('shows the fixed unreadable text for %s', (_name, result) => {
    expect(surfaceOf(artifactListScreen(result)).dataModel).toEqual({
      body: '결과를 표시할 수 없습니다.',
    });
  });
});

describe('a kind that came after the page was built', () => {
  it.each(['video', 'toString'])('keeps the list and says that it does not know %s', kind => {
    const list = surfaceOf(artifactListScreen(listing([item(), item({ title: 'B', kind })])));
    expect(list.dataModel).toMatchObject({
      title: '아티팩트 2개',
      item0: 'Q3 note',
      item1: 'B',
      meta1: '모르는 종류 · 리비전 3 · 갱신 2026-12-08T10:00:00.000Z',
    });
  });

  it.each(['video', 'constructor'])('sends the person to the product for %s', kind => {
    expect(surfaceOf(artifactScreen(result({ kind }))).dataModel.body).toBe(
      'VanillaMeta에서 열어 보세요.',
    );
  });
});

describe('screen chosen by result shape', () => {
  it('draws a list result as the list and anything else as one artifact', () => {
    expect(surfaceOf(screenOf(listing([item()]))).surfaceId).toBe('vm-artifacts');
    expect(surfaceOf(screenOf(document('# Hi'))).surfaceId).toBe(`vm-artifact-${ID}`);
    expect(surfaceOf(screenOf({ isError: true, content: [] })).surfaceId).toBe('vm-artifact');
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
    expect(isArtifactList(listing([item({ kind: 'video' })]))).toBe(true);
  });
});

describe('the page without host tool calls', () => {
  it('draws the list with no «열기» when told it cannot open', () => {
    const json = JSON.stringify(screenOf(listing([item()]), { open: false }));

    expect(json).not.toContain('Button');
    expect(json).toContain('Q3 note');
  });
});

describe('sheet as a table', () => {
  const sheet = (columns: unknown, rows: unknown) =>
    result({ kind: 'sheet', content: { columns, rows } });
  const cellsOf = (surface: any) =>
    surface.components
      .filter((c: any) => c.component === 'Row')
      .map((row: any) => row.children.map((id: string) => surface.dataModel[id]));

  it('draws the header and each row in order, under the title and revision', () => {
    const surface = surfaceOf(
      artifactScreen(
        sheet(
          ['이름', '값'],
          [
            ['a', 1],
            ['b', 2],
          ],
        ),
      ),
    );

    expect(surface.components[0]).toEqual({
      id: 'root',
      component: 'Column',
      children: ['title', 'meta', 'table'],
    });
    expect(surface.components).toContainEqual({
      id: 'table',
      component: 'Column',
      children: ['thead', 'tr0', 'tr1'],
    });
    expect(cellsOf(surface)).toEqual([
      ['**이름**', '**값**'],
      ['a', '1'],
      ['b', '2'],
    ]);
  });

  it('gives every cell the same width so columns line up', () => {
    const surface = surfaceOf(artifactScreen(sheet(['x', 'y'], [['1', '2']])));
    const cells = surface.components.filter(
      (c: any) => /^t[hd]/.test(c.id) && c.component === 'Text',
    );

    expect(cells).toHaveLength(4);
    cells.forEach((cell: any) => expect(cell.weight).toBe(1));
  });

  it('writes cells the way VanillaMeta shows them: null empty, others as text', () => {
    const surface = surfaceOf(
      artifactScreen(sheet(['a', 'b', 'c', 'd'], [[null, true, false, 1.5]])),
    );

    expect(cellsOf(surface)[1]).toEqual(['', 'true', 'false', '1.5']);
  });

  it.each([
    ['#1'],
    ['- 3'],
    ['1. a'],
    ['*'],
    ['a|b'],
    ['![x](https://e.example/p.png)'],
    ['<b>x</b>'],
    ['`code`'],
    ['    indented'],
    ['a_b_c'],
  ])('escapes %j so a markdown renderer shows it as written', value => {
    const cell = cellsOf(surfaceOf(artifactScreen(sheet(['c'], [[value]]))))[1][0];

    expect(cell.replace(/\\[!-/:-@[-`{-~]/g, '')).not.toMatch(/[!-/:-@[-`{-~]/);
    expect(cell.replace(/\\(.)/g, '$1').replace(/\u00a0/g, ' ')).toBe(value);
  });

  it('shows the first 50 rows and says how many there are', () => {
    const rows = Array.from({ length: 51 }, (_, index) => [String(index)]);
    const surface = surfaceOf(artifactScreen(sheet(['n'], rows)));

    expect(cellsOf(surface)).toHaveLength(51);
    expect(cellsOf(surface)[50]).toEqual(['49']);
    expect(surface.dataModel.note).toBe(
      '전체 51행 중 처음 50행입니다. 나머지는 VanillaMeta에서 열어 보세요.',
    );
    expect(surface.components[0].children).toEqual(['title', 'meta', 'table', 'note']);
  });

  it('draws what formulas come to, and keeps the row of totals when it cuts', () => {
    const rows: unknown[][] = Array.from({ length: 60 }, (_, index) => [index, '=1/0']);
    rows.push(['합계', '=SUM(A2:A61)']);
    const result = sheet(['n', 'x'], rows);
    const value = JSON.parse(result.content[0].text);
    result.content[0].text = JSON.stringify({ ...value, values: { B2: '#DIV/0!', B62: 1770 } });
    const surface = surfaceOf(artifactScreen(result));

    const cells = cellsOf(surface);
    expect(cells).toHaveLength(51);
    expect([cells[1][1], cells[2][1], cells[50]]).toEqual([
      '\\#DIV\\/0\\!',
      '\\(VanillaMeta에서 확인\\)',
      ['합계', '1770'],
    ]);
    expect(surface.dataModel.note).toContain('처음 49행과 마지막 행');
  });

  it('draws fewer rows for a wide sheet, so the screen stays small', () => {
    const columns = Array.from({ length: 40 }, (_, index) => `c${index}`);
    const rows = Array.from({ length: 60 }, () => columns.map(() => 'x'));
    const surface = surfaceOf(artifactScreen(sheet(columns, rows)));

    expect(cellsOf(surface)).toHaveLength(11);
    expect(surface.dataModel.note).toBe(
      '전체 60행 중 처음 10행입니다. 나머지는 VanillaMeta에서 열어 보세요.',
    );
  });

  it('bolds a header only when emphasis can close, so no asterisks show', () => {
    const surface = surfaceOf(
      artifactScreen(sheet(['Name ', ' 값', '이름', ''], [['a', 'b', 'c', 'd']])),
    );

    expect(cellsOf(surface)[0]).toEqual(['Name ', '\u00a0값', '**이름**', '']);
  });

  it('replaces control characters, which JSON writes as six bytes each', () => {
    const surface = surfaceOf(artifactScreen(sheet(['a\u0001b'], [['x\u0000y\tz\nw\u001f']])));

    expect(cellsOf(surface)).toEqual([['**a\ufffdb**'], ['x\ufffdy\tz\nw\ufffd']]);
  });

  it('replaces lone surrogates, including one left by the cut, and keeps whole pairs', () => {
    const cells = cellsOf(
      surfaceOf(artifactScreen(sheet(['a', 'b'], [['x\ud800y\udc00😀', `${'가'.repeat(99)}😀`]]))),
    )[1];

    expect(cells).toEqual(['x\ufffdy\ufffd😀', `${'가'.repeat(99)}\ufffd…`]);
  });

  it('shortens a long cell to 100 characters', () => {
    const cell = cellsOf(surfaceOf(artifactScreen(sheet(['c'], [['가'.repeat(150)]]))))[1][0];

    expect(cell).toBe(`${'가'.repeat(100)}…`);
  });

  it.each([
    ['backslashes', '\\'],
    ['lone surrogates', '\ud800'],
    ['control characters', '\u0001'],
  ])(
    'keeps the largest sheet the service accepts of %s under the 256 KB result limit',
    (_name, mark) => {
      const long = mark.repeat(200);
      const columns = Array.from({ length: 40 }, (_, index) => `${index}${long}`.slice(0, 200));
      const rows = Array.from({ length: 1000 }, () => columns.map(() => long));
      const messages = artifactScreen(sheet(columns, rows), { neutralize: true });

      expect(
        Buffer.byteLength(JSON.stringify({ mimeType: 'application/a2ui+json', messages })),
      ).toBeLessThan(256 * 1024);
    },
  );

  it('says so when the sheet has no rows', () => {
    const surface = surfaceOf(artifactScreen(sheet(['n'], [])));

    expect(cellsOf(surface)).toEqual([['**n**']]);
    expect(surface.dataModel.note).toBe('행이 없습니다.');
  });

  it.each([
    ['no columns', [], []],
    ['a column that is not text', [1], []],
    ['a row of the wrong length', ['a', 'b'], [['1']]],
    ['a cell that is an object', ['a'], [[{}]]],
    ['rows that are not a list', ['a'], 'x'],
  ])('shows the fixed message for a sheet with %s', (_name, columns, rows) => {
    expect(surfaceOf(artifactScreen(sheet(columns, rows))).dataModel).toEqual({
      body: '결과를 표시할 수 없습니다.',
    });
  });

  it('keeps «목록으로» last', () => {
    const surface = surfaceOf(artifactScreen(sheet(['a'], [['1']]), { back: true }));

    expect(surface.components[0].children).toEqual(['title', 'meta', 'table', 'back']);
  });
});

describe('chart', () => {
  const chart = (content: Record<string, unknown>) => result({ kind: 'chart', content });
  const sales = {
    chartType: 'bar',
    labels: ['1월', '2월'],
    series: [{ name: '매출', data: [3, -5.5] }],
  };
  const rowsOf = (surface: any) =>
    surface.components
      .filter((c: any) => c.component === 'Row')
      .map((row: any) => row.children.map((id: string) => surface.dataModel[id]));
  const svgOf = (surface: any) => {
    return decodeURIComponent(surface.dataModel.chartUrl.slice('data:image/svg+xml,'.length));
  };

  it('shows the chart type and its values as a table, as VanillaMeta does under the chart', () => {
    const surface = surfaceOf(artifactScreen(chart(sales)));

    expect(surface.dataModel.kind).toBe('막대 차트');
    expect(surface.components[0].children).toEqual(['title', 'meta', 'kind', 'table']);
    expect(rowsOf(surface)).toEqual([
      ['**구분**', '**매출**'],
      ['1월', '3'],
      ['2월', '-5.5'],
    ]);
  });

  it('names a line chart', () => {
    const surface = surfaceOf(artifactScreen(chart({ ...sales, chartType: 'line' })));

    expect(surface.dataModel.kind).toBe('선 차트');
  });

  it('sends no image unless the page asks for one', () => {
    expect(JSON.stringify(artifactScreen(chart(sales), { neutralize: true }))).not.toContain(
      'Image',
    );
  });

  it('draws a pie with one slice per value and its share, and a whole circle for a single value', () => {
    const pie = (labels: string[], data: number[]) =>
      svgOf(
        surfaceOf(
          artifactScreen(chart({ chartType: 'pie', labels, series: [{ name: 's', data }] }), {
            chart: true,
          }),
        ),
      );

    const drawn = pie(['서울', '<부산>', '없음'], [3, 1, 0]);
    expect(drawn.match(/<path /g)).toHaveLength(2);
    expect(drawn).toContain('서울 75%');
    expect(drawn).toContain('&lt;부산&gt; 25%');
    // Three quarters is the long way round; it ends at nine o'clock.
    expect(drawn).toContain('M170 160L170 30A130 130 0 1 1 40 160Z');
    expect(pie(['서울'], [5])).toContain('<circle cx="170"');
    expect(pie(['a', 'b'], [1.7e308, 1.7e308])).toContain('a 50%');
  });

  it('fills an area chart down to zero', () => {
    const area = { chartType: 'area', labels: ['a', 'b'], series: [{ name: 's', data: [1, 2] }] };
    const surface = surfaceOf(artifactScreen(chart(area), { chart: true }));

    expect(surface.dataModel.kind).toBe('영역 차트');
    expect(svgOf(surface).match(/<polygon /g)).toHaveLength(1);
  });

  it('draws the page an SVG image between the chart type and the table', () => {
    const surface = surfaceOf(artifactScreen(chart(sales), { chart: true }));
    const image = surface.components.find((c: any) => c.component === 'Image');

    expect(surface.components[0].children).toEqual(['title', 'meta', 'kind', 'chart', 'table']);
    expect(image).toMatchObject({ id: 'chart', fit: 'contain' });
    expect(svgOf(surface)).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  });

  it('draws one bar per value and one line per series', () => {
    const two = { ...sales, series: [...sales.series, { name: '비용', data: [1, 2] }] };

    expect(
      svgOf(surfaceOf(artifactScreen(chart(two), { chart: true }))).match(/<rect /g),
    ).toHaveLength(4 + 2);
    expect(
      svgOf(surfaceOf(artifactScreen(chart({ ...two, chartType: 'line' }), { chart: true }))).match(
        /<polyline /g,
      ),
    ).toHaveLength(2);
  });

  it('writes labels and names into the SVG as text, never markup', () => {
    const svg = svgOf(
      surfaceOf(
        artifactScreen(
          chart({
            chartType: 'bar',
            labels: ['<b>"&\''],
            series: [{ name: '</svg><a>', data: [1] }],
          }),
          { chart: true },
        ),
      ),
    );

    expect(svg).not.toMatch(/<script|<a>|<\/svg><|<image|href|style=|on[a-z]+=/i);
    expect(svg).toContain('&lt;b&gt;&quot;&amp;&#39;');
    expect(svg).toContain('&lt;/svg&gt;&lt;a&gt;');
  });

  it.each([
    ['an unknown chart type', { ...sales, chartType: 'radar' }],
    ['a type named like an object method', { ...sales, chartType: 'toString' }],
    [
      'a pie of two series',
      {
        chartType: 'pie',
        labels: ['a'],
        series: [
          { name: 's', data: [1] },
          { name: 't', data: [1] },
        ],
      },
    ],
    [
      'a pie with a negative value',
      { chartType: 'pie', labels: ['a', 'b'], series: [{ name: 's', data: [2, -1] }] },
    ],
    ['an empty pie', { chartType: 'pie', labels: ['a'], series: [{ name: 's', data: [0] }] }],
    ['no labels', { ...sales, labels: [] }],
    ['a label that is not text', { ...sales, labels: [1, 2] }],
    ['no series', { ...sales, series: [] }],
    ['a series of the wrong length', { ...sales, series: [{ name: 'a', data: [1] }] }],
    ['a value that is not a finite number', { ...sales, series: [{ name: 'a', data: [1, null] }] }],
    ['a series without a name', { ...sales, series: [{ data: [1, 2] }] }],
  ])('shows the fixed message for a chart with %s', (_name, content) => {
    expect(surfaceOf(artifactScreen(chart(content), { chart: true })).dataModel).toEqual({
      body: '결과를 표시할 수 없습니다.',
    });
  });

  it('keeps the largest chart the service accepts under the 256 KB result limit', () => {
    const labels = Array.from({ length: 1000 }, () => '\\'.repeat(200));
    const series = Array.from({ length: 8 }, () => ({
      name: '\\'.repeat(100),
      data: labels.map(() => -1.2345678901234e-300),
    }));
    const messages = artifactScreen(chart({ chartType: 'bar', labels, series }), {
      neutralize: true,
    });
    const surface = surfaceOf(messages);

    expect(rowsOf(surface)).toHaveLength(1 + 44);
    expect(surface.dataModel.note).toBe(
      '전체 1000행 중 처음 44행입니다. 나머지는 VanillaMeta에서 열어 보세요.',
    );
    expect(
      Buffer.byteLength(JSON.stringify({ mimeType: 'application/a2ui+json', messages })),
    ).toBeLessThan(256 * 1024);
  });

  it('cleans labels and names cut at a pair or holding control characters, so the image still draws', () => {
    const content = {
      chartType: 'bar',
      labels: ['1234567😀', 'a\u0001b', '\ud800', 'x\ufffey\uffff'],
      series: [{ name: `${'n'.repeat(15)}😀`, data: [1, 2, 3, 4] }],
    };
    const svg = svgOf(surfaceOf(artifactScreen(chart(content), { chart: true })));

    expect(svg).toContain('>1234567\ufffd…<');
    expect(svg).toContain('>a\ufffdb<');
    expect(svg).toContain('>x\ufffdy\ufffd<');
    expect(svg).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
  });

  it('carries the image address and its description in the data model', () => {
    const surface = surfaceOf(artifactScreen(chart(sales), { chart: true }));
    const image = surface.components.find((c: any) => c.component === 'Image');

    expect(image.url).toEqual({ '@path': '/chartUrl' });
    expect(image.description).toEqual({ '@path': '/chartAlt' });
    expect(surface.dataModel.chartAlt).toBe('Q3 note 막대 차트');
    expect(surface.dataModel.chartUrl.startsWith('data:image/svg+xml,')).toBe(true);
  });

  it('leaves the image out of a chart with more than 400 values and says so', () => {
    const labels = Array.from({ length: 101 }, (_, n) => String(n));
    const series = Array.from({ length: 4 }, (_, n) => ({
      name: `s${n}`,
      data: labels.map(() => 1),
    }));
    const surface = surfaceOf(
      artifactScreen(chart({ chartType: 'bar', labels, series }), { chart: true }),
    );

    expect(JSON.stringify(surface)).not.toContain('Image');
    expect(surface.components[0].children).toEqual([
      'title',
      'meta',
      'metaChart',
      'kind',
      'table',
      'note',
    ]);
    expect(surface.dataModel.metaChart).toBe(
      '값이 많아 차트 그림은 생략했습니다. VanillaMeta에서 열어 보세요.',
    );
  });

  it('draws a point for each value of a line, so one label still shows', () => {
    const svg = svgOf(
      surfaceOf(
        artifactScreen(
          chart({ chartType: 'line', labels: ['a'], series: [{ name: 's', data: [2] }] }),
          { chart: true },
        ),
      ),
    );

    expect(svg.match(/<circle /g)).toHaveLength(1);
  });

  it.each([
    ['all zero', [0, 0]],
    ['near the largest numbers', [1.7e308, -1.7e308]],
    ['at the largest numbers', [Number.MAX_VALUE, -Number.MAX_VALUE]],
  ])('keeps every coordinate a number for values %s', (_name, data) => {
    const svg = svgOf(
      surfaceOf(
        artifactScreen(
          chart({ chartType: 'bar', labels: ['a', 'b'], series: [{ name: 's', data }] }),
          { chart: true },
        ),
      ),
    );

    expect(svg).not.toMatch(/NaN|Infinity/);
  });

  it('is drawn with an image on the page', () => {
    expect(JSON.stringify(screenOf(chart(sales)))).toContain('"component":"Image"');
  });
});
