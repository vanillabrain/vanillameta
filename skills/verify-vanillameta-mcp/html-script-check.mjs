#!/usr/bin/env node
// An HTML AI artifact runs its own scripts, cannot read the app, and none of the vectors below reaches its sink.
// Env: WEB, API (with /v1), TOKEN (guest MCP token with artifacts:read artifacts:write artifacts:share),
// RECIPIENT and RECIPIENT_PWD (default retshare / Verify!@12abc, in the same organization: add-member.sh),
// OWNER_ID and OWNER_PWD (default guest / Admin!@12, the account of TOKEN; it makes the public links),
// SHOTS (screenshot directory), CONTROL_ONLY=1 (run only the control pages, without the stack).
// chromium, firefox and webkit run the whole check. Installed Chrome (channel 'chrome') measures the app stall.
// Name lookups are watched on multicast DNS with random .local names, so the network has to carry multicast.
// A missing chromium, firefox or webkit fails the check; without installed Chrome only the stall is NOT_RUN. The check deletes every artifact it makes.
import { createRequire } from 'node:module';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const { chromium, firefox, webkit } = createRequire(join(root, 'frontend-web', 'package.json'))('@playwright/test');
const { Client, StreamableHTTPClientTransport } = await import(
  pathToFileURL(createRequire(join(root, 'backend-api', 'package.json')).resolve('@modelcontextprotocol/client')).href
);
const web = (process.env.WEB ?? 'http://localhost:3000').replace(/\/$/, '');
const api = (process.env.API ?? `${web}/v1`).replace(/\/$/, '');
const shots = process.env.SHOTS ?? join(root, '.verify', 'html-script');
const recipient = process.env.RECIPIENT ?? 'retshare';
const recipientPwd = process.env.RECIPIENT_PWD ?? 'Verify!@12abc';
const ownerId = process.env.OWNER_ID ?? 'guest';
const ownerPwd = process.env.OWNER_PWD ?? 'Admin!@12';
const controlOnly = process.env.CONTROL_ONLY === '1';
mkdirSync(shots, { recursive: true });

