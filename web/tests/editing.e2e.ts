/** Building a shape from the list: code, URL, undo, models, examples and the panel. */
import { expect, test } from '@playwright/test';
import { opening } from './e2e';

opening();

test('building a shape writes the code and the URL, and undo takes it back', async ({ page }) => {
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Twist/ }).click();
  const line = page.getByRole('button', { name: /^Twist: / });
  await expect(line).toHaveText('.twist(1.5)');
  await page.getByLabel('Rate, exact value').fill('2');
  await page.keyboard.press('Enter');
  await expect(line).toHaveText('.twist(2)');
  await page.reload();
  await expect(line).toHaveText('.twist(2)');
  await page.getByRole('button', { name: 'Use Twist' }).click();
  await expect(line).toHaveText('# .twist(2)');
  await page.getByRole('button', { name: 'Remove Twist' }).click();
  await expect(line).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toHaveText('# .twist(2)');
});

test('scrolling over a number changes it in steps, scrolling the panel past it does not', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 420 }); // so that the panel scrolls
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Twist/ }).click();
  const line = page.getByRole('button', { name: /^Twist: / }), field = page.getByLabel('Rate, exact value'), panel = page.locator('.scroll');
  const before = await line.textContent(), start = Number(await field.inputValue()), step = Number(await field.getAttribute('step'));
  await field.hover();
  await page.waitForTimeout(400);
  const top = await panel.evaluate((n) => n.scrollTop);
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100);
  await expect.poll(async () => Number(await field.inputValue())).toBeCloseTo(start + 3 * step, 6);
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => Number(await field.inputValue())).toBeCloseTo(start + 2 * step, 6);
  expect(await panel.evaluate((n) => n.scrollTop)).toBe(top);
  // One gesture is one thing to undo.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(line).toHaveText(before!);
  // A gesture that began elsewhere keeps scrolling.
  await page.waitForTimeout(400);
  await line.hover();
  await page.mouse.wheel(0, -5);
  await field.hover();
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
  await expect(line).toHaveText(before!);
});

test('undo and redo are round', async ({ page }) => {
  for (const name of ['Undo', 'Redo']) { const b = (await page.getByRole('button', { name }).boundingBox())!; expect(b.width).toBe(b.height); }
});

test('choosing a model changes the code and can be undone', async ({ page }) => {
  await page.getByLabel('Filled solid').check();
  await page.getByLabel('Lettering').uncheck();
  await expect(page.getByText('benchy(text=False, filled=True)')).toBeVisible();
  await expect(page).toHaveURL(/#filled_no_text$/);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
});

test('the example box names what is loaded, also after edits, undo and reload', async ({ page }) => {
  const box = page.getByRole('combobox', { name: 'Example' });
  await expect(box).toContainText(/^None/);
  await box.click();
  await page.getByRole('option', { name: 'Twister' }).click();
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(box).toHaveAccessibleName('Example Twister');
  await page.reload();
  await expect(box).toHaveAccessibleName('Example Twister');
  await page.getByRole('button', { name: 'Remove Twist' }).click();
  await expect(box).toHaveAccessibleName('Example Custom');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(box).toHaveAccessibleName('Example Twister');
  // The same with the keyboard.
  await box.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(box).toHaveAccessibleName('Example Gondola');
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.keyboard.press('n');
  await page.keyboard.press('Enter');
  await expect(box).toHaveAccessibleName('Example None');
});

test('the Python panel can be resized and keeps its width', async ({ page }) => {
  const line = page.getByRole('separator'), panel = page.getByRole('region', { name: 'Operations' }), wide = async () => (await panel.boundingBox())!.width;
  expect(await wide()).toBe(432);
  const b = (await line.boundingBox())!, x = b.x + b.width / 2;
  await page.mouse.move(x, 300); await page.mouse.down(); await page.mouse.move(x - 100, 320, { steps: 5 }); await page.mouse.up();
  expect(await wide()).toBe(532);
  await page.mouse.move(x - 300, 320);
  expect(await wide()).toBe(532);
  await page.reload();
  expect(await wide()).toBe(532);
  await line.press('ArrowRight');
  expect(await wide()).toBe(508);
  await line.press('End');
  expect((await page.locator('canvas').boundingBox())!.width).toBe(360);
  await line.dblclick();
  expect(await wide()).toBe(432);
});


test('a wave never runs and moves along the same axis', async ({ page }) => {
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Wave/ }).click();
  await page.getByRole('group', { name: 'Runs along' }).getByText('z', { exact: true }).click();
  await expect(page.getByRole('button', { name: /^Wave: / })).toContainText('.wave("z", "x"');
});
