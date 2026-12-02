import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: 'dev-smoke.spec.ts',
  workers: 1,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:4178', browserName: 'chromium', trace: 'off', screenshot: 'off', video: 'off' },
});
