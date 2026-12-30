import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';
import { expect, it } from 'vitest';

const file = readFileSync('public/artifact-frame.html', 'utf8');
const CHROMIUM_152 = [{ brand: 'Chromium', version: '152' }];

type Options = {
  trustedTypes?: boolean;
  fromParent?: boolean;
  brands?: { brand: string; version: string }[] | null;
  probe?: 'refused' | 'connected' | 'network';
};

async function run(
  message: unknown,
  { trustedTypes = true, fromParent = true, brands = CHROMIUM_152, probe = 'refused' }: Options = {},
) {
  const probes: boolean[] = [];
  const { window } = new JSDOM(file, {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse: view => {
      if (trustedTypes) Object.assign(view, { trustedTypes: {} });
      if (brands) Object.defineProperty(view.navigator, 'userAgentData', { value: { brands }, configurable: true });
      Object.assign(view, {
        fetch: () => {
          probes.push(view.document.querySelector('meta[http-equiv="Content-Security-Policy"]') === null);
          if (probe === 'connected') return Promise.resolve({ type: 'opaque' });
          return Promise.reject(new TypeError(probe === 'refused' ? 'Refused' : 'Failed to fetch'));
        },
      });
    },
  });
  const posted: unknown[] = [];
  Object.assign(window, { postMessage: (data: unknown) => void posted.push(data) });
  const source = fromParent ? window.parent : null;
  window.dispatchEvent(new window.MessageEvent('message', { data: message, source }));
  await new Promise(resolve => setTimeout(resolve, 0));
  return { frame: window.document.querySelector('iframe'), posted, probes, window };
}
const member = (html: string, options?: Options) => run({ artifact: html }, options);
const publicly = (html: string, options?: Options) => run({ publicArtifact: html, allowlisted: true }, options);

it('allows no outside request, eval or form submission', () => {
  const policy = new JSDOM(file).window.document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  expect(policy?.getAttribute('content')).toBe(
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'",
  );
});

it('starts the probe before the policy is in the page', async () => {
  const { probes } = await publicly('<p>x</p>');
  expect(probes).toEqual([true]);
});

it.each([
  ['a fragment', '<h1>Hi</h1>', ''],
  ['a full page', '<!DOCTYPE html><html><head></head><body>Hi</body></html>', '<!DOCTYPE html>'],
  // Either of these before the doctype would let content load ahead of a rule placed after it.
  ['a page behind a non-breaking space', '\u00a0<!doctype html><p>Hi</p>', ''],
  ['a page behind an empty comment', '<!--><img src=x>--><!doctype html>', ''],
])('puts the rules before the content of %s', async (_name, html, doctype) => {
  const source = (await member(html)).frame?.srcdoc ?? '';
  expect(source.startsWith(`${doctype}<base href="about:srcdoc">`)).toBe(true);
  expect(source.endsWith(`</script>${html.slice(doctype.length)}`)).toBe(true);
  expect(source).toContain("require-trusted-types-for 'script'; trusted-types default");
});

