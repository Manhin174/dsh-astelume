import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateClientBundle } from './build-client.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const listJs = dir => readdirSync(new URL(dir, import.meta.url))
  .filter(name => name.endsWith('.js') || name.endsWith('.mjs'));

const files = [
  'index.js',
  'client.js',
  ...listJs('../src/').map(name => `src/${name}`),
  ...listJs('../src/client/').map(name => `src/client/${name}`),
  ...listJs('../src/dsh-go/').map(name => `src/dsh-go/${name}`),
  ...listJs('../scripts/').map(name => `scripts/${name}`),
  ...listJs('../test/').map(name => `test/${name}`),
];

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const actualClient = readFileSync(new URL('../client.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const expectedClient = generateClientBundle().replace(/\r\n/g, '\n');
if (actualClient !== expectedClient) {
  console.error('client.js is out of sync with src/client/*. Run `npm run build`.');
  process.exit(1);
}

console.log(`Syntax & bundle check passed: ${files.length} JavaScript files`);
