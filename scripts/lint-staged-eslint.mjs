// lint-staged runs in the repository root, but each package has its own ESLint, plugins and Prettier version.
// This runs the same `npx eslint` CI runs, from the package the staged files belong to.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const [pkg, ...files] = process.argv.slice(2);
const eslint = resolve(pkg, 'node_modules/.bin/eslint');
if (!existsSync(eslint)) {
  console.error(`${pkg} has no ESLint. Run: npm --prefix ${pkg} ci --legacy-peer-deps`);
  process.exit(1);
}
process.exit(spawnSync(eslint, ['--fix', ...files], { cwd: resolve(pkg), stdio: 'inherit' }).status ?? 1);
