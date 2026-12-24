#!/usr/bin/env node
// Restores earlier revisions of one HTML artifact on screen and over MCP, and reads the result as the owner and as a teammate.
// Env: WEB, API (with /v1), OWNER (guest token: artifacts:read artifacts:write artifacts:share artifacts:restore),
// NARROW (guest token: artifacts:read artifacts:write), SHOTS (screenshot directory), PAIRS (timing pairs, 20 by default).
// Needs retshare in guest's organization (add-member.sh). It deletes the artifacts it makes.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const { chromium } = createRequire(join(root, 'frontend-web', 'package.json'))('playwright');
const { Client, StreamableHTTPClientTransport } = await import(
  pathToFileURL(createRequire(join(root, 'backend-api', 'package.json')).resolve('@modelcontextprotocol/client')).href
);
const web = (process.env.WEB ?? 'http://localhost:3000').replace(/\/$/, '');
const api = (process.env.API ?? `${web}/v1`).replace(/\/$/, '');
const shots = process.env.SHOTS ?? join(root, '.verify', 'restore');
const pairs = Number(process.env.PAIRS ?? 20);
mkdirSync(shots, { recursive: true });

let failed = 0;
let passed = 0;
const report = (ok, message) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}`);
};
const shown = locator => locator.waitFor({ timeout: 10_000 }).then(() => true, () => false);
const connect = async token => {
  const client = new Client({ name: 'restore-check', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${api}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args }).catch(error => ({ isError: true, content: [{ text: error.message }] }));
    const text = result.content[0].text;
    return result.isError ? { error: text } : JSON.parse(text);
  };
  return { client, call, names: (await client.listTools()).tools.map(tool => tool.name) };
};
const signin = async (userId, password) =>
  (
    await (
      await fetch(`${api}/login/signin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, password }),
      })
    ).json()
  ).accessToken;
