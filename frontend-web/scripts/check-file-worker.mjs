// Usage, after npm run build: node scripts/check-file-worker.mjs
// Unit tests read attached files where `document` and `DOMParser` exist. A browser's worker has neither, and then no
// file can be attached. This runs the built worker in a scope without them.
import { readdirSync, readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { strToU8, zipSync } from 'fflate';

const assets = new URL('../build/assets/', import.meta.url);
const files = readdirSync(assets).filter(name => /^file\.worker-.*\.js$/.test(name));
if (files.length !== 1) throw new Error(`expected one built file worker, found ${files.length}`);

const answers = [];
const scope = createContext({ postMessage: answer => answers.push(answer), TextDecoder, TextEncoder });
scope.self = scope;
runInContext(readFileSync(new URL(files[0], assets), 'utf8'), scope);
const document = '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>매출 &amp; 환불</w:t></w:r></w:p></w:body></w:document>';
scope.onmessage({ data: { type: 'docx', bytes: zipSync({ 'word/document.xml': strToU8(document) }), limit: 1000 } });
scope.onmessage({ data: { type: 'csv', bytes: strToU8('지역,금액\n서울,10'), limit: 1000 } });

const [ready, words, table] = answers;
if (ready !== 'ready' || words?.text !== '매출 & 환불' || !table?.text?.includes('서울\t10'))
  throw new Error(`the built file worker answered ${JSON.stringify(answers).slice(0, 300)}`);
console.log(`${files[0]} reads files without a page`);
