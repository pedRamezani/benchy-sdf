/** Dots, arms and rings in the preview, and second shapes inside operations. */
import { expect, test } from '@playwright/test';
import { places } from '../src/lib/handles';
import * as defs from '../src/lib/ops';
import { opening } from './e2e';

opening();

test('a second shape is placed, shaped and switched off inside its operation', async ({ page }) => {
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Subtract a shape/ }).click();
  const inner = page.getByRole('group', { name: 'Subtract a shape: second shape' });
  await expect(inner.getByRole('button', { name: /^Cylinder: / })).toHaveText('cylinder(6, 60)');
  await expect(inner.getByRole('button', { name: /^Move: / })).toHaveText('.translate(x=1, z=24),');
  await inner.getByLabel('Radius, exact value').fill('4');
  await page.keyboard.press('Enter');
  await inner.getByRole('button', { name: 'Add to Cylinder' }).click();
  await inner.getByRole('button', { name: /^Bend/ }).click();
  await expect(inner.getByRole('button', { name: /^Cylinder: / })).toHaveText('cylinder(4, 60)');
  await expect(inner.getByRole('button', { name: /^Bend: / })).toHaveText('.bend(50, span=(-3, 5)),');
  await page.getByRole('button', { name: /^Subtract a shape: / }).click();
  await page.getByLabel('Soft seam, exact value').fill('2');
  await page.keyboard.press('Enter');
  await expect(page.getByText('smooth=2,')).toBeVisible();
  // Another shape keeps the place, and the boat can go there too.
  await inner.getByRole('button', { name: /^Cylinder: / }).click();
  await inner.getByRole('combobox', { name: 'Shape' }).click();
  await page.getByRole('option', { name: 'Torus' }).click();
  await expect(inner.getByRole('button', { name: /^Torus: / })).toHaveText('torus(15, 4)');
  await page.reload();
  await expect(inner.getByRole('button', { name: /^Torus: / })).toBeVisible();
  await expect(page.getByText('from benchysdf import benchy, torus')).toBeVisible();
  await page.getByRole('button', { name: 'Use Subtract a shape' }).click();
  await expect(page.getByText('# .subtract(')).toBeVisible();
});

test('a dot sits inside its shape, whatever happens to the shape afterwards', async ({ page }) => {
  const base: defs.Box = { lo: [-29.18, -15.5, 0], hi: [30.83, 15.5, 48] };
  for (const id of Object.keys(defs.OPS).filter((id) => defs.OPS[id].map)) {
    const ball = defs.shape('sphere', { radius: 3 }), placed = defs.create('translate', { x: 14, y: 6, z: 4 });
    // On its own, and inside a larger shape that is deformed as a whole.
    for (const pipe of [{ source: ball, ops: [placed, defs.create(id)] }, { source: defs.shape('box', { dx: 2, dy: 2, dz: 50 }), ops: [defs.create('translate', { x: -20, z: 25 }), defs.create('union', {}, 1, { source: ball, ops: [placed] }), defs.create(id)] }]) {
      const { at } = places(base, pipe).find((p) => p.item === ball)!;
      const [d] = await page.evaluate(([pipe, at]) => Array.from((window as any).benchy.renderer.sample(pipe, at) as Float32Array), [pipe, at] as any[]);
      expect.soft(d, id).toBeLessThan(-0.5);
    }
  }
});