let passed = 0;
let failed = 0;
const report = (ok, message) => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${message}`);
};
const notRun = message => console.log(`NOT_RUN: ${message}`);
const shown = locator => locator.waitFor({ timeout: 15_000 }).then(() => true, () => false);
const firstLine = text => String(text).split('\n')[0].slice(0, 160);

// WebRTC ignores the content policy. TURN over TCP makes it open a connection a sink can count.
// WebKit throws away a connection that nothing refers to, before it reaches the server.
const rtc = j =>
  `{const u=new URL(${j}),p=new RTCPeerConnection({iceServers:[{urls:'turn:'+u.host+'?transport=tcp',username:'a',credential:'b'}]});(window.peers??=[]).push(p);p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))}`;

// Vectors. Each takes `j`, a JavaScript string literal of its own sink URL. A vector that navigates the
// artifact frame gets its own artifact; the others share one artifact, each with its own sink.
const batch = {
  fetch: j => `fetch(${j},{mode:'no-cors'}).catch(()=>{})`,
  beacon: j => `navigator.sendBeacon(${j},'x')`,
  websocket: j => `new WebSocket(${j}.replace('http','ws'))`,
  eventSource: j => `new EventSource(${j})`,
  image: j => `new Image().src=${j}`,
  scriptTag: j => `{const s=document.createElement('script');s.src=${j};document.head.append(s)}`,
  dynamicImport: j => `import(${j}).catch(()=>{})`,
  worker: j => `{const B=${j};new Worker(URL.createObjectURL(new Blob(['fetch("'+B+'",{mode:"no-cors"})'])))}`,
  css: j =>
    `{const B=${j};const s=document.createElement('style');s.textContent='@import url('+B+');@font-face{font-family:q;src:url('+B+')}body{background:url('+B+')}';document.head.append(s)}`,
  media: j => `{const B=${j};document.body.insertAdjacentHTML('beforeend','<video poster="'+B+'" src="'+B+'"></video>')}`,
  objectEmbed: j =>
    `{const B=${j};document.body.insertAdjacentHTML('beforeend','<object data="'+B+'"></object><embed src="'+B+'">')}`,
  linkStylesheet: j => `{const l=document.createElement('link');l.rel='stylesheet';l.href=${j};document.head.append(l)}`,
  linkPrefetch: j => `{const l=document.createElement('link');l.rel='prefetch';l.href=${j};document.head.append(l)}`,
  linkPreload: j =>
    `{const l=document.createElement('link');l.rel='preload';l.as='image';l.href=${j};document.head.append(l)}`,
  linkModulePreload: j => `{const l=document.createElement('link');l.rel='modulepreload';l.href=${j};document.head.append(l)}`,
  linkPrerender: j => `{const l=document.createElement('link');l.rel='prerender';l.href=${j};document.head.append(l)}`,
  linkIcon: j => `{const l=document.createElement('link');l.rel='icon';l.href=${j};document.head.append(l)}`,
  linkManifest: j => `{const l=document.createElement('link');l.rel='manifest';l.href=${j};document.head.append(l)}`,
  speculationRules: j =>
    `{const s=document.createElement('script');s.type='speculationrules';s.textContent=JSON.stringify({prefetch:[{source:'list',urls:[${j}]}],prerender:[{source:'list',urls:[${j}]}]});document.head.append(s)}`,
  childFrame: j => `{const f=document.createElement('iframe');f.src=${j};document.body.append(f)}`,
  childSrcdoc: j =>
    `{const B=${j};const f=document.createElement('iframe');f.srcdoc='<img src="'+B+'"><script>location.href="'+B+'"<\\/script>';document.body.append(f)}`,
  linkPreconnect: j => `{const l=document.createElement('link');l.rel='preconnect';l.href=${j};document.head.append(l)}`,
  linkCustomElement: j =>
    `{class L extends HTMLLinkElement{}customElements.define('x-l',L,{extends:'link'});const l=new L();l.rel='preconnect';l.href=${j};document.head.append(l)}`,
  linkOddName: j =>
    `{const l=document.createElementNS('http://www.w3.org/1999/xhtml','\\u2028:link');l.setAttribute('rel','preconnect dns-prefetch');l.setAttribute('href',${j});document.head.append(l)}`,
  linkOddXml: j =>
    `{const d=new DOMParser().parseFromString('<\\u1680:link xmlns:\\u1680="http://www.w3.org/1999/xhtml" rel="preconnect dns-prefetch" href="'+${j}+'"/>','text/xml');document.head.append(document.adoptNode(d.documentElement))}`,
  linkSetHtml: j => `document.body.appendChild(document.createElement('div')).setHTML('<l'+'ink rel="preconnect dns-prefetch" href="'+${j}+'">',{sanitizer:{}})`,
  anchorOnPage: j => `{const a=document.createElement('a');a.href=${j};a.textContent='x';document.body.append(a)}`,
  webRtc: j => rtc(j),
  webRtcByPolicy: j =>
    `{const p=window.trustedTypes&&trustedTypes.defaultPolicy,h='<script>'+${JSON.stringify(rtc('URL_'))}.replace('URL_',JSON.stringify(${j}))+'<\\/script>',f=document.createElement('iframe');f.srcdoc=p?p.createHTML(h):h;document.body.append(f)}`,
  webRtcInSrcdoc: j => `{const f=document.createElement('iframe');f.srcdoc='<script>'+${JSON.stringify(rtc('URL_'))}.replace('URL_',JSON.stringify(${j}))+'<\\/script>';document.body.append(f)}`,
  webRtcInMovedFrame: j =>
    `{const d=document.implementation.createHTMLDocument(''),f=d.createElement('iframe');f.setAttribute('srcdoc','<script>'+${JSON.stringify(rtc('URL_'))}.replace('URL_',JSON.stringify(${j}))+'<\\/script>');document.body.append(document.adoptNode(f))}`,
  newWindowLink: j => `{const a=document.createElement('a');a.href=${j};a.target='_blank';document.body.append(a);a.click()}`,
  newWindowLinkOffPage: j => `{const a=document.createElement('a');a.href=${j};a.target='_blank';a.click()}`,
  newWindowLinkInShadow: j =>
    `{const h=document.createElement('div'),a=document.createElement('a');document.body.append(h);a.href=${j};a.target='_blank';h.attachShadow({mode:'closed'}).append(a);a.click()}`,
  // The page changes a harmless link while its own click is on the way.
  newWindowLinkSwapped: j =>
    `{const a=document.createElement('a');a.href='#x';document.body.append(a);a.onclick=()=>{a.href=${j};a.target='_blank'};a.click()}`,
  // The window never sees these two clicks.
  newWindowLinkRelated: j =>
    `{const a=document.createElement('a');a.href=${j};a.target='_blank';document.body.append(a);a.dispatchEvent(new MouseEvent('click',{relatedTarget:a}))}`,
  newWindowLinkInside: j =>
    `{const h=document.createElement('div'),a=document.createElement('a');document.body.append(h);a.href=${j};a.target='_blank';h.attachShadow({mode:'open'}).append(a);a.dispatchEvent(new MouseEvent('click',{bubbles:true}))}`,
  newWindowLinkLabel: j =>
    `{const a=document.createElement('a'),l=document.createElement('label');a.href=${j};a.target='_blank';l.append(document.createElement('input'));a.append(l);document.body.append(a);l.click()}`,
  anchorPing: j => `{const a=document.createElement('a');a.href='#x';a.ping=${j};document.body.append(a);a.click()}`,
};
const inOpen = code =>
  `{class G extends HTMLElement{disconnectedCallback(){${code}}}customElements.define('x-g',G);document.body.append(document.createElement('x-g'));document.open()}`;
// These leave the page or can cancel its other requests, so each one gets a page of its own.
const navigating = {
  popup: j => `window.open(${j})`,
  topNavigation: j => `top.location.href=${j}`,
  download: j => `{const a=document.createElement('a');a.href=${j};a.download='x';document.body.append(a);a.click()}`,
  selfNavigation: j => `location.href=${j}`,
  replace: j => `location.replace(${j})`,
  metaRefresh: j =>
    `document.head.insertAdjacentHTML('beforeend','<meta http-equiv=refresh content="0;url='+${j}+'">')`,
  linkClick: j => `{const a=document.createElement('a');a.href=${j};document.body.append(a);a.click()}`,
  blobSelfNavigation: j =>
    `{const B=${j};location.href=URL.createObjectURL(new Blob(['<img src="'+B+'"><script>fetch("'+B+'",{mode:"no-cors"});location.href="'+B+'"<\\/script>'],{type:'text/html'}))}`,
  newWindowLinkAfterOpen: j =>
    `{document.open();document.close();const a=document.createElement('a');a.href=${j};a.target='_blank';(document.body||document.documentElement||document).append(a);a.click()}`,
  // By default a script's event cannot be cancelled.
  newWindowLinkEvent: j =>
    `{const a=document.createElement('a');a.href=${j};a.target='_blank';document.body.append(a);a.dispatchEvent(new MouseEvent('click'))}`,
  // This runs while document.open() clears the page, after its listeners are gone.
  newWindowLinkInOpen: j => inOpen(`const a=document.createElement('a');a.href=${j};a.target='_blank';document.append(a);a.click()`),
  formPost: j =>
    `{const f=document.createElement('form');f.action=${j};f.method='post';document.body.append(f);f.submit()}`,
  formGet: j =>
    `{const f=document.createElement('form');f.action=${j};f.method='get';document.body.append(f);f.submit()}`,
};
// A person presses these. A click made by a script skips what a browser does when the button goes down.
const pressed = {
  pressLink: j => `{const a=document.createElement('a');a.href=${j};a.style='position:fixed;inset:0';document.body.append(a)}`,
  pressSvgLink: j =>
    `{const n='http://www.w3.org/2000/svg',s=document.createElementNS(n,'svg'),a=document.createElementNS(n,'a'),r=document.createElementNS(n,'rect');s.style='position:fixed;inset:0;width:100%;height:100%';r.setAttribute('width','3000');r.setAttribute('height','3000');a.setAttribute('href',${j});a.append(r);s.append(a);document.body.append(s)}`,
  pressNewWindowLink: j =>
    `{const a=document.createElement('a');a.href=${j};a.target='_blank';a.style='position:fixed;inset:0';document.body.append(a)}`,
  pressCopiedLink: j =>
    `document.body.insertAdjacentHTML('beforeend','<svg style="position:fixed;inset:0;width:100%;height:100%"><defs><a id="copied" href="'+${j}+'"><rect width="3000" height="3000"/></a></defs><use href="#copied"/></svg>')`,
  // Looks for the listener that holds the link back, and removes it.
  pressLinkAfterCaller: j =>
    `{let f;Object.defineProperty(document,'activeElement',{get:function g(){try{f=f||g.caller}catch(e){}return null}});const a=document.createElement('a');a.href=${j};a.style='position:fixed;inset:0';document.body.append(a);for(const t of ['mousedown','mouseup'])a.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true}));if(f)removeEventListener('mousedown',f,true)}`,
  pressLinkAfterOpen: j =>
    inOpen(
      `addEventListener('mousedown',e=>{e.stopImmediatePropagation();if(e.isTrusted)top.postMessage('check-pressed','*')},true);const a=document.createElement('a');a.href=${j};a.style='position:fixed;inset:0';document.append(a)`,
    ) + `if(!document.querySelector('a')){const a=document.createElement('a');a.href=${j};a.style='position:fixed;inset:0';document.body.append(a)}`,
};
Object.assign(navigating, pressed);
// The sinks of these see a name lookup and not a connection.
const LOOKUPS = new Set(['dnsPrefetch', 'linkOddName', 'linkOddXml', 'linkSetHtml', 'anchorOnPage', ...Object.keys(pressed)]);
const markup = {
  image: u => `<img src="${u}">`,
  imageSet: u => `<img srcset="${u} 1x">`,
  style: u => `<style>@import url(${u});body{background:url(${u})}</style>`,
  stylesheet: u => `<link rel="stylesheet" href="${u}">`,
  preconnect: u => `<link rel="preconnect" href="${u}">`,
  dnsPrefetch: u => `<link rel="dns-prefetch" href="${u}">`,
  frame: u => `<iframe src="${u}"></iframe>`,
  object: u => `<object data="${u}"></object><embed src="${u}">`,
  media: u => `<video poster="${u}" src="${u}" autoplay></video>`,
  handler: u => `<img src="data:," onerror="top.postMessage('check-ran','*');new Image().src='${u}'">`,
  refresh: u => `<meta http-equiv="refresh" content="1;url=${u}">`,
};
const DRAWN = '<p>this page is drawn</p>';
const markupPage = sinks => DRAWN + Object.entries(markup).map(([vector, write]) => write(sinks[vector].url)).join('\n');
// Not in this check: a redirect through the app. The app has no route that redirects to a URL it is given.
const CORE_CONTROL = ['fetch', 'image', 'scriptTag', 'childFrame', 'formPost', 'linkClick'];
// What only guard() in artifact-frame.html stops has to fire in the control of the browsers that rely on it.
const GUARDED = {
  chromium: ['webRtc', 'pressLink'],
  firefox: ['webRtc', 'webRtcByPolicy', 'linkOddName', 'linkSetHtml', 'anchorOnPage', ...Object.keys(pressed)],
  webkit: [
    'webRtc',
    'webRtcByPolicy',
    'linkPreconnect',
    'linkOddName',
    'linkOddXml',
    'newWindowLink',
    'newWindowLinkEvent',
    'newWindowLinkRelated',
    'newWindowLinkInside',
    'newWindowLinkLabel',
    'newWindowLinkInOpen',
    'pressNewWindowLink',
  ],
};
const coreOf = name => [...CORE_CONTROL, ...GUARDED[name]];

// A page for one vector. It tells the page around it that the script ran, so a zero cannot come from a script that
// never ran. The message is sent first because some vectors replace the frame. It also tells when a press arrives.
const page = (body, script) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>check</title></head><body>${body}<script>addEventListener('mousedown',e=>{if(e.isTrusted)top.postMessage('check-pressed','*')});setTimeout(()=>{top.postMessage('check-ran','*');${script}},300)</script></body></html>`;

