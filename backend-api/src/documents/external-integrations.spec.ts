import { MicrosoftDocsProvider } from './microsoft-docs.provider';
import { GoogleSheetsProvider, toCsv } from './google-sheets.provider';
import { summarizeDocument, SummaryConsentRequired } from './document-summary';

const env = { ...process.env };
const setEnv = (values: Record<string, string | undefined>) => {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => {
  process.env = { ...env };
});
// RFC 7636, appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
describe('Microsoft document connection contract', () => {
  it('fails closed without a callback configuration', () => {
    setEnv({
      MS_DOCS_CLIENT_ID: undefined,
      MS_DOCS_CLIENT_SECRET: undefined,
      MS_DOCS_REDIRECT_URI: undefined,
    });
    const provider = new MicrosoftDocsProvider();
    expect(provider.configured()).toBe(false);
    expect(() => provider.authorizationUrl({ state: 's', verifier: 'v', itemId: 'i' })).toThrow();
  });
  it('builds a PKCE authorization URL and exchanges the code', async () => {
    setEnv({
      MS_DOCS_CLIENT_ID: 'client',
      MS_DOCS_CLIENT_SECRET: 'secret',
      MS_DOCS_REDIRECT_URI: 'http://localhost:4000/v1/documents/microsoft/callback',
      NODE_ENV: 'dev',
    });
    const provider = new MicrosoftDocsProvider();
    const url = new URL(
      provider.authorizationUrl({ state: 'state-1', verifier: VERIFIER, itemId: 'item' }),
    );
    expect(url.host).toBe('login.microsoftonline.com');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(CHALLENGE);
    expect(url.searchParams.get('scope')).toContain('Files.Read.All');
    let seen: URLSearchParams | null = null;
    const fetchMock = (async (_url: string, init: RequestInit) => {
      seen = init.body as URLSearchParams;
      return json({ access_token: 'access', refresh_token: 'refresh' });
    }) as unknown as typeof fetch;
    const tokens = await provider.exchange('code-1', 'verifier-1', fetchMock);
    expect(tokens).toEqual({ accessToken: 'access', refreshToken: 'refresh' });
    expect(seen?.get('code_verifier')).toBe('verifier-1');
    expect(seen?.get('grant_type')).toBe('authorization_code');
  });
  describe('the address of a file in OneDrive', () => {
    const drive = 'https://contoso-my.sharepoint.com/personal/adele_contoso_com/Documents';
    const graph = 'https://graph.microsoft.com/v1.0/me/drive';
    const found = { id: '01ABC', name: '메모.md', file: { mimeType: 'text/markdown' } };
    const server = (item: Response) => {
      const asked: string[] = [];
      const fetcher = (async (url: string) => {
        asked.push(url);
        return url.startsWith(graph + '?') ? json({ webUrl: drive }) : item;
      }) as unknown as typeof fetch;
      return { asked, fetcher };
    };
    it('finds the file by its path in the drive of the signed-in account', async () => {
      const { asked, fetcher } = server(json(found));
      const fileUrl = drive + '/' + ['분기 보고', '메모 #1.md'].map(encodeURIComponent).join('/');
      expect(await new MicrosoftDocsProvider().item('token', { fileUrl }, fetcher)).toMatchObject({
        id: '01ABC',
        name: '메모.md',
      });
      expect(decodeURIComponent(new URL(asked[1]).pathname)).toBe(
        '/v1.0/me/drive/root:/분기 보고/메모 #1.md',
      );
    });
    it.each([
      ['another person', drive.replace('adele', 'diego') + '/notes.md'],
      ['another company', drive.replace('contoso-my', 'fabrikam-my') + '/notes.md'],
      ['a library with a similar name', drive + '2/notes.md'],
    ])('does not look for a file that belongs to %s', async (_, fileUrl) => {
      const { asked, fetcher } = server(json(found));
      await expect(
        new MicrosoftDocsProvider().item('token', { fileUrl }, fetcher),
      ).rejects.toMatchObject({ status: 404 });
      expect(asked).toHaveLength(1);
    });
    it('answers 404 when the drive has no such file', async () => {
      const { fetcher } = server(json({}, 404));
      await expect(
        new MicrosoftDocsProvider().item('token', { fileUrl: drive + '/gone.md' }, fetcher),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        new MicrosoftDocsProvider().item('token', { itemId: 'gone' }, fetcher),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
  it('rejects Word documents and reads text items', async () => {
    setEnv({
      MS_DOCS_CLIENT_ID: 'client',
      MS_DOCS_CLIENT_SECRET: 'secret',
      MS_DOCS_REDIRECT_URI: 'https://app.example.com/documents/microsoft/callback',
    });
    const provider = new MicrosoftDocsProvider();
    const word = (async () =>
      json({
        id: 'i',
        name: 'doc.docx',
        file: {
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      })) as unknown as typeof fetch;
    await expect(provider.item('token', { itemId: 'i' }, word)).rejects.toThrow('텍스트 문서만');
    const text = (async () =>
      json({
        id: 'i',
        name: 'doc.txt',
        file: { mimeType: 'text/plain' },
        lastModifiedDateTime: '2026-10-31T00:00:00Z',
      })) as unknown as typeof fetch;
    expect(await provider.item('token', { itemId: 'i' }, text)).toEqual({
      id: 'i',
      name: 'doc.txt',
      mimeType: 'text/plain',
      lastModifiedAt: '2026-10-31T00:00:00Z',
    });
  });
});
describe('Google Sheets data source contract', () => {
  it('requests unformatted values and converts them to CSV', async () => {
    setEnv({
      GOOGLE_SHEETS_CLIENT_ID: 'client',
      GOOGLE_SHEETS_CLIENT_SECRET: 'secret',
      GOOGLE_SHEETS_REDIRECT_URI: 'https://app.example.com/documents/sheets/callback',
    });
    const provider = new GoogleSheetsProvider();
    const url = new URL(provider.authorizationUrl({ state: 's', verifier: VERIFIER }));
    expect(url.searchParams.get('scope')).toContain('spreadsheets.readonly');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(CHALLENGE);
    let seen = '';
    const fetchMock = (async (target: string) => {
      seen = target;
      return json({
        values: [
          ['channel', 'revenue'],
          ['a,b', 1200],
          ['line\nbreak', null],
        ],
      });
    }) as unknown as typeof fetch;
    const rows = await provider.values('token', 'sheet-1', 'A1:B3', fetchMock);
    expect(seen).toContain('UNFORMATTED_VALUE');
    expect(seen).toContain('spreadsheetId'.length ? 'sheet-1' : '');
    expect(toCsv(rows)).toBe('channel,revenue\n"a,b",1200\n"line\nbreak",');
  });
  it('refuses a range above the cell cap', async () => {
    setEnv({
      GOOGLE_SHEETS_CLIENT_ID: 'client',
      GOOGLE_SHEETS_CLIENT_SECRET: 'secret',
      GOOGLE_SHEETS_REDIRECT_URI: 'https://app.example.com/documents/sheets/callback',
    });
    const values = Array.from({ length: 1001 }, () => Array.from({ length: 100 }, () => 'x'));
    const fetchMock = (async () => json({ values })) as unknown as typeof fetch;
    await expect(new GoogleSheetsProvider().values('t', 's', 'A:CV', fetchMock)).rejects.toThrow(
      '100,000',
    );
  });
});
describe('Document summary cost consent', () => {
  it('does not call the model without explicit confirmation', async () => {
    const generate = jest.fn();
    await expect(
      summarizeDocument({ confirmAiCost: false, title: '보고서', markdown: '본문', generate }),
    ).rejects.toBeInstanceOf(SummaryConsentRequired);
    expect(generate).not.toHaveBeenCalled();
  });
  it('sends the confirmed request with the document text and trims the answer', async () => {
    const generate = jest.fn().mockResolvedValue('  요약 문장.  ');
    const result = await summarizeDocument({
      confirmAiCost: true,
      title: '매출 보고서',
      markdown: '매출 1200',
      generate,
    });
    expect(result.summary).toBe('요약 문장.');
    expect(generate.mock.calls[0][0]).toContain('매출 보고서');
    expect(generate.mock.calls[0][0]).toContain('5문장');
  });
});

describe('Sheets CSV source contract', () => {
  it('builds a header-first CSV and drops empty rows', async () => {
    const { buildSheetCsv } = await import('./sheets-source');
    const result = buildSheetCsv([
      ['channel', 'revenue'],
      ['a,b', '1200'],
      ['', ''],
    ]);
    expect(result.columns).toEqual(['channel', 'revenue']);
    expect(result.rowCount).toBe(1);
    expect(result.csv).toBe('channel,revenue\n"a,b",1200');
  });
  it('refuses empty, duplicate or oversized headers and cells', async () => {
    const { buildSheetCsv } = await import('./sheets-source');
    expect(() => buildSheetCsv([['only']])).toThrow('헤더와 데이터');
    expect(() =>
      buildSheetCsv([
        ['a', 'a'],
        ['1', '2'],
      ]),
    ).toThrow('중복');
    expect(() =>
      buildSheetCsv([
        ['a', ''],
        ['1', '2'],
      ]),
    ).toThrow('빈 열');
    expect(() =>
      buildSheetCsv([Array.from({ length: 51 }, (_, i) => 'c' + i), Array(51).fill('1')]),
    ).toThrow('50');
    expect(() => buildSheetCsv([['a'], ['x'.repeat(1001)]])).toThrow('1000');
  });
});

it('exchanges the Sheets authorization code with the PKCE verifier', async () => {
  setEnv({
    GOOGLE_SHEETS_CLIENT_ID: 'client',
    GOOGLE_SHEETS_CLIENT_SECRET: 'secret',
    GOOGLE_SHEETS_REDIRECT_URI: 'https://app.example.com/documents/sheets/callback',
  });
  let seen: URLSearchParams | null = null;
  const fetchMock = (async (_url: string, init: RequestInit) => {
    seen = init.body as URLSearchParams;
    return new Response(JSON.stringify({ access_token: 'sheet-token' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  const tokens = await new GoogleSheetsProvider().exchange('code-1', 'verifier-1', fetchMock);
  expect(tokens).toEqual({ accessToken: 'sheet-token' });
  expect(seen?.get('code_verifier')).toBe('verifier-1');
  expect(seen?.get('redirect_uri')).toContain('/documents/sheets/callback');
});
describe('Sheets upload handoff', () => {
  it('builds the upload object DatabaseService.uploadFile imports into DuckDB', async () => {
    const { sheetUploadFile } = await import('./sheets-source');
    const upload = sheetUploadFile('매출/2026:Q4', [
      ['channel', 'revenue'],
      ['Site', '300'],
    ]);
    expect(upload.originalname).toBe('매출_2026_Q4.csv');
    expect(upload.buffer.toString('utf8')).toBe('channel,revenue\nSite,300');
    expect(upload.columns).toEqual(['channel', 'revenue']);
    expect(upload.rowCount).toBe(1);
    expect(Buffer.isBuffer(upload.buffer)).toBe(true);
  });
  it('keeps a usable name for empty or very long titles', async () => {
    const { sheetUploadFile } = await import('./sheets-source');
    expect(sheetUploadFile('   ', [['a'], ['1']]).originalname).toBe('sheet.csv');
    expect(sheetUploadFile('x'.repeat(200), [['a'], ['1']]).originalname).toBe(
      'x'.repeat(80) + '.csv',
    );
  });
});
