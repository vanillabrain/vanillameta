#!/usr/bin/env node
// The basic loop in a browser: a person makes each kind, sees it drawn, shares, comments and edits; a teammate reads and
// replies; an AI edits meanwhile over MCP. Prints PASS or FAIL per step and exits 1 on any FAIL.
// Env: WEB, API (with /v1), TOKEN (guest token: artifacts:read artifacts:write), SHOTS (screenshot directory).
// Needs retshare in guest's organization (add-member.sh). It deletes the artifacts it makes.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const { chromium } = createRequire(join(root, 'frontend-web', 'package.json'))('playwright');
const web = (process.env.WEB ?? 'http://localhost:3000').replace(/\/$/, '');
const api = (process.env.API ?? `${web}/v1`).replace(/\/$/, '');
const token = process.env.TOKEN;
const shots = process.env.SHOTS ?? join(root, '.verify', 'web-edit');
mkdirSync(shots, { recursive: true });
let bad = 0;
const ok = (v, m) => {
  console.log((v ? 'PASS ' : 'FAIL ') + m);
  if (!v) bad++;
  return v;
};
const mcp = async (name, args) => {
  const r = await fetch(api + '/mcp', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const j = await r.json();
  if (j.error || j.result.isError) throw Error(name + ': ' + JSON.stringify(j.error ?? j.result.content[0].text));
  return JSON.parse(j.result.content[0].text);
};
const jwt = async (userId, password) =>
  (
    await (
      await fetch(api + '/login/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, password }),
      })
    ).json()
  ).accessToken;
const md = `# 4분기 매출 보고\n\n매출은 **12% 늘었습니다**. 자세한 내용은 [원본 자료](https://example.com/data)를 보세요. *속도*가 핵심입니다.\n\n## 지역별\n\n| 지역 | 매출 | 증감 |\n|---|---:|---:|\n| 서울 | 1,200 | +8% |\n| 부산 | 640 | +21% |\n\n- 온라인\n  - 모바일 60%\n  - 웹 40%\n- 오프라인\n\n> 부산 신규 매장이 성장을 이끌었습니다.\n\n\`\`\`sql\nSELECT region, SUM(amount)\nFROM sales GROUP BY region;\n\`\`\`\n\n---\n\n1. 재고 확보\n2. 광고 조정\n`;
const html = `<!doctype html><html><body style="font-family:sans-serif"><h1>매출 대시보드</h1><button id=b>월별 보기</button><canvas id=c width=600 height=240></canvas><p id=o>대기</p><script>const d=[3,7,5,9],x=document.getElementById('c').getContext('2d');d.forEach((v,i)=>{x.fillStyle='#4f7cff';x.fillRect(40+i*130,220-v*20,80,v*20)});document.getElementById('b').onclick=()=>document.getElementById('o').textContent='합계 24'</script></body></html>`;
const br = await chromium.launch();
const as = async t => {
  const c = await br.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR' });
  await c.addInitScript(t => window === top && localStorage.setItem('accessToken', JSON.stringify(t)), t);
  const p = await c.newPage();
  p.setDefaultTimeout(10000);
  return p;
};
const g = await as(await jwt('guest', 'Admin!@12')),
  m = await as(await jwt('retshare', 'Verify!@12abc'));
const see = l =>
  l
    .first()
    .waitFor()
    .then(
      () => true,
      () => false,
    );

const shot = (p, n) => p.screenshot({ path: `${shots}/${n}.png`, fullPage: true });
const btn = (p, n) => p.getByRole('button', { name: n, exact: true });
const comments = p => p.getByRole('button', { name: /^댓글(,|$)/ }).click();
// DEV=1 for a Vite dev server: React's development build also throws an error its boundary caught.
const caught = /nested too deep|Maximum call stack/;
const page = e => (process.env.DEV && caught.test(e.message) ? undefined : ok(false, 'page error ' + e.message));
for (const p of [g, m]) p.on('pageerror', page);
const auth = { Authorization: 'Bearer ' + (await jwt('guest', 'Admin!@12')) },
  made = new Set();
const T = Date.now().toString(36);
const idOf = p => p.url().match(/ai-artifacts\/([0-9a-f-]{36})/)?.[1];
const opened = (p, t) =>
  p.waitForURL(/ai-artifacts\/[0-9a-f-]{36}/).then(() => {
    made.add(idOf(p));
    return see(p.getByRole('heading', { name: t }));
  });
// A chart that lost its series still has a canvas, so look for coloured pixels in it.
const drawn = p =>
  p
    .waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      if (!canvas?.width) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let coloured = 0;
      for (let i = 0; i < data.length; i += 4)
        if (
          data[i + 3] > 60 &&
          Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 60
        )
          coloured += 1;
      return coloured > 500;
    })
    .then(
      () => true,
      () => false,
    );
