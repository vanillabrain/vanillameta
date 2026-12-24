#!/usr/bin/env node
// Two people's MCP connections share one HTML artifact and talk about it, then both use the screen.
// Env: WEB, API (with /v1), OWNER and MATE (MCP tokens of guest and retshare with the artifact and comment scopes),
// NARROW (a guest token with only artifacts:read artifacts:write), SHOTS (screenshot directory).
// Needs retshare in guest's organization (add-member.sh). It deletes the artifact it makes.
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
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
const shots = process.env.SHOTS ?? join(root, '.verify', 'team-share');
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
  const client = new Client({ name: 'team-share-check', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${api}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args }).catch(error => ({ thrown: error.message }));
    if (result.thrown) return { error: { code: 'NO_TOOL', message: result.thrown } };
    const text = result.content[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return { error: { code: 'TEXT', message: text } };
    }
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

for (const name of ['OWNER', 'MATE', 'NARROW'])
  if (!process.env[name]) {
    console.log(`FAIL: ${name} is empty. Did grant-token.sh fail?`);
    process.exit(1);
  }
const owner = await connect(process.env.OWNER);
const mate = await connect(process.env.MATE);
const narrow = await connect(process.env.NARROW);
const ownerJwt = await signin('guest', 'Admin!@12');
const write = () => ({ requestId: randomUUID(), confirmWrite: true });
const title = `Team Share ${Date.now()}`;
const html = `<!doctype html><html lang="ko"><body style="font-family:sans-serif"><h1>신제품 소개</h1><p>첫 문단입니다. 조금 깁니다.</p></body></html>`;
let made = null;
let large = null;
let browser = null;
const page = async (userId, password, viewport = { width: 1440, height: 1000 }) => {
  const tab = await (await browser.newContext({ locale: 'ko-KR', viewport })).newPage();
  await tab.goto(`${web}/login`);
  await tab.fill('input[name="userId"]', userId);
  await tab.fill('input[name="userPwd"]', password);
  await tab.click('button[type="submit"]');
  await tab.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  return tab;
};