test('dragging a dot or an arm moves the shape, the code follows and undo takes it back', async ({ page }) => {
  await page.goto('/#' + encodeURIComponent(JSON.stringify([['union', {}, 1, [['sphere', { radius: 8 }], ['stretch', { x: 1.5, z: 1.2 }], ['translate', { x: 0, y: 0, z: 60 }]]]])));
  await page.reload();
  await page.waitForFunction(() => (window as any).benchy);
  const line = page.getByRole('button', { name: /^Move: / }), dot = page.getByRole('button', { name: 'Place Sphere' });
  const spot = async () => { const b = (await dot.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  const values = async () => { const code = (await line.textContent())!; return ['x', 'y', 'z'].map((k) => Number(new RegExp(`${k}=([-\\d.]+)`).exec(code)?.[1] ?? 0)); };
  await expect(page.locator('[data-arm]')).toHaveCount(0);
  await dot.click();
  await expect(page.getByLabel('Radius, exact value')).toBeVisible();
  await expect(page.locator('[data-arm]')).toHaveCount(3);
  expect(await values()).toEqual([0, 0, 60]);

  // The dot stays under the pointer, and the picture stays still until it is let go.
  const [x, y] = await spot();
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y + 40, { steps: 6 });
  const [x1, y1] = await spot();
  expect(Math.abs(x1 - x - 60)).toBeLessThan(4); expect(Math.abs(y1 - y - 40)).toBeLessThan(4);
  await page.mouse.up();
  const after = await values();
  expect(after.filter((v, i) => v !== [0, 0, 60][i])).toHaveLength(2);

  // An arm changes its own axis only.
  await page.waitForTimeout(400); // the picture catches up
  const tip = (await page.locator('[data-arm=z] .tip').boundingBox())!;
  await page.mouse.move(tip.x + 5, tip.y + 5); await page.mouse.down(); await page.mouse.move(tip.x + 30, tip.y - 45, { steps: 6 }); await page.mouse.up();
  const up = await values();
  expect(up.slice(0, 2)).toEqual(after.slice(0, 2));
  expect(up[2]).toBeGreaterThan(after[2] + 3);
  await page.getByRole('button', { name: 'Undo' }).click();
  expect(await values()).toEqual(after);
  await page.getByRole('button', { name: 'Undo' }).click();
  expect(await values()).toEqual([0, 0, 60]);
});

test('rings turn a shape on the spot, and redo brings back what undo took', async ({ page }) => {
  await page.goto('/#' + encodeURIComponent(JSON.stringify([['union', {}, 1, [['capsule', { radius: 6, height: 40, axis: 'x' }], ['translate', { x: 0, y: 0, z: 60 }]]]])));
  await page.reload();
  await page.waitForFunction(() => (window as any).benchy);
  const dot = page.getByRole('button', { name: 'Place Capsule' }), turn = page.getByRole('button', { name: /^Rotate: / });
  const spot = async () => { const b = (await dot.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2]; };
  await dot.click();
  await dot.click(); // a second tap changes the arms into rings
  await expect(page.locator('[data-ring]')).toHaveCount(3);
  const [cx, cy] = await spot(), t = (await page.locator('[data-ring=z] text').boundingBox())!, x = t.x + t.width / 2, y = t.y + t.height / 2, far = Math.hypot(x - cx, y - cy), k = 1 - 4 / far; // on its letter, which is part of it
  const at: [number, number] = [cx + (x - cx) * k, cy + (y - cy) * k];
  await page.mouse.move(...at); await page.mouse.down(); await page.mouse.move(at[0] + 40, at[1] - 2, { steps: 8 });
  await expect(page.locator('.angle')).toHaveText(/^(30|45)°$/);
  await page.mouse.up();
  await expect(turn).toHaveText(/^\.rotate\("z", (30|45)\)$/); // the near side follows the pointer to the right
  await expect(page.getByRole('button', { name: /^Move: / })).toHaveText('.translate(z=60),');
  const after = page.url();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(turn).toHaveCount(0);
  await expect(page.locator('[data-ring]')).toHaveCount(3); // still open
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(turn).toHaveCount(1);
  expect(page.url()).toBe(after);
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled();
  // Something new after undo: there is nothing to redo any more.
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
  await page.getByLabel('Radius, exact value').fill('5');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled();
});

test('Benchy can be dragged too, which adds the line for it', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Place the model' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Benchy: / }).click();
  const tip = (await page.locator('[data-arm=z] .tip').boundingBox())!;
  await page.mouse.move(tip.x + 5, tip.y + 5); await page.mouse.down(); await page.mouse.move(tip.x + 5, tip.y - 45, { steps: 6 }); await page.mouse.up();
  await expect(page.getByRole('button', { name: /^Move: / })).toHaveText(/^\.translate\(z=[\d.]+\)$/);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: /^Move: / })).toHaveCount(0);
});