try {
  // 1. a person writes a document from the hub
  await g.goto(web + '/dashboard');
  await g.getByRole('link', { name: '새로 만들기' }).first().click();
  await see(g.getByText('무엇을 만들까요?'));
  await shot(g, 'p-choose');
  await g.getByRole('link', { name: /문서/ }).last().click();
  await g.getByLabel('제목', { exact: true }).fill('사람 문서 ' + T);
  await g.getByLabel('본문 (마크다운)').fill(md);
  await see(g.locator('article table'));
  await shot(g, 'p-doc-new');
  await btn(g, '저장').click();
  ok(await opened(g, '사람 문서 ' + T), 'a person makes a document in the browser');
  const doc = idOf(g);
  // 2. sheet pasted from a spreadsheet
  await g.goto(web + '/ai-artifacts/new?kind=sheet');
  await g.getByLabel('제목', { exact: true }).fill('사람 시트 ' + T);
  await g.getByLabel('열 1 이름').evaluate(el => {
    const d = new DataTransfer();
    d.setData('text/plain', '지역\t매출\t코드\n서울\t1200\t007\n부산\t640\t008\n대구\t300\t009\n제주\t90\t010\n');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  });
  await shot(g, 'p-sheet-new');
  await btn(g, '저장').click();
  ok(
    (await opened(g, '사람 시트 ' + T)) &&
      (await g.getByRole('cell', { name: '007' }).count()) === 1 &&
      (await g.getByRole('cell', { name: '제주' }).count()) === 1,
    'a pasted table becomes a sheet',
  );
  // 3. charts typed by hand
  const charts = {};
  for (const [label, t] of [
    ['막대', 'bar'],
    ['선', 'line'],
    ['영역', 'area'],
    ['원형', 'pie'],
  ]) {
    await g.goto(web + '/ai-artifacts/new?kind=chart');
    await g.getByLabel('제목', { exact: true }).fill(label + ' ' + T);
    // Before the values, so the default bar chart is never drawn.
    await btn(g, label).click();
    let i = 0;
    for (const [a, b] of [
      ['1월', '1,200'],
      ['2월', '1,800'],
      ['3월', '1,500'],
    ]) {
      i++;
      await g.getByLabel(i + '행 1열', { exact: true }).fill(a);
      await g.getByLabel(i + '행 2열', { exact: true }).fill(b);
    }
    ok(await drawn(g), label + ' chart shows while typing');
    if (t === 'pie') {
      await g.waitForTimeout(1200);
      await shot(g, 'p-chart-new');
    }
    await btn(g, '저장').click();
    ok((await opened(g, label + ' ' + T)) && (await drawn(g)), label + ' chart is saved and drawn');
    await g.waitForTimeout(1200);
    await shot(g, 'p-chart-' + t);
    charts[t] = idOf(g);
  }
  // 4. web page
  await g.goto(web + '/ai-artifacts/new?kind=html');
  await g.getByLabel('제목', { exact: true }).fill('사람 웹 ' + T);
  await g.getByLabel('HTML 코드').fill(html);
  await btn(g, '미리보기 새로 고침').click();
  const f = g.frameLocator('iframe[title=artifact]').frameLocator('iframe');
  await f.locator('#b').click();
  ok((await f.locator('#o').textContent()) === '합계 24', 'the page preview runs');
  await shot(g, 'p-html-new');
  await btn(g, '저장').click();
  ok(await opened(g, '사람 웹 ' + T), 'a person makes a web page');
  // 5. share and comment
  await g.goto(web + '/ai-artifacts/' + doc);
  await btn(g, '팀원에게 공유').click();
  await g.getByLabel('이름 또는 팀 검색').fill('retshare');
  await btn(g, '검색').click();
  await btn(g, 'retshare 공유').click();
  ok(await see(btn(g, 'retshare 회수')), 'the owner shares it');
  await comments(g);
  await g.getByLabel(/^새 댓글/).fill('숫자 확인 부탁합니다 ' + T);
  await btn(g, '댓글 남기기').click();
  ok(await see(g.getByText('숫자 확인 부탁합니다 ' + T)), 'the owner comments');
  await m.goto(web + '/dashboard');
  await btn(m, '공유받음').click();
  ok(await see(m.getByText('사람 문서 ' + T)), 'the teammate finds it under shared');
  await m.goto(web + '/ai-artifacts/' + doc);
  await comments(m);
  ok(
    (await see(m.getByText('숫자 확인 부탁합니다 ' + T))) && (await m.locator('article table').count()) === 1,
    'the teammate sees the drawn document and the comment',
  );
  ok((await btn(m, '편집').count()) === 0, 'the teammate is not offered editing');
  await m
    .getByRole('button', { name: /답글/ })
    .first()
    .click()
    .catch(() => {});
  await m
    .locator('textarea')
    .first()
    .fill('확인했습니다 ' + T);
  await m.getByRole('button', { name: /답글/ }).last().click();
  ok(await see(m.locator('main').getByText('확인했습니다 ' + T)), 'the teammate replies');
  await shot(m, 'p-mate');
  // 6. edit in the browser while an AI edits too
  await g.reload();
  await comments(g);
  ok(await see(g.getByText('확인했습니다 ' + T)), 'the owner sees the reply');
  await btn(g, '편집').click();
  await g.getByLabel('본문 (마크다운)').fill('# 사람이 고침\n\n**매출(원)**은 10~20% 늘었습니다.');
  await g.getByRole('link', { name: '아티팩트 목록' }).click();
  await see(g.getByText('아티팩트 제목 검색'));
  await g.goBack();
  ok(
    (await see(g.getByText('저장하지 않은 내용을 이어서 씁니다.'))) &&
      (await g.getByLabel('본문 (마크다운)').inputValue()).startsWith('# 사람이 고침'),
    'unsaved text is still there after a look at the list',
  );
  await mcp('vm_update_artifact', { id: doc, expectedRevision: 1, content: { markdown: '# AI가 고침' } });
  await btn(g, '저장').click();
  ok(await see(g.getByText(/그 사이 다른 곳에서/)), 'a save over an AI edit is stopped, text kept');
  await shot(g, 'p-conflict');
  await btn(g, '이 내용으로 저장').click();
  ok(
    (await see(g.locator('article').getByRole('heading', { name: '사람이 고침' }))) && (await see(btn(g, '편집'))),
    'the second save goes through',
  );
  ok((await g.locator('article strong').textContent()) === '매출(원)', 'korean bold is drawn');
  await btn(g, '버전 기록').click();
  const kept = g.getByRole('region', { name: '버전 기록' });
  await kept.getByRole('button', { name: /^버전 2 / }).click();
  ok(await see(g.locator('article').getByRole('heading', { name: 'AI가 고침' })), 'the AI edit is in the history');
  await shot(g, 'p-history');
  await m.reload();
  ok(await see(m.locator('article').getByRole('heading', { name: '사람이 고침' })), 'the teammate sees the new version');
  const read = await mcp('vm_get_artifact', { id: doc });
  ok(read.revision === 3 && read.content.markdown.startsWith('# 사람이 고침'), 'the AI reads what the person wrote');
  // 7. edit sheet cell and a chart, narrow screen
  await g.goto(web + '/ai-artifacts/' + charts.bar);
  await btn(g, '편집').click();
  await g.getByLabel('2행 2열', { exact: true }).fill('99');
  await btn(g, '저장').click();
  ok(await see(g.getByRole('cell', { name: '99', exact: true })), 'a chart value is edited');
  const big = await fetch(api + '/ai-artifacts', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'document', title: '긴 문서 ' + T, content: { markdown: '가'.repeat(200000) } }),
  });
  if (big.status === 201) made.add((await big.clone().json()).id);
  ok(big.status === 201, 'a 200,000 character korean document is saved (' + big.status + ')');
  // 1,500 and 2,000 levels once froze the page and crashed the tab; 20,000 only failed to draw.
  for (const depth of [1500, 2000, 20000]) {
    const deep = await fetch(api + '/ai-artifacts', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'document',
        title: `깊은 문서 ${depth} ${T}`,
        content: { markdown: '>'.repeat(depth) + ' x' },
      }),
    });
    const deepId = (await deep.json()).id;
    made.add(deepId);
    await g.goto(web + '/ai-artifacts/' + deepId);
    const told = await see(g.getByText('이 내용은 화면에 그릴 수 없습니다.'));
    await btn(g, '편집').click();
    await g.getByLabel('본문 (마크다운)').fill('다시 그림');
    ok(
      told && (await see(g.locator('article p', { hasText: '다시 그림' }))),
      `a document ${depth} levels deep leaves the page usable`,
    );
    await btn(g, '취소').click();
    await btn(g, '버리기').click();
  }
  await g.setViewportSize({ width: 390, height: 844 });
  await g.goto(web + '/ai-artifacts/new?kind=chart');
  ok(
    (await see(g.getByLabel('제목', { exact: true }))) &&
      (await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
    'the editor fits a phone',
  );
  await shot(g, 'p-phone');
} catch (error) {
  ok(false, 'stopped: ' + error.message);
} finally {
  for (const id of made) {
    try {
      const now = await (await fetch(api + '/ai-artifacts/' + id, { headers: auth })).json();
      ok(
        (await fetch(`${api}/ai-artifacts/${id}?revision=${now.revision}`, { method: 'DELETE', headers: auth })).ok,
        'removed ' + now.title,
      );
    } catch (error) {
      ok(false, `not removed ${id}: ${error.message}`);
    }
  }
  await br.close();
}
process.exitCode = bad ? 1 : 0;
console.log(bad ? bad + ' failed' : 'all passed');
