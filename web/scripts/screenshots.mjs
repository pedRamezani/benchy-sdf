// Screenshots for the README and docs: the app with the Twister, and three examples cropped to the preview.
// Usage: node scripts/screenshots.mjs [url]   (default: the hosted app; e.g. http://localhost:5173 for `make web`)
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'https://benchy-sdf.pedramezani.workers.dev/';
const out = new URL('../../docs/assets/', import.meta.url).pathname;
const executablePath = [
  process.env.BROWSER_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome'
].find((p) => p && existsSync(p));

const browser = await chromium.launch({ executablePath, args: ['--use-angle=metal'] });
// 1.25 makes the full window 1600 px wide and each crop 700 px.
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.25 });
await page.goto(url);
await page.getByText('Unpacking the distance field').waitFor({ state: 'detached', timeout: 60_000 });
await page.addStyleTag({ content: '.handles { display: none !important; }' });

async function pick(name) {
  await page.getByRole('combobox', { name: 'Example' }).click();
  await page.getByRole('option', { name, exact: true }).click();
  await page.mouse.move(5, 700); // no hover highlights
  await page.waitForTimeout(4000); // the preview sharpens once it stops moving
}

const shot = { type: 'jpeg', quality: 85 };
await pick('Twister');
await page.screenshot({ ...shot, path: out + 'app.jpg' });

const stage = await page.locator('section.stage').boundingBox();
const clip = { x: stage.x + (stage.width - 560) / 2, y: stage.y + 60, width: 560, height: 560 };
for (const [name, file] of [['Gyroid cutaway', 'gyroid'], ['Ship in a ring', 'ring'], ['Twisted vase', 'vase']]) {
  await pick(name);
  await page.screenshot({ ...shot, clip, path: out + file + '.jpg' });
}
await browser.close();
console.log(`Wrote app, gyroid, ring and vase .jpg to ${out}`);
