/** What the open operation shows in the preview: planes, paths and rings, their dots and arms, and what it throws away. */
import { expect, type Page, test } from '@playwright/test';
import { opening } from './e2e';

opening();

async function open(page: Page, ops: unknown[], line: RegExp) {
  await page.goto('/#' + encodeURIComponent(JSON.stringify(ops)));
  await page.reload();
  await page.waitForFunction(() => (window as any).benchy);
  await page.getByRole('button', { name: line }).click();
}
const middle = async (page: Page, selector: string) => { const b = (await page.locator(selector).boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
const value = async (page: Page, label: string) => Number(await page.getByLabel(`${label}, exact value`).inputValue());
/** The shader source the preview draws with. */
const source = (page: Page) => page.evaluate(() => (window as any).benchy.renderer.key as string);

test('an open Cut shows its plane and, see-through, what it throws away; both go when the line closes', async ({ page }) => {
  await open(page, [['cut', { axis: 'z', at: 15.7, keep: 'below' }]], /^Cut: /);
  await expect(page.locator('.guides .face')).toHaveCount(1);
  await expect.poll(() => source(page)).toContain('float ghost(');
  // The view keeps still while the line is open, so the dot of the plane stays where it was when the kept half changes.
  await page.waitForTimeout(500);
  const before = await middle(page, '[data-knob="0"]');
  await page.getByText('above', { exact: true }).click();
  await page.waitForTimeout(500);
  const after = await middle(page, '[data-knob="0"]');
  expect(Math.hypot(after[0] - before[0], after[1] - before[1])).toBeLessThan(1);
  await page.getByRole('button', { name: /^Cut: / }).click();
  await expect(page.locator('.guides')).toHaveCount(0);
  // It fades out first, then the shader goes back to the shape alone.
  await expect.poll(() => source(page)).not.toContain('float ghost(');
});

test('a point shows its arms from the start, the panel moves them, and an arm changes its own value only', async ({ page }) => {
  await open(page, [['follow', {}]], /^Follow a path: /);
  await expect(page.locator('[data-knob]')).toHaveCount(3);
  await expect(page.getByText('Drag the dots in the view, or an arm to change one value.')).toBeVisible();
  await expect(page.locator('[data-knob-arm]')).toHaveCount(2);
  // The arms move to the point a control belongs to, and the arm it sets lights up.
  await page.getByRole('group', { name: 'Up, end' }).hover();
  const end = await middle(page, '[data-knob="2"]'), z = page.locator('[data-knob-arm=z]');
  const tip = (await z.locator('.tip').boundingBox())!;
  expect(Math.hypot(tip.x + tip.width / 2 - end[0], tip.y + tip.height / 2 - end[1])).toBeLessThan(80);
  await expect(z).toHaveClass(/\bon\b/);
  // Hovering an arm lights up its control.
  await z.hover();
  await expect(page.getByRole('group', { name: 'Up, end' })).toHaveClass(/\bhot\b/);
  const side = await value(page, 'Side, end'), up = await value(page, 'Up, end');
  const b = (await z.locator('.tip').boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 8, b.y - 50, { steps: 8 }); await page.mouse.up();
  expect(await value(page, 'Side, end')).toBe(side);
  expect(await value(page, 'Up, end')).toBeGreaterThan(up + 2);
  await page.getByRole('button', { name: 'Undo' }).click();
  expect(await value(page, 'Up, end')).toBe(up);
});

test('a drag that starts along an arm changes that value alone; one across changes both', async ({ page }) => {
  await open(page, [['bend_radial', { dz: 10, r0: 5, r1: 32 }]], /^Dish: /);
  const outer = '[data-knob="1"]';
  await page.locator(outer).hover();
  await page.waitForTimeout(300);
  // Along the lift arm, from the dot: the radius stays.
  const [x, y] = await middle(page, outer), tip = (await page.locator('[data-knob-arm=z] .tip').boundingBox())!;
  const dx = tip.x + tip.width / 2 - x, dy = tip.y + tip.height / 2 - y, n = Math.hypot(dx, dy);
  await page.mouse.move(x, y); await page.mouse.down();
  await page.mouse.move(x + (dx / n) * 60 + 4, y + (dy / n) * 60, { steps: 8 }); await page.mouse.up();
  expect(await value(page, 'Complete at')).toBe(32);
  expect(await value(page, 'Lift')).not.toBe(10);
  // Halfway between the two arms, both change.
  await page.waitForTimeout(400);
  const [x2, y2] = await middle(page, outer), r = (await page.locator('[data-knob-arm=x] .tip').boundingBox())!, l = (await page.locator('[data-knob-arm=z] .tip').boundingBox())!;
  const ax = r.x + r.width / 2 - x2, ay = r.y + r.height / 2 - y2, bx = l.x + l.width / 2 - x2, by = l.y + l.height / 2 - y2;
  const na = Math.hypot(ax, ay), nb = Math.hypot(bx, by), lift = await value(page, 'Lift');
  await page.mouse.move(x2, y2); await page.mouse.down();
  await page.mouse.move(x2 + (ax / na + bx / nb) * 30, y2 + (ay / na + by / nb) * 30, { steps: 8 }); await page.mouse.up();
  expect(await value(page, 'Complete at')).not.toBe(32);
  expect(await value(page, 'Lift')).not.toBe(lift);
});

test('arrow keys move a focused point by a step of its control, ten with Shift', async ({ page }) => {
  await open(page, [['cut', { axis: 'z', at: 14 }]], /^Cut: /);
  await page.locator('[data-knob="0"]').focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Shift+ArrowDown');
  expect(await value(page, 'Position')).toBe(13.2);
  await expect(page.getByRole('group', { name: 'Position' })).toHaveClass(/\bhot\b/);
});
