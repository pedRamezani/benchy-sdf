/** The whole app from the keyboard alone: the main flow, the tab order, menus, dots, rings, the sheet and the list of keys. */
import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { opening } from './e2e';

opening();

/** Presses Tab, or Shift+Tab, until `target` has the focus, and fails if it never gets it. */
async function tabTo(page: Page, target: Locator, back = false) {
  for (let n = 0; n < 80; n++) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
  }
  throw new Error(`Tab never reached ${String(target)}`);
}
/** Presses `key` until the focused element's name matches `name`. */
async function arrowTo(page: Page, name: RegExp, key = 'ArrowDown') {
  for (let n = 0; n < 40; n++) {
    if (name.test(await page.evaluate(() => document.activeElement?.textContent ?? ''))) return;
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${String(name)}`);
}
const focused = (page: Page) => page.locator(':focus');
async function open(page: Page, ops: unknown[]) {
  await page.goto('/#' + encodeURIComponent(JSON.stringify(ops)));
  await page.reload();
  await page.waitForFunction(() => window.benchy);
}

test('add an operation, change a value, move a dot and download, all from the keyboard', async ({ page }) => {
  // Add a Cut from the list, which takes the focus while it is open and gives it to the new line.
  await tabTo(page, page.getByRole('button', { name: 'Add operation' }));
  await page.keyboard.press('Enter');
  await expect(focused(page)).toHaveText(/^Add a shape/);
  await arrowTo(page, /^Cut/);
  await page.keyboard.press('Enter');
  const line = page.getByRole('button', { name: /^Cut: / });
  await expect(line).toBeFocused();
  await expect(line).toHaveAttribute('aria-expanded', 'true');

  // Its position, typed.
  const field = page.getByLabel('Position, exact value');
  await tabTo(page, field);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('20');
  await page.keyboard.press('Enter');
  await expect(line).toHaveText(/^\.cut\("z", 20/);

  // Back to the dot of the plane in the view, which comes before the panel, and up by a step and by ten.
  const dot = page.locator('[data-knob="0"]');
  await tabTo(page, dot, true);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(field).toHaveValue('21.1');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(field).toHaveValue('20.1');

  // The detail from its list, then the file.
  await tabTo(page, page.getByRole('combobox', { name: 'Detail' }), true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Detail' }).locator('[id$=-value]')).toHaveText(/^0\.3\smm$/);
  await expect(page.getByRole('combobox', { name: 'Detail' })).toBeFocused();
  await tabTo(page, page.getByRole('button', { name: 'Download 3MF' }));
  const wait = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const file = readFileSync(await (await wait).path());
  expect(file.subarray(0, 4)).toEqual(Buffer.from('PK\x03\x04', 'binary')); // a 3MF is a zip
  expect(file.length).toBeGreaterThan(10_000);
});

test('Tab goes from the view to the dot of the open line, then the panel, past the dots of the other shapes', async ({ page }) => {
  await open(page, [['union', {}, 1, [['sphere', { radius: 8 }], ['translate', { x: 0, y: 0, z: 60 }]]], ['union', {}, 1, [['box', {}], ['translate', { x: 0, y: 0, z: -30 }]]]]);
  await expect(page.locator('.dot')).toHaveCount(3); // the boat and both shapes
  await page.getByRole('button', { name: /^Sphere: / }).click();
  const canvas = page.locator('canvas');
  await canvas.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Place Sphere' })).toBeFocused();
  await page.keyboard.press('Tab');
  // Then the slice, below the view, and the panel.
  await expect(page.getByLabel('Slice', { exact: true })).toBeFocused();
});

test('arrow keys move a shape by its dot, and turn it by a ring', async ({ page }) => {
  await open(page, [['union', {}, 1, [['capsule', { radius: 6, height: 40, axis: 'x' }], ['translate', { x: 0, y: 0, z: 60 }]]]]);
  const move = page.getByRole('button', { name: /^Move: / }), dot = page.getByRole('button', { name: 'Place Capsule' });
  await page.getByRole('button', { name: /^Capsule: / }).click();
  await dot.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('PageDown');
  await expect(move).toHaveText('.translate(x=0.5, y=-0.5, z=65),');
  // Enter gives rings, which come next in the tab order and turn by 1°, or to the next 15° with Shift.
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ring]')).toHaveCount(3);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('slider', { name: 'Turn about x' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const z = page.getByRole('slider', { name: 'Turn about z' });
  await expect(z).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: /^Rotate: / })).toHaveText('.rotate("z", 2)');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.getByRole('button', { name: /^Rotate: / })).toHaveText('.rotate("z", 15)');
  await expect(z).toHaveAttribute('aria-valuenow', '15');
  await page.keyboard.press('Shift+ArrowLeft');
  // Back at none, the line goes and the shape stays open.
  await expect(page.getByRole('button', { name: /^Rotate: / })).toHaveCount(0);
  await expect(z).toBeFocused();
});

test('the example box and the list of operations open, move, choose and close with Escape', async ({ page }) => {
  const box = page.getByRole('combobox', { name: 'Example' });
  await box.focus();
  await page.keyboard.press('ArrowDown');
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await expect(box).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await expect(box.locator('[id$=-value]')).not.toHaveText('None'); // the last example
  await expect(box).toBeFocused();

  const add = page.getByRole('button', { name: 'Add operation' });
  await add.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await expect(focused(page)).not.toHaveText(/^Add a shape/);
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await expect(add).toHaveAttribute('aria-expanded', 'false');
});

test('? shows the keys, Escape hides them', async ({ page }) => {
  const list = page.getByRole('dialog', { name: 'Keys' });
  await page.locator('canvas').focus();
  await page.keyboard.press('?');
  await expect(list).toBeVisible();
  await expect(list).toContainText('Turn by 1°, with Shift by 15°');
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.getByRole('button', { name: 'Keys' }).click();
  await expect(list).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

  test('the sheet reaches each stop from its handle', async ({ page }) => {
    const grip = page.getByRole('button', { name: 'Operations' }), top = async () => (await grip.boundingBox())!.y;
    await grip.focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(top).toBeLessThan(480);
    await page.keyboard.press('ArrowUp');
    await expect.poll(top).toBeLessThan(80);
    await page.keyboard.press('ArrowDown');
    await expect.poll(top).toBeGreaterThan(400);
    await page.keyboard.press('Home');
    await expect.poll(top).toBeGreaterThan(820);
    await page.keyboard.press('End');
    await expect.poll(top).toBeLessThan(80);
  });
});
