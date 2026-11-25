import fs from 'node:fs';
import { defineConfig } from '@playwright/test';

const systemChromePaths = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

const detectedChrome = systemChromePaths.find((p) => fs.existsSync(p));

const slowMo = process.env.SLOW_MO ? Number(process.env.SLOW_MO) : 0;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    launchOptions: {
      ...(detectedChrome ? { executablePath: detectedChrome } : {}),
      ...(slowMo > 0 ? { slowMo } : {}),
    },
  },
});