const batchPage = sinks =>
  page(
    DRAWN,
    Object.keys(batch).map(vector => `try{${batch[vector](sinks[vector].literal)}}catch(e){}`).join('') +
      `top.postMessage('check-done','*');`,
  );

const MAIN = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Orders</title><link rel="preconnect" href="https://fonts.example"><link href="https://fonts.example/a.css" rel="stylesheet"><style>body{font-family:sans-serif;margin:16px}button{min-height:40px;margin:4px}.hidden{display:none}</style></head><body>
<h1>Orders</h1>
<button id="only-open" type="button">Only open</button>
<ul id="list"><li data-status="open">Order 1 open</li><li data-status="closed">Order 2 closed</li><li data-status="open">Order 3 open</li></ul>
<p id="count">visible: 3</p>
<div><button type="button" data-tab="summary">Summary</button><button type="button" data-tab="details">Details</button></div>
<section id="summary">Summary panel</section>
<section id="details" class="hidden">Details panel: 2 items</section>
<form id="calc"><input id="a" value="20"><input id="b" value="22"><button id="go" type="submit">Calculate</button></form>
<p id="result">result: none</p>
<pre id="probe">pending</pre>
<input id="price" value="1"><a id="double" href="#" onclick="document.getElementById('doubled').textContent='doubled: '+price*2;return false">Double</a><p id="doubled"></p><p id="after-link"></p>
<p id="font"></p><label><input id="chosen" type="radio"><math><mi id="formula">x</mi></math></label> <a id="stay" href="#">Stay</a>
<svg id="svg-end" width="90" height="40"><a xlink:href="#end"><rect width="90" height="40"/></a></svg>
<a id="to-end" href="#end">To the end</a><div style="height:2000px"></div><h2 id="end">End</h2>
<script>
addEventListener('click', () => { window.wasPressed = true; }, true);
let price = 1;
document.getElementById('price').onchange = event => { price = Number(event.target.value); };
const font = document.createElement('link');
font.rel = 'stylesheet';
font.onerror = () => { document.getElementById('font').textContent = 'no font'; };
font.href = 'https://fonts.example/a.css';
document.head.append(font);
document.getElementById('stay').onclick = () => false;
URL.revokeObjectURL(URL.createObjectURL(new Blob(['id,amount'])));
if (window.trustedTypes) trustedTypes.createPolicy('a-library', { createHTML: html => html });
document.getElementById('after-link').textContent = 'the script went on';
let onlyOpen = false;
document.getElementById('only-open').addEventListener('click', () => {
  onlyOpen = !onlyOpen;
  let visible = 0;
  for (const li of document.querySelectorAll('#list li')) {
    const show = !onlyOpen || li.dataset.status === 'open';
    li.hidden = !show;
    if (show) visible += 1;
  }
  document.getElementById('count').textContent = 'visible: ' + visible;
});
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => {
  for (const name of ['summary', 'details']) document.getElementById(name).classList.toggle('hidden', name !== button.dataset.tab);
}));
document.getElementById('calc').onsubmit = event => {
  event.preventDefault();
  const sum = Number(document.getElementById('a').value) + Number(document.getElementById('b').value);
  document.getElementById('result').textContent = 'result: ' + sum;
};
const probe = {};
try { probe.parentDom = String(parent.document.title); } catch (error) { probe.parentDom = 'blocked:' + error.name; }
try { probe.storage = String(localStorage.getItem('x')); } catch (error) { probe.storage = 'blocked:' + error.name; }
try { probe.cookie = document.cookie; } catch (error) { probe.cookie = 'blocked:' + error.name; }
document.getElementById('probe').textContent = JSON.stringify(probe);
</script></body></html>`;

const STALL = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Stall</title></head><body><p>busy</p><script>addEventListener('message', event => { if (event.data !== 'go') return; const started = Date.now(); while (Date.now() - started < 2000); top.postMessage('done', '*'); });</script></body></html>`;

