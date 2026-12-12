import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
mkdirSync(join(root, 'dist'), { recursive: true });
cpSync(join(root, 'src', 'web'), join(root, 'dist', 'web'), { recursive: true });
console.log('copied web assets');