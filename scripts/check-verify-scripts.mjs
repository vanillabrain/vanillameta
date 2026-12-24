// Verification scripts must end, and must run on another machine. Run: npm run check:repo
// A line that has to break a rule says why, until when and who agreed:
//   # check-ok: <reason>, until YYYY-MM-DD, approved by <person>
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CURL = /(^|[\s$("'`!;|&])curl\s+(?=-|"|'|\$|http|\\)/;
const LIMIT = /--max-time[ =]\S/;
const HOME = /\/(Users|home)\/[a-z][\w.-]*\//;

export function problems(file, text) {
  const found = [];
  // A command continued with a trailing backslash is one command.
  const lines = text.split('\n');
  for (let at = 0; at < lines.length; at += 1) {
    const start = at;
    let command = lines[at];
    while (command.endsWith('\\') && at + 1 < lines.length) command = command.slice(0, -1) + lines[(at += 1)];
    const excused = /check-ok: .+, until (\d{4}-\d{2}-\d{2}), approved by \S/.exec(command);
    if (excused && excused[1] >= new Date().toISOString().slice(0, 10)) continue;
    if (/^\s*(#|\/\/)/.test(command)) continue;
    for (const part of command.split(/(?=\bcurl\s)/).filter(part => CURL.test(' ' + part)))
      if (!LIMIT.test(part))
        found.push(`${file}:${start + 1} curl can wait forever. Add --max-time 30 (or the time this call needs).`);
    if (HOME.test(command))
      found.push(`${file}:${start + 1} a path in one person's home directory. Take it from an environment variable.`);
  }
  return found;
}

if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const files = execFileSync('git', ['ls-files', 'skills', 'scripts'], { encoding: 'utf8' })
    .split('\n')
    .filter(file => /\.(sh|md|mjs|cjs|py)$/.test(file));
  const all = files.flatMap(file => problems(file, readFileSync(file, 'utf8')));
  for (const line of all) console.error(line);
  console.log(`check-verify-scripts: ${files.length} files, ${all.length} problems`);
  process.exit(all.length || !files.length ? 1 : 0);
}