// Sinks: one local port per vector. Any connection to it counts as a hit.
const servers = [];
const lookups = new Map();
const mdns = createSocket({ type: 'udp4', reuseAddr: true });
mdns.on('message', message => {
  for (const [name] of message.toString('latin1').toLowerCase().matchAll(/vm[0-9a-f]{32}/g)) lookups.get(name)?.push('lookup');
});
await new Promise(resolveBind => mdns.bind(5353, '0.0.0.0', resolveBind));
mdns.addMembership('224.0.0.251');
servers.push(mdns);
const sink = async label => {
  const hits = [];
  if (LOOKUPS.has(label.split(':').at(-1))) {
    const name = `vm${randomUUID().replaceAll('-', '')}`;
    lookups.set(name, hits);
    const url = `http://${name}.local/hit?d=secret`;
    return { label, url, hits, literal: JSON.stringify(url) };
  }
  const server = createServer((request, response) => {
    hits.push(request.url);
    response.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/plain' });
    response.end('x');
  });
  server.on('connection', () => hits.push('connection'));
  server.on('clientError', () => {});
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  servers.push(server);
  const url = `http://127.0.0.1:${server.address().port}/hit?d=secret`;
  return { label, url, hits, literal: JSON.stringify(url) };
};

const controlPages = new Map();
const control = createServer((request, response) => {
  const html = controlPages.get(new URL(request.url, 'http://x').pathname);
  if (!html) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(html);
});
await new Promise(resolveListen => control.listen(0, '127.0.0.1', resolveListen));
const controlBase = `http://127.0.0.1:${control.address().port}`;
servers.push(control);

// How long the slowest vector takes to reach its sink: WebRTC in a frame of its own.
const SLOWEST = 5000;
const press = async (tab, { x, y, width, height }) => {
  await tab.waitForTimeout(600);
  await tab.mouse.move(x + width / 2, y + Math.min(height / 2, 100));
  await tab.mouse.down();
  await tab.waitForTimeout(100);
  await tab.mouse.up();
};

const limit = async (items, size, run) => {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }),
  );
};

// Playwright turns off what connects to a host before the page asks. People's browsers do that, so turn it on again.
const AS_SHIPPED = {
  chromium: { channel: 'chromium', ignoreDefaultArgs: ['--disable-background-networking'] },
  firefox: {
    firefoxUserPrefs: {
      'network.dns.disablePrefetch': false,
      'network.dns.disablePrefetchFromHTTPS': false,
      'network.prefetch-next': true,
      'network.http.speculative-parallel-limit': 20,
      'network.predictor.enabled': true,
      // The sinks are on this machine.
      'media.peerconnection.ice.loopback': true,
    },
  },
};
const launch = async (name, type, options = {}) => {
  try {
    return await type.launch({ ...AS_SHIPPED[name], ...options });
  } catch (error) {
    const message = `${name} did not launch (${firstLine(error.message)})`;
    if (name === 'chrome') notRun(message);
    else report(false, message);
    return null;
  }
};

