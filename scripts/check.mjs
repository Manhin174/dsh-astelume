import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const files = ['index.js', 'client.js', ...readdirSync(new URL('../src/', import.meta.url)).filter(name => name.endsWith('.js')).map(name => `src/${name}`), ...readdirSync(new URL('../test/', import.meta.url)).filter(name => name.endsWith('.js')).map(name => `test/${name}`)];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
console.log(`Syntax passed: ${files.length} JavaScript files`);