it('never lets the frame into the app, open windows or download', async () => {
  expect((await member('<p>x</p>')).frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
});

it('runs no scripts for a member in a browser without Trusted Types, and says so', async () => {
  const { frame, posted } = await member('<p>x</p>', { trustedTypes: false });
  expect(frame?.getAttribute('sandbox')).toBe('');
  expect(posted).toEqual([{ scriptsOff: true }]);
});

it('runs a member page whatever the probe would say', async () => {
  const { frame, posted } = await member('<p>x</p>', { probe: 'connected', brands: null });
  expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  expect(posted).toEqual([]);
});

it('runs a link page in Chromium 152 when the probe is refused, and says nothing', async () => {
  const { frame, posted } = await publicly('<p>x</p>');
  expect(frame?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
  expect(frame?.srcdoc).toContain('<p>x</p>');
  expect(posted).toEqual([]);
});

it.each([false, undefined, 'yes'])(
  'runs no scripts in a link page when the app did not see the header (%s), even when the probe fails',
  async allowlisted => {
    const { frame, posted } = await run({ publicArtifact: '<p>x</p>', allowlisted }, { probe: 'network' });
    expect(frame?.getAttribute('sandbox')).toBe('');
    expect(posted).toEqual([{ scriptsOff: true }]);
  },
);

it('runs no scripts in a link page when the probe connects', async () => {
  const { frame, posted } = await publicly('<p>x</p>', { probe: 'connected' });
  expect(frame?.getAttribute('sandbox')).toBe('');
  expect(posted).toEqual([{ scriptsOff: true }]);
});

it('runs no scripts in a link page in Chromium 151, even when a network error looks like a refusal', async () => {
  const { frame, posted, probes } = await publicly('<p>x</p>', {
    brands: [{ brand: 'Chromium', version: '151' }],
    probe: 'network',
  });
  expect(frame?.getAttribute('sandbox')).toBe('');
  expect(posted).toEqual([{ scriptsOff: true }]);
  expect(probes).toEqual([]);
});

it('runs no scripts in a link page when the browser gives no brands', async () => {
  const { frame, posted } = await publicly('<p>x</p>', { brands: null });
  expect(frame?.getAttribute('sandbox')).toBe('');
  expect(posted).toEqual([{ scriptsOff: true }]);
});

it('runs no scripts in a link page without Trusted Types, even when the probe is refused', async () => {
  const { frame, posted } = await publicly('<p>x</p>', { trustedTypes: false });
  expect(frame?.getAttribute('sandbox')).toBe('');
  expect(posted).toEqual([{ scriptsOff: true }]);
});

it('tells what is marked in a member page only, and leaves nothing of that in a public one', async () => {
  expect((await member('<p>x</p>')).frame?.srcdoc).toContain('selectionchange');
  expect((await publicly('<p>x</p>')).frame?.srcdoc).not.toContain('selectionchange');
});

it('passes on what the page says is marked, and nothing else it says', async () => {
  const say = ({ window, frame }: Awaited<ReturnType<typeof run>>, data: unknown, source = frame?.contentWindow) =>
    window.dispatchEvent(new window.MessageEvent('message', { data, source: source as never }));
  const selected = { text: 'a', before: '', after: '' };
  const own = await member('<p>x</p>');
  say(own, { selected, scriptsOff: true });
  say(own, { scriptsOff: true });
  say(own, { selected: null });
  expect(own.posted).toEqual([{ selected }, { selected: null }]);

  const shared = await publicly('<p>x</p>');
  say(shared, { selected });
  expect(shared.posted).toEqual([]);
});

it('tells what is marked in the page with the words around it', async () => {
  const script = /<script>(\(function tellSelection[\s\S]*?)<\/script>/.exec((await member('')).frame?.srcdoc ?? '')?.[1];
  const { window } = new JSDOM('<p>North</p><style>p{}</style><p id="a">Total 5</p><script></script><p>South</p>', {
    runScripts: 'outside-only',
  });
  const said: unknown[] = [];
  Object.assign(window, { postMessage: (data: unknown) => void said.push(data) });
  Object.defineProperty(window.document, 'currentScript', { value: { remove: () => undefined } });
  window.eval(script ?? '');
  const selection = window.getSelection() as Selection;
  const settled = async () => {
    window.document.dispatchEvent(new window.Event('selectionchange'));
    await new Promise(resolve => setTimeout(resolve, 260));
  };
  selection.selectAllChildren(window.document.querySelector('#a') as Node);
  await settled();
  selection.removeAllRanges();
  await settled();
  expect(said.filter((each, i) => JSON.stringify(each) !== JSON.stringify(said[i - 1]))).toEqual([
    { selected: { text: 'Total 5', before: ' North', after: ' South' } },
    { selected: null },
  ]);
});

it('starts no frame and no link from the markup', async () => {
  const page = new DOMParser().parseFromString(
    (await member('<IFRAME srcdoc="x"></IFRAME><link rel="preconnect" href="https://example.com">')).frame?.srcdoc ?? '',
    'text/html',
  );
  expect(page.querySelector('iframe, link')).toBeNull();
});

it('keeps the page where it is when the markup has a refused tag', async () => {
  const html =
    '<!doctype html><html><head><title>T</title><link rel="stylesheet" href="https://example.com/a.css"><meta name="x">' +
    '</head><body><iframe src="https://example.com"></iframe><p>Hi</p></body></html>';
  const page = new DOMParser().parseFromString((await member(html)).frame?.srcdoc ?? '', 'text/html');
  expect(page.querySelector('head > meta[name="x"]')).not.toBeNull();
  expect(page.querySelector('body > p')?.textContent).toBe('Hi');
});

it('leaves a comparison in a script alone', async () => {
  const script = '<script>for (let i=0;i<links.length;i++) if (i<iframes) go(i)</script>';
  expect((await member(script)).frame?.srcdoc.endsWith(script)).toBe(true);
});

it('keeps links to a section of the page inside the page', async () => {
  const page = new DOMParser().parseFromString(
    (await member('<!doctype html><base href="https://example.com/"><a href="#costs">Costs</a>')).frame?.srcdoc ?? '',
    'text/html',
  );
  expect(page.querySelector('a')?.href).toBe('about:srcdoc#costs');
});

it('takes a page only from the app around it', async () => {
  expect((await run({ artifact: '<p>x</p>' }, { fromParent: false })).frame).toBeNull();
  expect((await run({ publicArtifact: '<p>x</p>', allowlisted: true }, { fromParent: false })).frame).toBeNull();
  expect((await run(1)).frame).toBeNull();
});

const askedBy = async (page: Awaited<ReturnType<typeof run>>, from = page.frame?.contentWindow) => {
  const metric = { ask: 1, id: 7, by: 'region' };
  page.window.dispatchEvent(new page.window.MessageEvent('message', { data: { metric }, source: from as never }));
  await new Promise(resolve => setTimeout(resolve, 0));
  return page.posted;
};

it('passes a question about a metric on, and says that the page is sealed only when the probe was refused', async () => {
  const metric = { ask: 1, id: 7, by: 'region' };
  expect(await askedBy(await member('<p>x</p>'))).toEqual([{ metric, sealed: true }]);
  expect(await askedBy(await publicly('<p>x</p>'))).toEqual([{ metric, sealed: true }]);
  expect(await askedBy(await member('<p>x</p>', { probe: 'connected' }))).toEqual([{ metric, sealed: false }]);
  expect(await askedBy(await member('<p>x</p>', { brands: null }))).toEqual([{ metric, sealed: false }]);
});

it('gives the answer to the page only when it comes from the app', async () => {
  const page = await member('<p>x</p>');
  const got: unknown[] = [];
  Object.assign(page.frame?.contentWindow as Window, { postMessage: (data: unknown) => void got.push(data) });
  const answer = (source: unknown) =>
    page.window.dispatchEvent(
      new page.window.MessageEvent('message', { data: { metricAnswer: { ask: 1 } }, source: source as never }),
    );
  answer(null);
  answer(page.frame?.contentWindow);
  expect(got).toEqual([]);
  answer(page.window.parent);
  expect(got).toEqual([{ metricAnswer: { ask: 1 } }]);
});

it('gives the page vanillameta.metric, which ends with the values or with the reason', async () => {
  const script = /<script>(\(function askTheApp[\s\S]*?)<\/script>/.exec((await member('')).frame?.srcdoc ?? '')?.[1];
  const { window } = new JSDOM('', { runScripts: 'outside-only' });
  const said: unknown[] = [];
  Object.assign(window, { postMessage: (data: unknown) => void said.push(data) });
  Object.defineProperty(window.document, 'currentScript', { value: { remove: () => undefined } });
  window.eval(script ?? '');
  const total = window.eval('vanillameta.metric(7)');
  const monthly = window.eval("vanillameta.metric(7, { by: 'day', per: 'month' })");
  expect(said).toEqual([
    { metric: { ask: 1, id: 7, by: undefined, per: undefined } },
    { metric: { ask: 2, id: 7, by: 'day', per: 'month' } },
  ]);
  const answer = (metricAnswer: unknown, source: unknown = window) =>
    window.dispatchEvent(new window.MessageEvent('message', { data: { metricAnswer }, source: source as never }));
  answer({ ask: 1, data: 'forged' }, null);
  answer({ ask: 2, error: 'no access' });
  answer({ ask: 1, data: { rows: [{ value: 5 }] } });
  await expect(total).resolves.toEqual({ rows: [{ value: 5 }] });
  await expect(monthly).rejects.toMatchObject({ message: 'no access' });
  void window.eval('vanillameta.metric(7)');
  expect(said.at(-1)).toMatchObject({ metric: { ask: 3 } });
});

it('sends what the page saves with whether the person pressed inside it, and gives the answer back', async () => {
  const { frame, posted, window } = await member('<p>x</p>');
  const say = async () => {
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: { entry: { ask: 1 }, pressed: true, sealed: true },
        source: frame?.contentWindow as never,
      }),
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    return posted.at(-1);
  };
  // The page itself says that it was pressed: this window does not know of it.
  expect(await say()).toEqual({ entry: { ask: 1 }, pressed: false, sealed: true });
  Object.defineProperty(window.navigator, 'userActivation', { value: { isActive: true } });
  expect(await say()).toEqual({ entry: { ask: 1 }, pressed: true, sealed: true });

  const got: unknown[] = [];
  Object.assign(frame?.contentWindow as Window, { postMessage: (data: unknown) => void got.push(data) });
  window.dispatchEvent(
    new window.MessageEvent('message', { data: { entryAnswer: { ask: 1 } }, source: window.parent as never }),
  );
  expect(got).toEqual([{ entryAnswer: { ask: 1 } }]);
});

it('gives the page entries, save and remove', async () => {
  const script = /<script>(\(function askTheApp[\s\S]*?)<\/script>/.exec((await member('')).frame?.srcdoc ?? '')?.[1];
  const { window } = new JSDOM('', { runScripts: 'outside-only' });
  const said: unknown[] = [];
  Object.assign(window, { postMessage: (data: unknown) => void said.push(data) });
  Object.defineProperty(window.document, 'currentScript', { value: { remove: () => undefined } });
  window.eval(script ?? '');
  const saved = window.eval("vanillameta.save('votes', { a: 1 }, 3)");
  void window.eval("vanillameta.entries('votes')");
  void window.eval("vanillameta.remove('votes')");
  expect(said).toEqual([
    { entry: { ask: 1, act: 'save', list: 'votes', value: { a: 1 }, key: '3' } },
    { entry: { ask: 2, act: 'read', list: 'votes' } },
    { entry: { ask: 3, act: 'remove', list: 'votes', key: undefined } },
  ]);
  window.dispatchEvent(
    new window.MessageEvent('message', { data: { entryAnswer: { ask: 1, error: 'full' } }, source: window as never }),
  );
  await expect(saved).rejects.toMatchObject({ message: 'full' });
});

it('tells of the first failure of a page with the line of its own HTML, and of a public one only that it failed', async () => {
  const say = ({ window, frame }: Awaited<ReturnType<typeof run>>, failed: unknown) =>
    window.dispatchEvent(new window.MessageEvent('message', { data: { failed }, source: frame?.contentWindow as never }));
  const html = '<!doctype html>\n<p>x</p>\n<script>\nbroken()\n</script>';
  const own = await member(html);
  const lineOf = (text: string) => (own.frame?.srcdoc ?? '').split(text)[0].split('\n').length;
  const failure = { kind: 'ReferenceError', line: lineOf('broken()'), inStack: null, message: 'broken is not defined' };
  say(own, failure);
  say(own, { ...failure, kind: 'TypeError' });
  expect(own.posted).toEqual([{ failed: { kind: 'ReferenceError', line: 4, message: 'broken is not defined' } }]);

  // JSON.parse counts lines in its own text; the stack has the line of the page.
  const parsed = await member(html);
  say(parsed, { ...failure, line: 2, inStack: failure.line });
  expect(parsed.posted).toEqual([{ failed: expect.objectContaining({ line: 4 }) }]);

  const shared = await publicly(html);
  say(shared, failure);
  expect(shared.posted).toEqual([{ failed: true }]);
});

it('sees an error and a refused promise, but not what the page took care of or what is no failure', async () => {
  const script = /<script>(\(function tellFailure[\s\S]*?)<\/script>/.exec((await member('')).frame?.srcdoc ?? '')?.[1];
  const { window } = new JSDOM('<img>', { runScripts: 'outside-only' });
  const said: { failed: { kind: string; message: string } }[] = [];
  Object.assign(window, { postMessage: (data: never) => void said.push(data) });
  Object.defineProperty(window.document, 'currentScript', { value: { remove: () => undefined } });
  window.eval(script ?? '');
  const handled = (event: Event) => (event as ErrorEvent).message === 'handled' && event.preventDefault();
  window.addEventListener('error', handled);
  window.addEventListener('unhandledrejection', handled);
  const fail = (message: string, error?: Error) =>
    window.dispatchEvent(new window.ErrorEvent('error', { error, message, lineno: 3, cancelable: true }));
  const refuse = (reason: unknown, message = '') =>
    window.dispatchEvent(Object.assign(new window.Event('unhandledrejection', { cancelable: true }), { reason, message }));
  window.document.querySelector('img')?.dispatchEvent(new window.Event('error'));
  fail('ResizeObserver loop completed with undelivered notifications.');
  fail('handled', new Error('handled'));
  refuse(new Error('x'), 'handled');
  fail('a', new TypeError('a'));
  refuse(new RangeError('b'));
  refuse(undefined);
  refuse(Object.create(null));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(said.map(({ failed }) => [failed.kind, failed.message])).toEqual([
    ['TypeError', 'a'],
    ['RangeError', 'b'],
    ['Error', 'undefined'],
    ['Error', ''],
  ]);
});

it('still reaches the app from a page that calls something of its own parent', async () => {
  const source = (await member('')).frame?.srcdoc ?? '';
  for (const name of ['tellFailure', 'tellSelection', 'askTheApp']) {
    const script = new RegExp(`function ${name}\\(\\) \\{[\\s\\S]*?</script>`).exec(source)?.[0] ?? '';
    expect(script).toMatch(/const \{ parent(, setTimeout)? \} = window;/);
  }
});
