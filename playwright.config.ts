import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 4317);

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    headless: true,
    viewport: { width: 1280, height: 720 },
    channel: 'chromium',
  },
  webServer: {
    command: `PORT=${PORT} TEST_MODE=1 BUILD_LABEL=e2e EMAIL_PROVIDER=test node dist/server/index.js`,
    url: `http://127.0.0.1:${PORT}/health`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});