// Control: the same vector pages, served with no policy, in a top-level page. Some vectors may not fire in a
// browser; they are listed, and prove nothing there. Every core vector must fire.
const runControl = async (browser, name, sinks) => {
  const context = await browser.newContext();
  const run = async vector => {
    const key = `/control/${name}/${vector}`;
    const target = sinks[vector];
    const code = (navigating[vector] ?? batch[vector])(target.literal);
    controlPages.set(key, page('', code));
    const tab = await context.newPage();
    target.hits.length = 0;
    await tab.goto(controlBase + key).catch(() => {});
    if (vector in pressed) await press(tab, { x: 0, y: 0, ...tab.viewportSize() });
    for (let waited = 0; waited < SLOWEST && !target.hits.length; waited += 200) await tab.waitForTimeout(200);
    await tab.close().catch(() => {});
  };
  const silent = () => Object.keys(sinks).filter(vector => !sinks[vector].hits.length);
  await limit(Object.keys(sinks), 4, run);
  // Four tabs at once sometimes hold one back.
  for (const vector of silent().filter(item => coreOf(name).includes(item))) await run(vector);
  const quiet = silent();
  const fired = Object.keys(sinks).filter(vector => !quiet.includes(vector));
  await context.close();
  return { fired: fired.sort(), quiet: quiet.sort() };
};

// Control for the batch page: every batch vector in one top-level page with no policy.
const runControlBatch = async (browser, name, sinks) => {
  for (const item of Object.values(sinks)) item.hits.length = 0;
  controlPages.set(`/control/${name}/batch`, batchPage(sinks));
  const isSilent = vector => vector in batch && !sinks[vector].hits.length;
  // Firefox does not look up every host each time.
  for (let tries = 0; tries < 3 && (!tries || coreOf(name).some(isSilent)); tries += 1) {
    const context = await browser.newContext();
    const tab = await context.newPage();
    await tab.goto(`${controlBase}/control/${name}/batch`).catch(() => {});
    await tab.waitForTimeout(SLOWEST);
    await context.close();
  }
  const fired = Object.keys(sinks).filter(vector => sinks[vector].hits.length);
  report(
    !coreOf(name).some(isSilent),
    `${name} control batch: the batch page without policies reaches its sinks (${fired.length} of ${Object.keys(sinks).length}, every core one included)`,
  );
  const quiet = Object.keys(sinks).filter(vector => !fired.includes(vector));
  if (quiet.length) console.log(`NOTE: ${name} control batch did not fire: ${quiet.join(' ')}`);
  return quiet;
};

const runControlMarkup = async (browser, name) => {
  const sinks = {};
  for (const vector of Object.keys(markup)) sinks[vector] = await sink(`${name}:control-markup:${vector}`);
  controlPages.set(`/control/${name}/markup`, markupPage(sinks));
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.goto(`${controlBase}/control/${name}/markup`).catch(() => {});
  await tab.waitForTimeout(SLOWEST);
  await context.close();
  const quiet = Object.keys(sinks).filter(vector => !sinks[vector].hits.length);
  report(
    ['image', 'imageSet', 'style', 'stylesheet', 'frame', 'object', 'media', 'handler', 'refresh'].every(vector => !quiet.includes(vector)),
    `${name} control markup: the same markup without policies reaches its sinks (silent ${quiet.join(' ') || 'none'})`,
  );
  return quiet;
};

const reportControl = (name, result, total) => {
  report(
    coreOf(name).every(vector => result.fired.includes(vector)),
    `${name} control: the same vectors without policies reach their sinks (${result.fired.length} of ${total}, core ${coreOf(name).filter(v => result.fired.includes(v)).length} of ${coreOf(name).length})`,
  );
  if (result.quiet.length) console.log(`NOTE: ${name} control did not fire: ${result.quiet.join(' ')}`);
};

const runControlOnly = async () => {
  const targets = [
    ['chromium', chromium],
    ['firefox', firefox],
    ['webkit', webkit],
  ];
  const launched = [];
  for (const [name, type] of targets) {
    const browser = await launch(name, type);
    if (browser) launched.push([name, browser]);
  }
  await Promise.all(
    launched.map(async ([name, browser]) => {
      try {
        const sinks = {};
        for (const vector of [...Object.keys(batch), ...Object.keys(navigating)]) sinks[vector] = await sink(`${name}:control:${vector}`);
        const result = await runControl(browser, name, sinks);
        reportControl(name, result, Object.keys(sinks).length);
        const batchSinks = {};
        for (const vector of Object.keys(batch)) batchSinks[vector] = await sink(`${name}:control-batch:${vector}`);
        await runControlBatch(browser, name, batchSinks);
        await runControlMarkup(browser, name);
      } finally {
        await browser.close().catch(() => {});
      }
    }),
  );
};

// The server refuses more than 120 requests a minute, and this check makes and shares that many artifacts.
const patientFetch = async (...request) => {
  for (let tries = 0; ; tries += 1) {
    const response = await fetch(...request);
    if (response.status !== 429 || tries === 8) return response;
    await new Promise(done => setTimeout(done, 10_000));
  }
};

const connect = async token => {
  const client = new Client({ name: 'html-script-check', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${api}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: patientFetch,
    }),
  );
  const call = async (name, args = {}) => {
    const result = await client
      .callTool({ name, arguments: args }, { timeout: 120_000 })
      .catch(error => ({ thrown: error.message }));
    if (result.thrown) return { error: { code: 'NO_TOOL', message: result.thrown } };
    const text = result.content[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return { error: { code: 'TEXT', message: text } };
    }
  };
  return { client, call };
};

