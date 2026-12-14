import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import * as defs from '../src/lib/ops';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => { throw e; });
  await page.goto('/');
  await page.waitForFunction(() => (window as any).benchy);
});

test('the shader draws the same shapes as Python', async ({ page }) => {
  test.slow();
  for (const { name, model = 'original', ops, surface, inside, outside } of fixtures) {
    const [on, i, o] = await page.evaluate(async ([model, ops, ...sets]) => {
      const { create } = await import(/* @vite-ignore */ '/src/lib/ops.ts' as string);
      const stack = ops.map(([id, v]: any) => create(id, v));
      (window as any).benchy.renderer.use(model);
      return sets.map((s: number[]) => Array.from((window as any).benchy.renderer.sample(stack, s) as Float32Array));
    }, [model, ops, surface, inside, outside] as any[]);
    // An offset after a deformation is a first-order preview (the app says so), so allow it 5% outliers at corners.
    const { approximate, create } = defs, rough = approximate(ops.map(([id, v]: any) => create(id, v))).some(Boolean);
    const sorted = on.map(Math.abs).sort((a: number, b: number) => a - b), worst = sorted[Math.ceil(on.length * (rough ? 0.95 : 1)) - 1], mean = on.reduce((s: number, x: number) => s + Math.abs(x), 0) / on.length;
    const wrong = i.filter((d: number) => d > 0.01).length + o.filter((d: number) => d < -0.01).length;
    console.log(`${name}: surface mean ${mean.toFixed(4)} max ${worst.toFixed(3)} mm, wrong side ${wrong}`);
    expect.soft(mean, name).toBeLessThan(0.03);
    expect.soft(worst, name).toBeLessThan(0.25);
    expect.soft(wrong, name).toBeLessThanOrEqual(1);
  }
});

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
});

test('downloads a printable STL', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.5 mm' }).click();
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download STL' }).click();
  const file = readFileSync(await (await wait).path());
  expect(file.length).toBe(84 + 50 * file.readUInt32LE(80));
  const [, x, y, z, volume] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+) × ([\d.]+) × ([\d.]+) mm, ([\d.]+)/)!.map(Number);
  expect(x).toBeCloseTo(60, 0); expect(y).toBeCloseTo(31, 0); expect(z).toBeCloseTo(48, 0);
  expect(Math.abs(volume - 15.55)).toBeLessThan(0.1);
});
