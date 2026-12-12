import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const browsers = join(root, '.pw-browsers');
process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;

function hasChromium() {
  try {
    return readdirSync(browsers).some((name) => name.startsWith('chromium'));
  } catch {
    return false;
  }
}

if (!existsSync(browsers) || !hasChromium()) {
  console.log('Installing Playwright Chromium into .pw-browsers ...');
  const result = spawnSync('npx', ['playwright', 'install', 'chromium'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}