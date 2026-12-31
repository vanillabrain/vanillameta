// Fails when a backend source file is reachable from no entry point. Dead files are what the next
// change gets copied from: 87 had piled up before they were removed. Run: npm run check:repo
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '../backend-api');
const ts = require(path.join(root, 'node_modules/typescript-api'));

// Reached in a way an import scan cannot see. Each needs its reason.
const REACHED_OTHERWISE = {
  'src/analysis/duckdb.worker.ts': 'started as a worker thread by path',
  'src/ai-artifacts/sheet.worker.ts': 'started as a worker thread by path',
  'src/mcp-oauth/tool-screens.ts': 'imported by mcp-view, which is its own package',
  'src/test-support/route-scan.ts': 'test helper',
  'src/bi/studio-reuse.fixture.ts': 'test fixture',
  'src/bi/week-boundary.fixture.ts': 'test fixture',
  'src/utils/aggregation.util.ts': 'test helper',
};

const relative = file => path.relative(root, file).split(path.sep).join('/');
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(file => /\.(ts|js)$/.test(file) && !/\.(spec|test)\.|\.d\.ts$/.test(file))
  .map(file => path.join(root, file))
  .filter(file => fs.existsSync(file));

const resolveImport = (from, name) => {
  const base = name.startsWith('.') ? path.resolve(path.dirname(from), name) : name.startsWith('src/') ? path.join(root, name) : null;
  if (!base) return undefined;
  const stem = base.replace(/\.js$/, '');
  return [base, `${base}.ts`, `${stem}.ts`, `${base}.js`, `${base}/index.ts`, `${base}/index.js`].find(
    file => fs.existsSync(file) && fs.statSync(file).isFile(),
  );
};

// Entry points: main, the CLI data source, whatever package.json or the images start, and the files TypeORM loads by glob.
const started = ['package.json', 'serverless.yml', 'Dockerfile', 'Dockerfile.prod', 'docker-entrypoint.sh']
  .map(file => path.join(root, file))
  .filter(file => fs.existsSync(file))
  .map(file => fs.readFileSync(file, 'utf8'))
  .join('\n');
const isEntry = file => {
  const name = relative(file).replace(/\.(ts|js)$/, '');
  return (
    /^src\/(main|lambda|data-source)$/.test(name) ||
    started.includes(name) ||
    /\/migrations\/|\/seeds?\/|\.entity$/.test(name)
  );
};

const seen = new Set(files.filter(isEntry));
const follow = queue => {
  while (queue.length) {
    const file = queue.pop();
    for (const { fileName } of ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true).importedFiles) {
      const target = resolveImport(file, fileName);
      if (target && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
};
const unreachedNow = () => files.map(relative).filter(file => !seen.has(path.join(root, file)));

follow([...seen]);
const unreached = unreachedNow();
// What only an exception imports is reached too, such as the code of a worker.
const excepted = unreached.filter(file => file in REACHED_OTHERWISE).map(file => path.join(root, file));
excepted.forEach(file => seen.add(file));
follow(excepted);
const dead = unreachedNow();
const stale = Object.keys(REACHED_OTHERWISE).filter(file => !unreached.includes(file));
for (const file of dead)
  console.error(`backend-api/${file} is imported by nothing the app starts. Import it where it is used, or delete it with its spec.`);
for (const file of stale) console.error(`${file} no longer needs its REACHED_OTHERWISE entry in scripts/check-unreached-backend.cjs.`);
console.log(`check-unreached-backend: ${files.length} files, ${dead.length} unreached, ${stale.length} stale exceptions`);
process.exit(dead.length || stale.length || !seen.size ? 1 : 0);
