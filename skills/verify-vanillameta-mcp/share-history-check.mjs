#!/usr/bin/env node
// Drives version history, sharing and deletion of one AI artifact in a real browser, as the owner guest and the member retshare.
// Env: WEB, API (with /v1), TOKEN (an MCP token with artifacts:read and artifacts:write), SHOTS (screenshot directory).
// Needs retshare in guest's organization (add-member.sh). It creates its own artifact over MCP and deletes it in the browser.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const { chromium } = createRequire(join(root, 'frontend-web', 'package.json'))('playwright');
const web = (process.env.WEB ?? 'http://localhost:3000').replace(/\/$/, '');
const api = (process.env.API ?? `${web}/v1`).replace(/\/$/, '');
const shots = process.env.SHOTS ?? join(root, '.verify', 'share-history');
mkdirSync(shots, { recursive: true });

let failed = 0;
let passed = 0;
const report = (ok, message) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}`);
};
const mcp = async (name, args) => {
  const response = await fetch(`${api}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const result = (await response.json()).result;
  if (result?.isError) throw new Error(`${name}: ${result.content[0].text}`);
  return JSON.parse(result.content[0].text);
};
const jwt = async (userId, password) =>
  (await (await fetch(`${api}/login/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, password }),
  })).json()).accessToken;
// Waits up to 10 seconds, so a check never reads the page before React has drawn the change.
const shown = locator => locator.waitFor({ timeout: 10_000 }).then(() => true, () => false);
const status = async (token, path) =>
  (await fetch(`${api}${path}`, { headers: { Authorization: `Bearer ${token}` } })).status;

if (!process.env.TOKEN) {
  console.log('FAIL: TOKEN is empty. Did grant-token.sh fail?');
  process.exit(1);
}
const title = `Share History ${Date.now()}`;
// Sign in first: once the artifact exists, the cleanup below needs the owner's token to remove it.
const owner = await jwt('guest', 'Admin!@12');
const member = await jwt('retshare', 'Verify!@12abc');
if (!owner || !member) {
  console.log(`FAIL: sign-in failed (guest ${owner ? 'ok' : 'failed'}, retshare ${member ? 'ok' : 'failed'}). If sign-in answered 429, wait a minute; otherwise run add-member.sh first.`);
  process.exit(1);
}
let made = null;
let browser = null;
const signIn = async (userId, password) => {
  const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 1100 } })).newPage();
  await page.goto(`${web}/login`);
  await page.fill('input[name="userId"]', userId);
  await page.fill('input[name="userPwd"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  return page;
};
try {
  made = await mcp('vm_create_artifact', { kind: 'document', title, content: { markdown: `# ${title}\n\nfirst words` } });
  console.log(`INFO: artifact ${made.id}`);
  await mcp('vm_update_artifact', { id: made.id, expectedRevision: 1, content: { markdown: `# ${title}\n\nsecond words` } });
  browser = await chromium.launch().catch(error => {
    throw new Error(`cannot start the browser (cd frontend-web && npx playwright install chromium): ${error.message.split('\n')[0]}`);
  });
  const page = await signIn('guest', 'Admin!@12');
  await page.goto(`${web}/ai-artifacts/${made.id}`);
  const main = page.locator('main');
  await main.getByRole('heading', { level: 1, name: title }).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Version history' }).click();
  const history = page.getByRole('region', { name: 'Version history' });
  await history.getByRole('button', { name: /^Version 1 · / }).click();
  report(await shown(page.getByRole('status').filter({ hasText: `Viewing version 1 · ${title}` })), 'owner opens version 1');
  report(await shown(main.getByText('first words')), 'version 1 shows its own text');
  await page.screenshot({ path: join(shots, 'version-1.png'), fullPage: true });
  await page.getByRole('button', { name: 'Back to the latest' }).click();
  report(await shown(main.getByText('second words')), 'back to the latest shows revision 2');

  await page.getByRole('button', { name: 'Share with teammates' }).click();
  const panel = page.getByRole('region', { name: 'Share with teammates' });
  report(await shown(panel.getByText('Not shared with anyone.')), 'the new artifact is not shared');
  await panel.getByRole('textbox', { name: 'Search by name or team' }).fill('retshare');
  await panel.getByRole('button', { name: 'Search', exact: true }).click();
  await panel.getByRole('button', { name: 'retshare Share' }).click();
  await panel.getByRole('button', { name: 'retshare Revoke' }).waitFor({ timeout: 10_000 });
  report(true, 'owner shares with retshare in the panel');
  await page.screenshot({ path: join(shots, 'shared.png'), fullPage: true });
  report((await status(member, `/ai-artifacts/${made.id}`)) === 200, 'retshare can read it over REST');

  const other = await signIn('retshare', 'Verify!@12abc');
  await other.goto(`${web}/dashboard`);
  await other.getByRole('group', { name: /./ }).getByRole('button', { name: 'Shared with me' }).click();
  const row = other.locator(`a[href^="/ai-artifacts/${made.id}"]`);
  await row.first().waitFor({ timeout: 15_000 });
  report(true, 'Shared with me lists the artifact for retshare');
  await other.screenshot({ path: join(shots, 'shared-with-me.png'), fullPage: true });
  await row.first().click();
  await other.locator('main').getByRole('heading', { level: 1, name: title }).waitFor({ timeout: 15_000 });
  report(await shown(other.getByText('Shared by guest')), 'retshare sees who shared it');
  report((await other.getByRole('button', { name: 'Version history' }).count()) === 0, 'retshare has no version history');
  report((await other.getByRole('button', { name: 'Delete artifact' }).count()) === 0, 'retshare has no delete button');
  report((await status(member, `/ai-artifacts/${made.id}/versions`)) === 404, 'retshare cannot list versions over REST');

  await panel.getByRole('button', { name: 'retshare Revoke' }).click();
  await panel.getByText('Not shared with anyone.').waitFor({ timeout: 10_000 });
  report((await status(member, `/ai-artifacts/${made.id}`)) === 404, 'after revoke retshare gets 404');

  await page.getByRole('button', { name: 'Delete artifact' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  report((await status(owner, `/ai-artifacts/${made.id}`)) === 200, 'Cancel keeps the artifact');
  await page.getByRole('button', { name: 'Delete artifact' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForURL(url => !url.pathname.startsWith(`/ai-artifacts/${made.id}`), { timeout: 15_000 });
  report(new URL(page.url()).pathname === '/dashboard', 'Delete returns to the hub');
  report((await status(owner, `/ai-artifacts/${made.id}`)) === 404, 'the deleted artifact answers 404');
  report((await status(owner, `/ai-artifacts/${made.id}/versions`)) === 404, 'its versions answer 404');
} catch (error) {
  report(false, `drive stopped: ${error.message.split('\n')[0]}`);
} finally {
  await browser?.close();
  // A stopped run must not leave a shared artifact behind on the kept stack. Deleting also removes its shares and versions.
  // The revision is read back, because the run may have stopped before or after the update.
  if (made) {
    const left = await fetch(`${api}/ai-artifacts/${made.id}`, { headers: { Authorization: `Bearer ${owner}` } });
    if (left.status === 200) {
      const { revision } = await left.json();
      await fetch(`${api}/ai-artifacts/${made.id}?revision=${revision}`, { method: 'DELETE', headers: { Authorization: `Bearer ${owner}` } });
      report((await status(owner, `/ai-artifacts/${made.id}`)) === 404, `cleanup deleted ${made.id} after the stop`);
    }
  }
}
console.log(`RESULT: PASS=${passed} FAIL=${failed}`);
process.exit(failed ? 1 : 0);
