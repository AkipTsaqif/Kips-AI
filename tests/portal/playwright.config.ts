import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: '*.spec.ts', testIgnore: 'firefox-select.spec.ts', workers: 1, reporter: 'line', use: { browserName: 'chromium', viewport: { width: 375, height: 812 }, trace: 'off', screenshot: 'off', video: 'off' } });
