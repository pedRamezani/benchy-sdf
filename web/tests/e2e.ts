import { type Page, test } from '@playwright/test';

/** Opens the app before every test of the file that calls this, and fails a test on any error in the page. */
export function opening() {
  test.beforeEach(async ({ page }) => {
    page.on('pageerror', (e) => { throw e; });
    await page.goto('/');
    await page.waitForFunction(() => window.benchy);
  });
}

/** Picks an STL file as if from the file dialog. */
export const pick = (page: Page, name: string, buffer: Uint8Array) => page.locator('input[name=stl]').setInputFiles({ name, mimeType: '', buffer: Buffer.from(buffer) });