try {
  const added = [
    'vm_add_artifact_comment',
    'vm_get_shared_artifact',
    'vm_list_artifact_comments',
    'vm_list_artifact_shares',
    'vm_list_shared_artifacts',
    'vm_reply_artifact_comment',
    'vm_share_artifact',
  ];
  report(added.every(name => owner.names.includes(name)), 'a connection with the new scopes lists the seven new tools');
  report(!added.some(name => narrow.names.includes(name)), 'a connection without them lists none');

  made = await owner.call('vm_create_artifact', { kind: 'html', title, content: { html } });
  report((await mate.call('vm_get_shared_artifact', { id: made.id })).error?.code === 'NOT_FOUND', 'before sharing, the other AI gets NOT_FOUND');
  report((await mate.call('vm_list_artifact_comments', { id: made.id })).error?.code === 'NOT_FOUND', 'and no comments either');

  const people = await owner.call('vm_list_artifact_shares', { id: made.id, query: 'retshare' });
  report(people.candidates?.some(item => item.userId === 'retshare'), 'the owner AI finds retshare');
  const share = { id: made.id, recipientUserIds: ['retshare'], expectedRevision: 1, confirmShare: true };
  report((await owner.call('vm_share_artifact', { ...share, recipientUserIds: ['retshare', 'nobody-here'] })).error?.code === 'INVALID', 'one unknown person refuses the whole share');
  report((await owner.call('vm_list_artifact_shares', { id: made.id, query: '' })).recipients?.length === 0, 'and nobody was shared with');
  const done = await owner.call('vm_share_artifact', share);
  report(JSON.stringify(done).includes('"shared"'), 'the owner AI shares it');

  const listed = (await mate.call('vm_list_shared_artifacts')).items?.find(item => item.id === made.id);
  report(listed?.ownerName === 'guest', "the other AI lists it with the owner's name");
  const read = await mate.call('vm_get_shared_artifact', { id: made.id });
  report(read.content?.html === html, 'the other AI reads the same HTML');
  report(!!(await mate.call('vm_update_artifact', { id: made.id, expectedRevision: 1, title: 'mine now' })).error, 'the other AI cannot update it');
  report(!!(await mate.call('vm_delete_artifact', { id: made.id, expectedRevision: 1 })).error, 'the other AI cannot delete it');
  report(!!(await mate.call('vm_share_artifact', share)).error, 'the other AI cannot share it on');

  const { threadId } = await mate.call('vm_add_artifact_comment', { id: made.id, revision: 1, body: '첫 문단을 줄이면 좋겠습니다', ...write() });
  const seen = await owner.call('vm_list_artifact_comments', { id: made.id });
  report(seen.threads?.[0]?.comments[0].body === '첫 문단을 줄이면 좋겠습니다' && seen.threads[0].author.userId === 'retshare', 'the owner AI reads the comment and who wrote it');
  await owner.call('vm_reply_artifact_comment', { id: made.id, threadId, body: '줄였습니다', ...write() });
  await owner.call('vm_update_artifact', { id: made.id, expectedRevision: 1, content: { html: html.replace(' 조금 깁니다.', '') } });
  report((await mate.call('vm_add_artifact_comment', { id: made.id, revision: 1, body: '늦은 글', ...write() })).error?.code === 'CONFLICT', 'a comment on the old revision is refused');

  const unit = '<p class="a">제품 소개 문단입니다. 가격은 12,000원입니다.</p>';
  const big = { html: `<!doctype html><body>${unit.repeat(5_000)}`.slice(0, 200_000) };
  const kb = Math.round(Buffer.byteLength(big.html) / 1024);
  large = await owner.call('vm_create_artifact', { kind: 'html', title: `${title} large`, content: big });
  report(!!large.id, `the largest HTML (200,000 characters, ${kb} KB) uploads`);
  await owner.call('vm_share_artifact', { ...share, id: large.id });
  report((await mate.call('vm_get_shared_artifact', { id: large.id })).error?.code === 'LIMIT', 'and is too large for the other AI to read');
  const own = await owner.call('vm_get_artifact', { id: large.id });
  report(JSON.stringify(own).includes(`/ai-artifacts/${large.id}`) && !JSON.stringify(own).includes('authorize'), 'its owner is sent to the browser, not to permissions');
  const middle = { html: big.html.slice(0, 80_000) };
  await owner.call('vm_update_artifact', { id: large.id, expectedRevision: 1, content: middle });
  const readable = await mate.call('vm_get_shared_artifact', { id: large.id });
  report(readable.content?.html === middle.html, `an HTML of 80,000 characters (${Math.round(Buffer.byteLength(middle.html) / 1024)} KB) is read whole`);
  report(!!(await owner.call('vm_create_artifact', { kind: 'html', title: 'too long', content: { html: `${big.html}x` } })).error, 'one character more is refused');

  browser = await chromium.launch();
  const mine = await page('guest', 'Admin!@12');
  await mine.getByRole('button', { name: /댓글 알림, 읽지 않은/ }).first().click();
  const note = mine.getByRole('button').filter({ hasText: title }).first();
  report(await shown(note), 'the owner sees a notification for the comment');
  await note.click();
  await mine.waitForURL(url => url.pathname === `/ai-artifacts/${made.id}` && url.searchParams.get('thread') === threadId);
  const comments = mine.getByRole('region', { name: '댓글', exact: true });
  report(await shown(comments.getByText('첫 문단을 줄이면 좋겠습니다')), 'it opens the artifact at that comment');
  report(await shown(comments.getByText('이전 버전에 남긴 댓글')), 'the comment is marked as written on an earlier version');
  report(await shown(comments.getByText('Claude · Claude Code (retshare)')), 'an AI comment names the account behind it');
  report(await shown(comments.getByText(/소유자와 공유받은 사람 모두가/)), 'the screen says who sees comments');

  const theirs = await page('retshare', 'Verify!@12abc');
  await theirs.goto(`${web}/ai-artifacts/${made.id}`);
  await theirs.getByRole('button', { name: /^댓글(,|$)/ }).click();
  const section = theirs.getByRole('region', { name: '댓글', exact: true });
  await section.getByLabel('새 댓글 (버전 2)').fill('화면에서 남긴 글');
  await section.getByRole('button', { name: '댓글 남기기' }).click();
  // The stored comment, not the text still in the box while it is being saved.
  report(await shown(section.locator('.report-comment-body', { hasText: '화면에서 남긴 글' })), 'the recipient comments on screen');
  await comments.getByRole('button', { name: '새로 고침' }).click();
  report(await shown(comments.getByText('화면에서 남긴 글')), 'the owner sees it after a refresh');
  await comments.getByRole('button', { name: '해결' }).first().click();
  report(await shown(comments.getByRole('button', { name: '다시 열기' })), 'the owner resolves a thread');

  for (const width of [1440, 768, 390]) {
    await theirs.setViewportSize({ width, height: 900 });
    await theirs.waitForTimeout(300);
    const over = await theirs.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    report(over <= 0, `no sideways scroll at ${width}px`);
    await section.scrollIntoViewIfNeeded();
    await theirs.screenshot({ path: join(shots, `recipient-${width}.png`), fullPage: true });
  }
  await mine.screenshot({ path: join(shots, 'owner.png'), fullPage: true });

  await mine.getByRole('button', { name: '팀원에게 공유' }).click();
  await mine.getByRole('button', { name: 'retshare 회수' }).click();
  report(await shown(mine.getByText('공유한 사람이 없습니다.')), 'the owner revokes on screen');
  report((await mate.call('vm_get_shared_artifact', { id: made.id })).error?.code === 'NOT_FOUND', 'after the revoke the other AI gets NOT_FOUND');
  report((await mate.call('vm_list_artifact_comments', { id: made.id })).error?.code === 'NOT_FOUND', 'and can no longer read comments');
  report(!(await mate.call('vm_list_shared_artifacts')).items?.some(item => item.id === made.id), 'and no longer lists it');
} catch (error) {
  report(false, `stopped: ${error.message}`);
} finally {
  await browser?.close();
  if (large?.id) {
    const { revision } = (await owner.call('vm_list_artifacts')).items?.find(item => item.id === large.id) ?? {};
    report(!(await owner.call('vm_delete_artifact', { id: large.id, expectedRevision: revision })).error, 'the large artifact is deleted');
  }
  if (made?.id) {
    const current = await owner.call('vm_get_artifact', { id: made.id });
    const gone = await owner.call('vm_delete_artifact', { id: made.id, expectedRevision: current.revision });
    const left = await fetch(`${api}/ai-artifacts/${made.id}/comments`, { headers: { Authorization: `Bearer ${ownerJwt}` } });
    report(!gone.error && left.status === 404, 'the artifact is deleted and its comments answer 404');
  }
  for (const { client } of [owner, mate, narrow]) await client.close();
}
console.log(`RESULT: PASS=${passed} FAIL=${failed}`);
process.exit(failed ? 1 : 0);
