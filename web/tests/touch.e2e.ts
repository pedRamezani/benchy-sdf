/** Phones and fingers: the sheet, and dragging with real touch events. */
import { expect, test } from '@playwright/test';
import { opening } from './e2e';

opening();

test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

  test('the boat fills the screen and the sheet pulls up over it', async ({ page }) => {
    const grip = page.getByRole('button', { name: 'Operations' }), top = async () => (await grip.boundingBox())!.y;
    const pull = async (to: number) => {
      const b = (await grip.boundingBox())!;
      await page.mouse.move(b.x + 40, b.y + 30); await page.mouse.down();
      await page.mouse.move(b.x + 40, to, { steps: 12 }); await page.waitForTimeout(80); await page.mouse.move(b.x + 40, to + 1); await page.mouse.up();
    };
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
    expect((await page.locator('canvas').boundingBox())!.height).toBe(915);
    expect(await top()).toBeGreaterThan(820);
    await grip.click();
    await expect.poll(top).toBeLessThan(480);
    await page.getByRole('button', { name: 'Add operation' }).click();
    await page.getByRole('button', { name: /^Twist/ }).click();
    await expect(page.getByRole('button', { name: /^Twist: / })).toBeVisible();
    const slice = page.locator('.slice'), rest = (await slice.boundingBox())!.y;
    await pull(90);
    await expect.poll(top).toBeLessThan(80);
    expect((await slice.boundingBox())!.y).toBe(rest); // the sheet covers it
    await pull(900);
    await expect.poll(top).toBeGreaterThan(820);
  });

  test('the export button and its arrow take a tap over the preview', async ({ page }) => {
    await page.getByRole('combobox', { name: 'Export' }).tap();
    await page.getByRole('option', { name: 'STL file' }).tap();
    const wait = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download STL' }).tap();
    expect((await wait).suggestedFilename()).toBe('benchy.stl');
  });
});

test.describe('with a finger', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

  // Real touch events: the browser decides itself whether a drag is a scroll, and cancels it if so.
  test('arms and rings follow to the end of the drag', async ({ page }) => {
    await page.goto('/#' + encodeURIComponent(JSON.stringify([['union', {}, 1, [['sphere', { radius: 8 }], ['translate', { x: 0, y: 0, z: 30 }]]]])));
    await page.reload();
    await page.waitForFunction(() => window.benchy);
    const touch = await page.context().newCDPSession(page);
    const drag = async (sel: string, dx: number, dy: number) => {
      const b = (await page.locator(sel).boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2, send = (type: 'touchStart' | 'touchMove' | 'touchEnd', k?: number) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: k === undefined ? [] : [{ x: x + dx * k, y: y + dy * k }] });
      await send('touchStart', 0);
      for (let i = 1; i <= 10; i++) { await send('touchMove', i / 10); await page.waitForTimeout(20); }
      await send('touchEnd');
    };
    /** The ops of the shape placed with the first one, from the link: [id, values] each. */
    const shape = () => (JSON.parse(decodeURIComponent(new URL(page.url()).hash.slice(1))) as [string, Record<string, number>][][][])[0][3];
    await page.getByRole('button', { name: 'Place Sphere' }).tap();
    await drag('[data-arm=z] .tip', 0, -90);
    await expect.poll(() => shape().at(-1)![1].z).toBeGreaterThan(40);
    await page.getByRole('button', { name: 'Turn', exact: true }).tap();
    await page.waitForTimeout(400);
    await drag('[data-ring=z] text', 70, -10);
    await expect.poll(() => shape()[1][1].degrees).toBeGreaterThan(25);
  });

  test('every number field goes to the same spot above the keyboard', async ({ page }) => {
    await page.goto('/#' + encodeURIComponent(JSON.stringify([['follow', {}, 1]])));
    await page.reload();
    await page.waitForFunction(() => window.benchy);
    await page.getByRole('button', { name: 'Operations' }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: /^Follow a path: / }).tap();
    const fields = page.locator('.controls input[type=number]'), sheet = page.locator('.scroll');
    const below = async (i: number) => (await fields.nth(i).boundingBox())!.y - (await sheet.boundingBox())!.y;
    await sheet.evaluate((n) => (n.scrollTop = 400)); // all of them in sight
    for (const i of [0, 1, 5]) { await fields.nth(i).tap(); await expect.poll(() => below(i)).toBeCloseTo(12, 0); }
    // Inside another page the keyboard may shrink the app. The sheet then has to stay a sheet, with the field in sight.
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width, height: 340 });
    await page.waitForTimeout(500);
    await expect(page.locator('.shell.phone')).toBeVisible();
    await fields.nth(4).tap();
    await expect.poll(() => below(4)).toBeCloseTo(12, 0);
    const box = (await fields.nth(4).boundingBox())!;
    expect(box.y).toBeGreaterThan(0); expect(box.y + box.height).toBeLessThan(340);
    await fields.nth(4).blur();
    await page.setViewportSize({ width, height });
    await expect(page.locator('.shell.phone')).toBeVisible();
  });
});