const rest = async (jwt, path, body) => {
  const response = await fetch(`${api}/ai-artifacts/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => null) };
};
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

for (const name of ['OWNER', 'NARROW'])
  if (!process.env[name]) {
    console.log(`FAIL: ${name} is empty. Did grant-token.sh fail?`);
    process.exit(1);
  }
const ownerJwt = await signin('guest', 'Admin!@12');
const mateJwt = await signin('retshare', 'Verify!@12abc');
const owner = await connect(process.env.OWNER);
const narrow = await connect(process.env.NARROW);
const created = [];
let browser = null;
const open = async (userId, password, id) => {
  const page = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 1100 } })).newPage();
  await page.goto(`${web}/login`);
  await page.fill('input[name="userId"]', userId);
  await page.fill('input[name="userPwd"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  await page.goto(`${web}/ai-artifacts/${id}`);
  await page.locator('main h1').waitFor({ timeout: 15_000 });
  return page;
};
const html = words => `<!doctype html><title>t</title><p>${words}</p>`;
const frame = (page, words) => page.frameLocator('iframe[title="artifact"]').frameLocator('iframe').getByText(words, { exact: true });

try {
  report(!narrow.names.includes('vm_restore_artifact'), 'a connection without artifacts:restore has no restore tool');
  const title = `Restore ${Date.now()}`;
  const { id } = await owner.call('vm_create_artifact', { kind: 'html', title, content: { html: html('words 1') } });
  created.push(id);
  for (let revision = 1; revision <= 3; revision++)
    await owner.call('vm_update_artifact', {
      id,
      expectedRevision: revision,
      title: `${title} v${revision + 1}`,
      content: { html: html(`words ${revision + 1}`) },
    });
  const shared = await owner.call('vm_share_artifact', {
    id,
    recipientUserIds: ['retshare'],
    expectedRevision: 4,
    confirmShare: true,
  });
  report(!shared.error, 'the artifact at revision 4 is shared with retshare');
  const fourth = (await rest(ownerJwt, id)).body;

  browser = await chromium.launch();
  const page = await open('guest', 'Admin!@12', id);
  await page.getByRole('button', { name: 'Version history' }).click();
  const history = page.getByRole('region', { name: 'Version history' });
  await history.getByRole('button', { name: /^Version 1 · / }).click();
  report(await shown(frame(page, 'words 1')), 'the owner sees version 1 before restoring it');
  await page.screenshot({ path: join(shots, 'before.png'), fullPage: true });
  await page.getByRole('button', { name: 'Restore this version' }).click();
  report(await shown(page.getByRole('status').filter({ hasText: 'Restored version 1' })), 'the screen confirms the restore');
  report(await shown(page.getByText('Version 5 · Edited')), 'the screen shows revision 5');
  report(await shown(page.getByRole('heading', { level: 1, name: title, exact: true })), 'the title is the one of version 1');
  report(await shown(frame(page, 'words 1')), 'the content is the one of version 1');
  report(await shown(history.getByRole('button', { name: /^Version 4 · / })), 'version 4 is in the history');
  await page.screenshot({ path: join(shots, 'after.png'), fullPage: true });

  const fifth = (await rest(ownerJwt, id)).body;
  const first = (await rest(ownerJwt, `${id}/versions/1`)).body;
  report(fifth.revision === 5 && JSON.stringify(fifth.content) === JSON.stringify(first.content), 'revision 5 equals revision 1 over REST');
  const kept = (await rest(ownerJwt, `${id}/versions/4`)).body;
  report(kept.title === fourth.title && JSON.stringify(kept.content) === JSON.stringify(fourth.content), 'revision 4 is unchanged in the history');
  const list = (await rest(ownerJwt, `${id}/versions`)).body.items.map(item => item.revision);
  report(list.join() === '4,3,2,1', `the history lost nothing (${list.join()})`);

  const matePage = await open('retshare', 'Verify!@12abc', id);
  report(await shown(frame(matePage, 'words 1')), 'retshare sees the restored content');
  report(await shown(matePage.getByText('Version 5 · Edited')), 'retshare sees revision 5');
  report((await matePage.getByRole('button', { name: 'Version history' }).count()) === 0, 'retshare has no version history to restore from');
  await matePage.screenshot({ path: join(shots, 'recipient.png'), fullPage: true });
  const denied = await rest(mateJwt, `${id}/versions/4/restore`, { expectedRevision: 5 });
  report(denied.status === 404, `retshare cannot restore over REST (${denied.status})`);
  const [keptAnswer, missingAnswer] = await Promise.all([1, 99].map(revision => rest(mateJwt, `${id}/versions/${revision}/restore`, {})));
  report(
    keptAnswer.status === missingAnswer.status && keptAnswer.body.data && JSON.stringify(keptAnswer.body.data) === JSON.stringify(missingAnswer.body.data),
    `a refusal does not tell retshare which versions exist (${keptAnswer.status} / ${missingAnswer.status})`,
  );

  // The page still shows revision 5 when an AI moves the artifact to 6.
  await history.getByRole('button', { name: /^Version 2 · / }).click();
  await frame(page, 'words 2').waitFor();
  const undone = await owner.call('vm_restore_artifact', { id, revision: 4, expectedRevision: 5 });
  report(undone.revision === 6 && undone.title === `${title} v4`, 'an AI restores what the restore replaced, as revision 6');
  const stale = await owner.call('vm_restore_artifact', { id, revision: 1, expectedRevision: 5 });
  report(/revision mismatch/.test(stale.error ?? ''), `a stale AI restore is refused (${stale.error})`);
  await page.getByRole('button', { name: 'Restore this version' }).click();
  report(await shown(page.getByRole('alert').filter({ hasText: 'nothing was restored' })), 'a stale screen restore is refused and says so');
  report((await rest(ownerJwt, id)).body.revision === 6, 'the refused restore changed nothing');
  await page.screenshot({ path: join(shots, 'conflict.png'), fullPage: true });
  await page.getByText('Version 6 · Edited').waitFor();
  await page.getByRole('button', { name: 'Restore this version' }).click();
  report(await shown(page.getByText('Version 7 · Edited')), 'the second try restores over the version now on screen');

  // Timing: an update and a restore that store the same 190,000 characters. The update changes only the title, so neither uploads them.
  const timed = await owner.call('vm_create_artifact', { kind: 'html', title: `${title} timing`, content: { html: html('x'.repeat(190_000)) } });
  created.push(timed.id);
  let revision = 1;
  const took = { update: [], restore: [] };
  const step = async (kind, name, args) => {
    const started = performance.now();
    const result = await owner.call(name, { id: timed.id, expectedRevision: revision, ...args });
    took[kind].push(performance.now() - started);
    if (result.error) throw new Error(`${kind}: ${result.error}`);
    revision = result.revision;
  };
  await step('update', 'vm_update_artifact', { title: `${title} timing 1` });
  await step('restore', 'vm_restore_artifact', { revision: 1 });
  took.update.length = took.restore.length = 0;
  for (let pair = 0; pair < pairs; pair++) {
    const steps = [
      () => step('update', 'vm_update_artifact', { title: `${title} timing ${pair + 2}` }),
      () => step('restore', 'vm_restore_artifact', { revision: revision - 1 }),
    ];
    for (const run of pair % 2 ? steps.reverse() : steps) await run();
  }
  const [update, restore] = [median(took.update), median(took.restore)];
  report(
    restore <= update * 1.2,
    `restore median ${restore.toFixed(1)} ms is at most 20% over update median ${update.toFixed(1)} ms (${pairs} pairs, max ${Math.max(...took.restore).toFixed(1)} / ${Math.max(...took.update).toFixed(1)} ms)`,
  );
} catch (error) {
  report(false, `stopped: ${error.message.split('\n')[0]}`);
} finally {
  await browser?.close();
  for (const id of created) {
    const current = await owner.call('vm_get_artifact', { id });
    const gone = await owner.call('vm_delete_artifact', { id, expectedRevision: current.revision ?? 0 });
    report(!gone.error, `the check artifact ${id.slice(0, 8)} is deleted`);
  }
  await owner.client.close();
  await narrow.client.close();
}
console.log(`RESULT: PASS=${passed} FAIL=${failed}`);
process.exit(failed ? 1 : 0);