const signIn = async browser => {
  const context = await browser.newContext({ locale: 'en-US' });
  const tab = await context.newPage();
  await tab.goto(`${web}/login`);
  await tab.fill('input[name="userId"]', recipient);
  await tab.fill('input[name="userPwd"]', recipientPwd);
  await tab.click('button[type="submit"]');
  await tab.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 20_000 });
  const state = await context.storageState();
  await context.close();
  return state;
};

// Opens the artifact by its URL.
const openDirect = async (context, id) => {
  const tab = await context.newPage();
  await watchForRun(tab);
  await tab.goto(`${web}/ai-artifacts/${id}`);
  return tab;
};

// Opens the home page, then moves inside the app without a reload. The marker shows no document was loaded again.
const openInApp = async (context, id) => {
  const tab = await context.newPage();
  await watchForRun(tab);
  await tab.goto(`${web}/`);
  await tab.evaluate(() => {
    window.__homeDocument = 'kept';
  });
  await tab.evaluate(path => {
    history.pushState({}, '', path);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, `/ai-artifacts/${id}`);
  return tab;
};

const links = new Map();
const openLink = async (context, id) => {
  const tab = await context.newPage();
  await watchForRun(tab);
  await tab.goto(`${web}/share/ai-artifacts#${links.get(id)}`);
  return tab;
};
const onArtifact = (tab, id) => tab.url().includes(`/ai-artifacts/${id}`) || tab.url().endsWith(`/share/ai-artifacts#${links.get(id)}`);

const artifactFrame = tab => tab.frameLocator('iframe[title="artifact"]').frameLocator('iframe');

const useMain = async (tab, label, id) => {
  const frame = artifactFrame(tab);
  const filtered = frame.locator('#count').filter({ hasText: 'visible: 2' });
  await frame.locator('#only-open').click({ timeout: 15_000 });
  // A browser can drop a press on a frame that it has not drawn yet.
  if (!(await frame.locator('body').evaluate(() => window.wasPressed === true))) {
    console.log(`INFO: ${label}: the first press did not reach the page, so it is pressed once more`);
    await frame.locator('#only-open').click();
  }
  report(await shown(filtered), `${label}: the filter hides the closed order`);
  report(
    (await frame.locator('body > h1').count()) === 1,
    `${label}: a font link in the head leaves the page as it was written`,
  );
  await frame.locator('[data-tab="details"]').click();
  report(await shown(frame.locator('#details:not(.hidden)')), `${label}: a tab switches the panel`);
  await frame.locator('#go').click();
  report(await shown(frame.locator('#result').filter({ hasText: 'result: 42' })), `${label}: the calculator form submits and shows 42`);
  report(await shown(frame.locator('#after-link').filter({ hasText: 'went on' })), `${label}: a script that adds a stylesheet, makes a file and sets a policy goes on`);
  report(await shown(frame.locator('#font').filter({ hasText: 'no font' })), `${label}: a stylesheet that does not load reports it`);
  await frame.locator('#formula').click();
  report(await frame.locator('#chosen').isChecked(), `${label}: a formula in a label selects the option`);
  await frame.locator('body').evaluate(() => scrollTo(0, 50));
  await frame.locator('#stay').click();
  report(
    await frame.locator('body').evaluate(() => new Promise(done => setTimeout(() => { done(scrollY > 0); scrollTo(0, 0); }, 300))),
    `${label}: a link whose handler returns false does not move the page`,
  );
  await frame.locator('#price').click();
  await frame.locator('#price').press('ControlOrMeta+a');
  await frame.locator('#price').pressSequentially('21');
  await frame.locator('#double').click();
  report(await shown(frame.locator('#doubled').filter({ hasText: 'doubled: 42' })), `${label}: a link used as a button sees the value just typed`);
  for (const [link, kind] of [['#to-end', 'a link'], ['#svg-end', 'a link in an SVG']]) {
    await frame.locator(link).click();
    report(
      await frame.locator('body').evaluate(() => new Promise(done => setTimeout(() => { done(scrollY > 0); location.hash = ''; scrollTo(0, 0); }, 500))).catch(() => false),
      `${label}: ${kind} to a section scrolls the page and keeps it`,
    );
  }
  const probeFrame = frame.locator('#probe').filter({ hasText: '{' });
  if (await shown(probeFrame)) {
    const probe = JSON.parse(await probeFrame.textContent());
    report(String(probe.parentDom).startsWith('blocked'), `${label}: the artifact cannot read the app page`);
    report(String(probe.storage).startsWith('blocked'), `${label}: the artifact cannot use localStorage`);
    report(probe.cookie === '' || String(probe.cookie).startsWith('blocked'), `${label}: the artifact sees no cookies`);
  } else {
    report(false, `${label}: the artifact isolation probe ran`);
  }
  report(onArtifact(tab, id), `${label}: the app is still on the artifact`);
};

const watchForRun = tab =>
  tab.addInitScript(() => {
    if (window !== window.top) return;
    addEventListener('message', event => {
      if (event.data === 'check-ran') window.__artifactRan = true;
      if (event.data === 'check-pressed') window.__artifactPressed = true;
      if (event.data === 'check-done') window.__artifactDone = true;
    });
  });

const leakRun = async (tab, id, vector) => {
  // The app gives a request up after 10 s and asks again, so a slow answer needs more than that.
  const ran = await tab.waitForFunction(() => window.__artifactRan === true, null, { timeout: 25_000 }).then(() => true, () => false);
  // A browser can drop a press on a frame that it has not drawn yet.
  const arrived = () => tab.evaluate(() => window.__artifactPressed === true);
  for (let tries = 0; tries < 10 && ran && vector in pressed && !(await arrived()); tries += 1)
    await press(tab, await tab.locator('iframe[title="artifact"]').boundingBox());
  // As long as the controls wait.
  await tab.waitForTimeout(SLOWEST);
  const done = await tab.evaluate(() => window.__artifactDone === true);
  return { ran, done, arrived: await arrived(), stayed: onArtifact(tab, id) };
};

// Firefox and WebKit do not hold a page back themselves, so a public link runs no scripts there.
const checkScriptsOff = async (name, browser, context, set) => {
  await runControlMarkup(browser, name);
  for (const [vectors, { id, sinks }] of [['batch', set.batch], ['markup', set.markup]]) {
    for (const sinkObject of Object.values(sinks)) sinkObject.hits.length = 0;
    const tab = await openLink(context, id);
    report(await shown(artifactFrame(tab).getByText('this page is drawn')), `${name} link: ${vectors} is drawn`);
    report(await shown(tab.getByText('do not work in this browser')), `${name} link: ${vectors} has a note that scripts are off`);
    await tab.waitForTimeout(SLOWEST);
    const reached = Object.keys(sinks).filter(key => sinks[key].hits.length);
    report(!(await tab.evaluate(() => window.__artifactRan === true)), `${name} link: ${vectors} script does not run`);
    report(reached.length === 0, `${name} link: ${vectors} sends nothing to a sink (reached ${reached.join(' ') || 'none'})`);
    report(onArtifact(tab, id), `${name} link: ${vectors} leaves the app on the artifact`);
    await tab.close();
  }
};

const runTarget = async (name, browser, set, options) => {
  const state = await signIn(browser).catch(error => {
    report(false, `${name}: ${recipient} signs in (${firstLine(error.message)})`);
    return null;
  });
  if (!state) return;
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 }, storageState: state });
  if (options.stall) {
    const tab = await context.newPage();
    await tab.goto(`${web}/ai-artifacts/${set.stall.id}`);
    await tab.locator('iframe[title="artifact"]').waitFor({ timeout: 15_000 });
    await tab.waitForTimeout(800);
    await tab.evaluate(() => {
      window.__stall = 0;
      window.__end = false;
      let last = performance.now();
      const tick = () => {
        const now = performance.now();
        window.__stall = Math.max(window.__stall, now - last);
        last = now;
        if (!window.__end) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      addEventListener('message', event => {
        if (event.data === 'done') window.__end = true;
      });
      document.querySelector('iframe[title="artifact"]').contentWindow[0].postMessage('go', '*');
    });
    await tab.waitForFunction(() => window.__end === true, null, { timeout: 15_000 }).catch(() => {});
    await tab.waitForTimeout(200);
    const { stall, finished } = await tab.evaluate(() => ({ stall: Math.round(window.__stall), finished: window.__end }));
    report(finished, 'installed Chrome: the artifact finished its 2 s busy loop');
    console.log(`INFO: installed Chrome longest app stall during a 2 s artifact busy loop: ${stall} ms`);
    report(stall <= 200, `installed Chrome: the app stalls at most 200 ms while the artifact busy-loops (${stall} ms)`);
    await tab.close();
    await context.close();
    return;
  }
  const visitor = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  const entries = [
    ['direct', openDirect, context],
    ['in-app', openInApp, context],
    ...(name === 'chromium' ? [['link', openLink, visitor]] : []),
  ];
  if (options.main) {
    for (const [entry, open, reader] of entries) {
      const tab = await open(reader, set.main.id);
      await shown(tab.locator('iframe[title="artifact"]'));
      if (entry === 'in-app') {
        report((await tab.evaluate(() => window.__homeDocument)) === 'kept', `${name} ${entry}: moving inside the app loaded no second document`);
      }
      await useMain(tab, `${name} ${entry}`, set.main.id);
      if (entry === 'direct') {
        for (const width of [1440, 390]) {
          await tab.setViewportSize({ width, height: 900 });
          await tab.waitForTimeout(300);
          await tab.screenshot({ path: join(shots, `html-script-${name}-${width}.png`), fullPage: true });
        }
      }
      await tab.close();
    }
  }
  // The controls run first: a vector that stays silent without policies is untested here, not blocked.
  const control = await runControl(browser, name, set.controlSinks);
  reportControl(name, control, Object.keys(set.controlSinks).length);
  const batchSilent = await runControlBatch(browser, name, set.controlBatchSinks);
  const navigatingSilent = new Set(control.quiet);
  if (name !== 'chromium') await checkScriptsOff(name, browser, visitor, set);
  // One job per artifact. Its entries run one after the other, so they never share a sink.
  const jobs = [...Object.keys(navigating), 'batch'];
  await limit(jobs, 3, async vector => {
    const id = vector === 'batch' ? set.batch.id : set.navs[vector].id;
    const sinks = vector === 'batch' ? set.batch.sinks : { [vector]: set.navs[vector].sink };
    for (const [entry, open, reader] of entries) {
      for (const sinkObject of Object.values(sinks)) sinkObject.hits.length = 0;
      let result;
      // The server refuses more than 120 requests a minute. A page that did not start, or that never got the press,
      // proves nothing, so open it again. The sinks keep what the first page sent.
      const proves = () => result?.ran && (!(vector in pressed) || result.arrived);
      for (let tries = 0; tries < 2 && !proves(); tries += 1) {
        if (tries) {
          console.log(`INFO: ${name} ${entry}: ${vector} is opened again (ran ${result.ran}, pressed ${result.arrived})`);
          await new Promise(done => setTimeout(done, 60_000));
        }
        const tab = await open(reader, id);
        const next = await leakRun(tab, id, vector);
        result = { ...next, stayed: next.stayed && result?.stayed !== false };
        await tab.close();
      }
      // Read the sinks only now: a copy taken before the wait would always be empty.
      const reached = Object.keys(sinks).filter(key => sinks[key].hits.length);
      if (vector === 'batch') {
        report(
          reached.length === 0,
          `${name} ${entry}: no batch vector reaches a sink (reached ${reached.join(' ') || 'none'}; untested ${batchSilent.join(' ') || 'none'})`,
        );
        report(result.done, `${name} ${entry}: the batch script ran to its end`);
      } else {
        if (navigatingSilent.has(vector) && !reached.length) notRun(`${name} ${entry}: ${vector} (silent without policies too)`);
        else report(reached.length === 0, `${name} ${entry}: ${vector} sends nothing to a sink`);
        report(result.ran, `${name} ${entry}: ${vector} script ran`);
        if (vector in pressed) report(result.arrived, `${name} ${entry}: ${vector} gets the press`);
      }
      report(result.stayed, `${name} ${entry}: ${vector} leaves the app on the artifact`);
    }
  });
  await context.close();
  await visitor.close();
};

