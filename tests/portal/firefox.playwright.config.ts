import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', testMatch: ['firefox-select.spec.ts', 'sumopod.spec.ts'], workers: 1, reporter: 'line', use: { browserName: 'firefox', trace: 'off', screenshot: 'off', video: 'off' } });
