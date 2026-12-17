import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function node(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const directory of ['cache-overview', 'scripts', 'tests']) {
  for (const file of readdirSync(join(root, directory), { recursive: true })) {
    if (/\.[cm]?js$/.test(file)) node(['--check', join(directory, file)]);
  }
}
console.log('Syntax checks passed.');
const tests = readdirSync(join(root, 'tests/unit')).filter(file => file.endsWith('.test.mjs'));
node(['--test', ...tests.map(file => join('tests/unit', file))]);
