import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// Prefer an installed Chromium browser (in a throwaway profile). Without one, run `npx playwright install chromium`.
const executablePath = [
  process.env.BROWSER_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome'
].find((p) => p && existsSync(p));

export default defineConfig({
  testDir: 'tests',
  testMatch: '*.e2e.ts',
  timeout: 120_000,
  workers: 1,
  use: {
    baseURL: 'http://localhost:5183',
    viewport: { width: 1280, height: 800 },
    launchOptions: { executablePath, args: process.platform === 'darwin' ? ['--use-angle=metal'] : [] }
  },
  webServer: { command: 'npx vite --port 5183 --strictPort', url: 'http://localhost:5183', reuseExistingServer: true }
});