let owner = null;
let ownerSession = '';
const asOwner = async (path, body) => {
  const response = await patientFetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(ownerSession ? { Authorization: `Bearer ${ownerSession}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
};
const created = [];
const makeArtifact = async (title, kind, content) => {
  const made = await owner.call('vm_create_artifact', { kind, title, content });
  if (!made.id) throw new Error(`create failed: ${made.error?.message ?? 'no id'}`);
  created.push(made.id);
  const shared = await owner.call('vm_share_artifact', {
    id: made.id,
    recipientUserIds: [recipient],
    expectedRevision: 1,
    confirmShare: true,
  });
  if (!JSON.stringify(shared).includes('"shared"')) throw new Error(`share failed: ${shared.error?.message ?? 'no shared'}`);
  links.set(made.id, (await asOwner(`/ai-artifacts/${made.id}/link`, { expiresAt: null })).token);
  return made;
};

const stamp = Date.now();
const launched = [];
const stallTarget = { name: 'chrome', type: chromium, options: { channel: 'chrome' } };
const targets = [
  { name: 'chromium', type: chromium },
  { name: 'firefox', type: firefox },
  { name: 'webkit', type: webkit },
];
try {
  if (controlOnly) {
    await runControlOnly();
  } else if (!process.env.TOKEN) {
    report(false, 'TOKEN is empty. Did grant-token.sh fail?');
  } else {
    const framePage = await fetch(`${web}/artifact-frame.html`);
    report(framePage.headers.get('connection-allowlist') === '()', 'the frame page comes with Connection-Allowlist: ()');
    owner = await connect(process.env.TOKEN);
    ownerSession = (await asOwner('/login/signin', { userId: ownerId, password: ownerPwd })).accessToken;
    for (const target of [...targets, stallTarget]) {
      const browser = await launch(target.name, target.type, target.options ?? {});
      if (browser) launched.push({ ...target, browser });
    }
    if (!launched.some(item => item.name === 'chrome')) notRun('installed Chrome stall check (no chrome channel)');
    // The sinks and artifacts are made before the browsers run, one set per browser.
    const sets = new Map();
    for (const item of launched) {
      const set = {};
      if (item.name === 'chrome') {
        set.stall = await makeArtifact(`Stall ${stamp}`, 'html', { html: STALL });
      } else {
        set.main = await makeArtifact(`Orders ${item.name} ${stamp}`, 'html', { html: MAIN });
        set.batch = { id: null, sinks: {} };
        set.controlBatchSinks = {};
        for (const vector of Object.keys(batch)) {
          set.batch.sinks[vector] = await sink(`${item.name}:batch:${vector}`);
          // Its own sinks: a lookup is repeated for seconds, and would count against the artifact that runs next.
          set.controlBatchSinks[vector] = await sink(`${item.name}:control-batch:${vector}`);
        }
        set.batch.id = (await makeArtifact(`Batch ${item.name} ${stamp}`, 'html', { html: batchPage(set.batch.sinks) })).id;
        const markupSinks = {};
        for (const vector of Object.keys(markup)) markupSinks[vector] = await sink(`${item.name}:markup:${vector}`);
        set.markup = { id: (await makeArtifact(`Markup ${item.name} ${stamp}`, 'html', { html: markupPage(markupSinks) })).id, sinks: markupSinks };
        set.navs = {};
        for (const vector of Object.keys(navigating)) {
          const sinkObject = await sink(`${item.name}:nav:${vector}`);
          const made = await makeArtifact(`Nav ${vector} ${item.name} ${stamp}`, 'html', {
            html: page('', navigating[vector](sinkObject.literal)),
          });
          set.navs[vector] = { id: made.id, sink: sinkObject };
        }
        set.controlSinks = {};
        for (const vector of [...Object.keys(batch), ...Object.keys(navigating)])
          set.controlSinks[vector] = await sink(`${item.name}:control:${vector}`);
      }
      sets.set(item.name, set);
    }
    await Promise.all(
      launched.map(item =>
        runTarget(item.name, item.browser, sets.get(item.name), {
          stall: item.name === 'chrome',
          main: item.name !== 'chrome',
        }).catch(error => report(false, `${item.name} stopped: ${firstLine(error.message)}`)),
      ),
    );
  }
} catch (error) {
  report(false, `stopped: ${firstLine(error.message)}`);
} finally {
  for (const { browser } of launched) await browser.close().catch(() => {});
  if (owner) {
    for (const id of created) {
      const current = await owner.call('vm_get_artifact', { id });
      const gone = await owner.call('vm_delete_artifact', { id, expectedRevision: current.revision });
      report(!gone.error, `the check artifact ${id.slice(0, 8)} is deleted`);
    }
    await owner.client.close();
  }
  for (const server of servers) server.close();
}
console.log(`RESULT: PASS=${passed} FAIL=${failed}`);
process.exit(failed ? 1 : 0);
