#!/usr/bin/env node
// Env: WEB, API (with /v1), SHOTS (screenshot directory).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const { chromium } = createRequire(join(root, 'frontend-web', 'package.json'))('@playwright/test');
const web = (process.env.WEB ?? 'http://localhost:3000').replace(/\/$/, '');
const api = (process.env.API ?? `${web}/v1`).replace(/\/$/, '');
const shots = process.env.SHOTS ?? join(root, '.verify', 'public-link');
mkdirSync(shots, { recursive: true });

let failed = 0;
let passed = 0;
const report = (ok, message) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}`);
};
const shown = locator => locator.first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
const request = async (method, path, { session, body, headers } = {}) => {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) };
};
const signIn = async (userId, password) => (await request('POST', '/login/signin', { body: { userId, password } })).body?.accessToken;
const open = token => request('GET', '/ai-artifact-link', { headers: { 'X-Artifact-Link-Token': token } });
const tokenOf = address => address.split('#')[1] ?? '';

const owner = await signIn('guest', 'Admin!@12');
const member = await signIn('retshare', 'Verify!@12abc');
if (!owner || !member) {
  console.log('FAIL: sign-in failed. If it answered 429, wait a minute; otherwise run add-member.sh first.');
  process.exit(1);
}
const created = [];
const make = async (kind, title, content) => {
  const { status, body } = await request('POST', '/ai-artifacts', { session: owner, body: { kind, title, content } });
  if (status !== 201) throw new Error(`create answered ${status}`);
  created.push(body.id);
  return body.id;
};
const remove = async id => {
  const { body } = await request('GET', `/ai-artifacts/${id}`, { session: owner });
  return (await request('DELETE', `/ai-artifacts/${id}?revision=${body?.revision}`, { session: owner })).status;
};

const browser = await chromium.launch();
try {
  const stamp = Date.now();
  const id = await make('html', `Public link ${stamp}`, {
    html: '<h1 id="t">First</h1><button id="b" onclick="t.textContent=\'Pressed\'">Press</button>',
  });
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  const screen = await context.newPage();
  await screen.goto(`${web}/login`);
  await screen.fill('input[name="userId"]', 'guest');
  await screen.fill('input[name="userPwd"]', 'Admin!@12');
  await screen.click('button[type="submit"]');
  await screen.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  const openPanel = async () => {
    await screen.goto(`${web}/ai-artifacts/${id}`);
    await screen.getByRole('button', { name: 'Share with teammates' }).click();
  };
  const address = screen.locator('input[readonly]');
  await openPanel();
  await screen.getByRole('button', { name: 'Create link' }).click();
  report(await shown(address), 'the owner makes a link in the share panel');
  const first = await address.inputValue();
  report(new RegExp(`^${web}/share/ai-artifacts#[A-Za-z0-9_-]{43}$`).test(first), 'the token stands after the # of the address');
  await screen.screenshot({ path: join(shots, 'owner-link.png') });

  const visitor = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  const page = await visitor.newPage();
  const asked = [];
  page.on('request', item => asked.push(item));
  const answer = await page.goto(first);
  report(/noindex/.test(answer.headers()['x-robots-tag'] ?? ''), 'the page tells search engines not to list it');
  const inner = page.frameLocator('iframe[title="artifact"]').frameLocator('iframe');
  report(await shown(inner.getByText('First')), 'a visitor without a session sees the page');
  await inner.locator('#b').click();
  report(await shown(inner.getByText('Pressed')), 'its button works in Chromium');
  await page.screenshot({ path: join(shots, 'visitor.png') });
  const token = tokenOf(first);
  const carriers = asked.filter(item => [item.url(), item.headers().referer, item.postData()].some(part => part?.includes(token)));
  report(carriers.length === 0, `the token is in no request address, body or Referer (${asked.length} requests)`);
  report(!asked.some(item => item.headers().authorization), 'the visitor sends no session');

  const got = await open(token);
  report(JSON.stringify(Object.keys(got.body).sort()) === '["content","kind","title"]', 'the answer holds the kind, title and content and nothing else');
  report(got.headers.get('cache-control') === 'no-store', 'the answer is not cached');
  await request('PUT', `/ai-artifacts/${id}`, { session: owner, body: { expectedRevision: 1, title: `Public link ${stamp}`, content: { html: '<h1>Second</h1>' } } });
  await page.reload();
  report(await shown(inner.getByText('First')), 'a later edit does not show on the link');

  await openPanel();
  await screen.getByRole('button', { name: 'Publish version 2' }).click();
  report(await screen.getByText('Outside link shows version').waitFor({ state: 'detached', timeout: 10_000 }).then(() => true, () => false), 'the owner publishes the new version');
  await page.reload();
  report(await shown(inner.getByText('Second')), 'the same link now shows it');
  report((await shown(screen.getByText('In use'))) && (await address.count()) === 0, 'the address is not shown a second time');
  await screen.getByRole('button', { name: 'Replace with a new link' }).click();
  report(await shown(address), 'the owner replaces the link');
  const second = await address.inputValue();
  report((await open(token)).status === 404 && (await open(tokenOf(second))).status === 200, 'only the new link opens');
  report((await request('DELETE', `/ai-artifacts/${id}/link`, { session: member })).status === 404, 'a colleague cannot revoke it');
  await screen.getByRole('button', { name: 'Revoke link' }).click();
  report(await shown(screen.getByRole('button', { name: 'Create link' })), 'the owner revokes the link');
  await page.goto('about:blank');
  await page.goto(second);
  report(await shown(page.getByText('expired or was revoked')), 'the visitor reads that the link expired or was revoked');
  await page.screenshot({ path: join(shots, 'gone.png') });

  const soon = await request('POST', `/ai-artifacts/${id}/link`, { session: owner, body: { expiresAt: new Date(Date.now() + 3000).toISOString() } });
  const before = (await open(soon.body.token)).status;
  await new Promise(done => setTimeout(done, 3500));
  report(before === 200 && (await open(soon.body.token)).status === 404, 'a link stops at its end date');
  for (const [name, body] of [['no date', {}], ['a past date', { expiresAt: '2020-01-01T00:00:00Z' }], ['a bad date', { expiresAt: 'soon' }]])
    report((await request('POST', `/ai-artifacts/${id}/link`, { session: owner, body })).status === 400, `${name} is refused`);
  report((await request('POST', `/ai-artifacts/${id}/link`, { session: member, body: { expiresAt: null } })).status === 404, 'a colleague cannot make a link');

  const last = await request('POST', `/ai-artifacts/${id}/link`, { session: owner, body: { expiresAt: null } });
  const listed = await request('GET', '/ai-artifacts/admin/links', { session: owner });
  report(listed.body.items.some(item => item.artifactId === id) && !JSON.stringify(listed.body).includes(last.body.token), 'administrators see the link without its token');
  report((await remove(id)) < 300 && (await open(last.body.token)).status === 404, 'deleting the artifact stops the link');
  created.splice(created.indexOf(id), 1);

  for (const [kind, content, text] of [
    ['document', { markdown: '# Notes\n\nA paragraph.' }, 'A paragraph.'],
    ['sheet', { columns: ['Region'], rows: [['Busan']] }, 'Busan'],
    ['chart', { chartType: 'bar', labels: ['May'], series: [{ name: 'Sales', data: [3] }] }, 'Sales'],
  ]) {
    const other = await make(kind, `Public ${kind} ${stamp}`, content);
    const link = await request('POST', `/ai-artifacts/${other}/link`, { session: owner, body: { expiresAt: null } });
    await page.goto('about:blank');
    await page.goto(`${web}/share/ai-artifacts#${link.body.token}`);
    report(await shown(page.getByText(text)), `a visitor sees a ${kind}`);
    await page.screenshot({ path: join(shots, `${kind}.png`) });
  }
} catch (error) {
  report(false, `stopped: ${String(error.message).split('\n')[0]}`);
} finally {
  for (const id of created) {
    const status = await remove(id).catch(error => error.message);
    report(status < 300, `the check artifact ${id.slice(0, 8)} is deleted (${status})`);
  }
  await browser.close();
}
console.log(`RESULT: PASS=${passed} FAIL=${failed}`);
process.exit(failed ? 1 : 0);
