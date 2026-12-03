import { defineConfig } from '@playwright/test';
// Screenshot harness only; not part of the portal suite. Run from the repo root after npm run build.
export default defineConfig({ testDir: '.', testMatch: 'shots.spec.ts', workers: 1, reporter: 'line', outputDir: '../../test-results/ui-review', use: { browserName: 'chromium' } });
