// Usage, after npm run build: node scripts/check-markdown-worker.mjs
// Unit tests run the parser in Node, where a package that needs `document` still works. In a browser's worker it fails,
// and then every document falls back to its plain text. This runs the built worker in a scope without `document`.
import { readdirSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const assets = new URL('../build/assets/', import.meta.url);
const files = readdirSync(assets).filter(name => /^markdown\.worker-.*\.js$/.test(name));
if (files.length !== 1) throw new Error(`expected one built markdown worker, found ${files.length}`);

const answers = [];
const scope = createContext({ postMessage: answer => answers.push(answer), structuredClone });
scope.self = scope;
runInContext(readFileSync(new URL(files[0], assets), 'utf8'), scope);
scope.onmessage({ data: '# 매출 &amp; 환불' });

const [ready, tree] = answers;
const heading = tree?.children?.[0];
if (ready !== 'ready' || heading?.tagName !== 'h1' || heading.children[0].value !== '매출 & 환불')
  throw new Error(`the built markdown worker answered ${JSON.stringify(answers).slice(0, 300)}`);
console.log(`${files[0]} parses without a page`);
