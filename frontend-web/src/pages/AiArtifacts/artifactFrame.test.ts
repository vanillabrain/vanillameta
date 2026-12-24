import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const file = readFileSync('public/artifact-frame.html', 'utf8');

/** Loads the real page and posts one artifact to it. skills/verify-vanillameta-mcp checks the isolation in browsers. */
function run(artifact: unknown, { trustedTypes = true, fromParent = true } = {}) {
  const { window } = new JSDOM(file, {
    runScripts: 'dangerously',
    virtualConsole: new VirtualConsole(),
    beforeParse: view => {
      if (trustedTypes) Object.assign(view, { trustedTypes: {} });
    },
  });
  const source = fromParent ? window.parent : null;
  window.dispatchEvent(new window.MessageEvent('message', { data: { artifact }, source }));
  return window.document.querySelector('iframe');
}

it('allows no outside request, eval or form submission', () => {
  const policy = new JSDOM(file).window.document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  expect(policy?.getAttribute('content')).toBe(
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'",
  );
});

it.each([
  ['a fragment', '<h1>Hi</h1>', ''],
  ['a full page', '<!DOCTYPE html><html><head></head><body>Hi</body></html>', '<!DOCTYPE html>'],
  // Either of these before the doctype would let content load ahead of a rule placed after it.
  ['a page behind a non-breaking space', '\u00a0<!doctype html><p>Hi</p>', ''],
  ['a page behind an empty comment', '<!--><img src=x>--><!doctype html>', ''],
])('puts the rules before the content of %s', (_name, html, doctype) => {
  const source = run(html)?.srcdoc ?? '';
  expect(source.startsWith(`${doctype}<base href="about:srcdoc">`)).toBe(true);
  expect(source.endsWith(`</script>${html.slice(doctype.length)}`)).toBe(true);
  expect(source).toContain("require-trusted-types-for 'script'; trusted-types default");
});

it('never lets the frame into the app, open windows or download', () => {
  expect(run('<p>x</p>')?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
});

it('runs no scripts in a browser that cannot hold them back', () => {
  expect(run('<p>x</p>', { trustedTypes: false })?.getAttribute('sandbox')).toBe('');
});

it('starts no frame and no link from the markup', () => {
  const page = new DOMParser().parseFromString(
    run('<IFRAME srcdoc="x"></IFRAME><link rel="preconnect" href="https://example.com">')?.srcdoc ?? '',
    'text/html',
  );
  expect(page.querySelector('iframe, link')).toBeNull();
});

it('keeps the page where it is when the markup has a refused tag', () => {
  const html =
    '<!doctype html><html><head><title>T</title><link rel="stylesheet" href="https://example.com/a.css"><meta name="x">' +
    '</head><body><iframe src="https://example.com"></iframe><p>Hi</p></body></html>';
  const page = new DOMParser().parseFromString(run(html)?.srcdoc ?? '', 'text/html');
  expect(page.querySelector('head > meta[name="x"]')).not.toBeNull();
  expect(page.querySelector('body > p')?.textContent).toBe('Hi');
});

it('leaves a comparison in a script alone', () => {
  const script = '<script>for (let i=0;i<links.length;i++) if (i<iframes) go(i)</script>';
  expect(run(script)?.srcdoc.endsWith(script)).toBe(true);
});

it('keeps links to a section of the page inside the page', () => {
  const page = new DOMParser().parseFromString(
    run('<!doctype html><base href="https://example.com/"><a href="#costs">Costs</a>')?.srcdoc ?? '',
    'text/html',
  );
  expect(page.querySelector('a')?.href).toBe('about:srcdoc#costs');
});

it('takes a page only from the app around it', () => {
  expect(run('<p>x</p>', { fromParent: false })).toBeNull();
  expect(run(1)).toBeNull();
});
