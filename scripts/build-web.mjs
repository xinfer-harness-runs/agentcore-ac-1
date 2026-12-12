import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, 'dist', 'web');
mkdirSync(outDir, { recursive: true });
cpSync(join(root, 'src', 'web'), outDir, { recursive: true });
await build({
  entryPoints: [join(root, 'src', 'web', 'rules-entry.ts')],
  outfile: join(outDir, 'rules.js'),
  bundle: true,
  format: 'iife',
  globalName: 'GuandanRules',
  platform: 'browser',
  target: 'es2020',
  minify: true,
});
console.log('built web assets and rules bundle');