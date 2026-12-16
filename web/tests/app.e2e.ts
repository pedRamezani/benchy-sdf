import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { places } from '../src/lib/handles';
import * as defs from '../src/lib/ops';
import { build } from './build';
import { ball, binary, cube } from './stl';

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));

const SEAM = [5.05, 11.49, 42.56, -11.09, 9.89, 35.80, 17.14, 1.79, 37.30, 1.69, -12.49, 24.65, -12.73, -0.41, 29.42, 9.35, -12.78, 23.17, 5.65, 9.15, 24.12, -0.90, -10.01, 44.46, 10.66, 7.00, 20.08, -12.97, -3.61, 30.70, -2.15, -12.52, 29.27, 15.72, -8.77, 40.60, 13.83, -12.61, 32.00, 0.22, -9.31, 21.80, 4.55, -12.16, 21.50, 13.63, 6.57, 43.22, -4.85, 9.52, 44.60, -12.19, -4.51, 27.20, -13.46, -4.51, 38.80, 12.68, 9.69, 34.70, 6.65, -4.51, 45.98, -9.10, 4.05, 48.73, -13.66, -1.13, 34.61, 5.30, -0.91, 14.80, -6.51, -5.94, 45.97, 16.36, 6.71, 36.27, -11.54, 6.60, 31.40, 12.44, 8.79, 42.29, 2.49, 11.16, 23.48, -5.05, 8.94, 46.00, 1.36, -1.47, 21.01, -1.89, -10.68, 26.57, -11.14, -5.51, 24.40, 2.65, -14.62, 34.42, 5.79, 3.59, 17.30, 13.84, 2.89, 20.60, 14.85, -1.06, 27.80, 12.55, 2.29, 44.33, -12.84, 4.79, 37.00, 5.80, 12.68, 40.15, 16.35, -5.72, 40.14, 2.18, -3.56, 19.92, -13.39, -0.11, 33.51, -6.20, 12.99, 28.61, 7.25, -1.51, 46.25, 13.95, -11.91, 30.29, -2.39, 5.45, 16.30, -6.05, 12.32, 25.60, 9.25, -13.36, 42.29, 2.93, 3.89, 20.33, 3.05, -14.61, 40.15, -10.22, 4.09, 24.20, 0.80, -7.51, 20.55, -9.00, 4.99, 48.10, -13.23, 0.79, 39.20, 4.75, -14.39, 41.17, 6.58, -3.41, 46.21, 15.97, -0.71, 31.40, -1.39, -11.33, 27.27, 10.86, 2.39, 44.94];

test.beforeEach(async ({ page }) => {
  page.on('pageerror', (e) => { throw e; });
  await page.goto('/');
  await page.waitForFunction(() => (window as any).benchy);
});

test('the shader draws the same shapes as Python', async ({ page }) => {
  test.slow();
  for (const { name, model = 'original', surface, inside, outside, ...f } of fixtures) {
    const pipe = build(f);
    const [on, i, o] = await page.evaluate(([model, pipe, ...sets]) => {
      (window as any).benchy.renderer.use(model);
      return sets.map((s: number[]) => Array.from((window as any).benchy.renderer.sample(pipe, s) as Float32Array));
    }, [model, pipe, surface, inside, outside] as any[]);
    // Right after a deformation sharp edges are a little off (the app says so), so one point in a hundred may be.
    const rough = defs.plan({ lo: [-29, -15, 0], hi: [31, 15, 48] }, pipe).stages.some((s) => s.rough.some(Boolean));
    const sorted = on.map(Math.abs).sort((a: number, b: number) => a - b), worst = sorted[Math.ceil(on.length * (rough ? 0.99 : 1)) - 1], mean = on.reduce((s: number, x: number) => s + Math.abs(x), 0) / on.length;
    const wrong = i.filter((d: number) => d > 0.01).length + o.filter((d: number) => d < -0.01).length;
    console.log(`${name}: surface mean ${mean.toFixed(4)} max ${worst.toFixed(3)} mm, wrong side ${wrong}`);
    expect.soft(mean, name).toBeLessThan(0.03);
    expect.soft(worst, name).toBeLessThan(0.25);
    expect.soft(wrong, name).toBeLessThanOrEqual(1);
  }
});

test('a wide seam on a bent boat is as smooth as the shape Python makes', async ({ page }) => {
  // Points of the Python result where the seam runs up to 18 mm away from the hull: the preview once had steps and a lid there.
  const pipe = build({ ops: [['follow', { y1: 3, y2: -3, y3: 0, z1: 0, z2: 0, z3: 0 }], ['union', { smooth: 18.3 }, [['sphere', { radius: 10 }], ['translate', { x: 1, y: 0, z: 35 }]]]] });
  const far = await page.evaluate(([pipe, points]) => Array.from((window as any).benchy.renderer.sample(pipe, points) as Float32Array), [pipe, SEAM] as any[]);
  expect(Math.max(...far.map(Math.abs))).toBeLessThan(0.25);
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

test('a shape can be the start, and exports under its name', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Start from' }).click();
  await page.getByRole('option', { name: 'Box' }).click();
  await expect(page.getByRole('button', { name: /^Box: / })).toHaveText('box((20, 20, 20))');
  await expect(page.getByText('from benchysdf import box', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Lettering')).toHaveCount(0);
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download STL' }).click();
  expect((await wait).suggestedFilename()).toBe('box.stl');
  await expect(page.getByText(/^20.0 × 20.0 × 20.0 mm, 8.00 cm³/)).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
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

test.describe('with a finger', () => {
  test.use({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });

  // Real touch events: the browser decides itself whether a drag is a scroll, and cancels it if so.
  test('arms and rings follow to the end of the drag', async ({ page }) => {
    await page.goto('/#' + encodeURIComponent(JSON.stringify([['union', {}, 1, [['sphere', { radius: 8 }], ['translate', { x: 0, y: 0, z: 30 }]]]])));
    await page.reload();
    await page.waitForFunction(() => (window as any).benchy);
    const touch = await page.context().newCDPSession(page);
    const drag = async (sel: string, dx: number, dy: number) => {
      const b = (await page.locator(sel).boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2, send = (type: any, k?: number) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: k === undefined ? [] : [{ x: x + dx * k, y: y + dy * k }] });
      await send('touchStart', 0);
      for (let i = 1; i <= 10; i++) { await send('touchMove', i / 10); await page.waitForTimeout(20); }
      await send('touchEnd');
    };
    const shape = () => JSON.parse(decodeURIComponent(new URL(page.url()).hash.slice(1)))[0][3];
    await page.getByRole('button', { name: 'Place Sphere' }).tap();
    await drag('[data-arm=z] .tip', 0, -90);
    await expect.poll(() => shape().at(-1)[1].z).toBeGreaterThan(40);
    await page.getByRole('button', { name: 'Turn', exact: true }).tap();
    await page.waitForTimeout(400);
    await drag('[data-ring=z] text', 70, -10);
    await expect.poll(() => shape()[1][1].degrees).toBeGreaterThan(25);
  });

  test('every number field goes to the same spot above the keyboard', async ({ page }) => {
    await page.goto('/#' + encodeURIComponent(JSON.stringify([['follow', {}, 1]])));
    await page.reload();
    await page.waitForFunction(() => (window as any).benchy);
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

test('downloads a printable STL', async ({ page }) => {
  await page.getByRole('combobox', { name: 'Detail' }).click();
  await page.getByRole('option', { name: '0.3 mm' }).click();
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download STL' }).click();
  const file = readFileSync(await (await wait).path());
  expect(file.length).toBe(84 + 50 * file.readUInt32LE(80));
  const [, x, y, z, volume] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+) × ([\d.]+) × ([\d.]+) mm, ([\d.]+)/)!.map(Number);
  expect(x).toBeCloseTo(60, 0); expect(y).toBeCloseTo(31, 0); expect(z).toBeCloseTo(48, 0);
  expect(Math.abs(volume - 15.55)).toBeLessThan(0.1);
  // SDF.mass() says 19.28 g with the centre of mass at (1.38, -0.00, 13.52).
  const [, grams, ...center] = (await page.getByText(/cm³/).textContent())!.match(/([\d.]+) g in PLA, centre of mass at \((-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\) mm/)!.map(Number);
  expect(Math.abs(grams - 19.28)).toBeLessThan(0.15);
  [1.38, 0, 13.52].forEach((x, k) => expect(Math.abs(center[k] - x)).toBeLessThan(0.15));
});

const pick = (page: any, name: string, buffer: Uint8Array) => page.locator('input[name=stl]').setInputFiles({ name, mimeType: '', buffer: Buffer.from(buffer) });

test('an STL of the boat measures like the CAD model', async ({ page }) => {
  await page.locator('input[name=stl]').setInputFiles(new URL('../../3dbenchy.stl', import.meta.url).pathname);
  await expect(page.getByText(/, read in/)).toBeVisible({ timeout: 90_000 });
  console.log(await page.getByText(/, read in/).textContent());
  // The file is centred on the bed, the CAD model is not. An offset does not care where the model is.
  for (const { name, ops, surface } of fixtures.filter((f: any) => ['inflate', 'shell', 'hollow'].includes(f.name))) {
    const pipe = build({ ops }), moved = surface.map((x: number, i: number) => (i % 3 ? x : x - 0.82466));
    const all = await page.evaluate(([pipe, moved]) => Array.from((window as any).benchy.renderer.sample(pipe, moved) as Float32Array, Math.abs), [pipe, moved] as any[]);
    all.sort((a, b) => a - b);
    const mean = all.reduce((a, b) => a + b) / all.length;
    console.log(name + ': mean ' + mean.toFixed(4) + ' max ' + all.at(-1)!.toFixed(3));
    expect.soft(mean, name).toBeLessThan(0.02);
    expect.soft(all.at(-1)!, name).toBeLessThan(0.15);
  }
});

test('a small STL: controls fit its size, export works, the boat comes back', async ({ page }) => {
  await page.goto('/#' + encodeURIComponent(JSON.stringify([['twist', { rate: 2 }, 1]])));
  await page.waitForFunction(() => (window as any).benchy);
  await expect(page.getByText('.twist(2)')).toBeVisible();
  await pick(page, 'bead.stl', binary(ball(4)));
  await expect(page.getByText('load("bead.stl")')).toBeVisible();
  await expect(page.getByText(/^8 × 8 × 8 mm/)).toBeVisible();
  await expect(page.getByText('.twist(2)')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Hollow/ }).click();
  await expect(page.getByRole('button', { name: /^Hollow: / })).toHaveText('.hollow(0.24)');
  await page.getByRole('button', { name: 'Add operation' }).click();
  await page.getByRole('button', { name: /^Cut/ }).click();
  await expect(page.getByRole('button', { name: /^Cut: / })).toHaveText('.cut("z", 2, keep="above")');
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download STL' }).click();
  expect((await wait).suggestedFilename()).toBe('bead-sdf.stl');
  await expect(page.getByText(/^(7.9|8.0) × (7.9|8.0) × 6.0 mm/)).toBeVisible();
  await page.getByRole('button', { name: 'Back to Benchy' }).click();
  await expect(page.getByText('.twist(2)')).toBeVisible();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
});

test('a file that cannot be used changes nothing and says why', async ({ page }) => {
  await pick(page, 'photo.jpg', new Uint8Array(500).fill(7));
  await expect(page.getByText('photo.jpg could not be opened: this is not an STL file')).toBeVisible();
  await pick(page, 'open.stl', binary(cube(20).slice(4)));
  await expect(page.getByText('open.stl could not be opened: the mesh is an open surface')).toBeVisible();
  await expect(page.getByText('benchy()', { exact: true })).toBeVisible();
  // A skin closes it, when asked. The cube without its bottom becomes a box open at the bottom, a little larger.
  await page.getByRole('button', { name: 'Close it with a thin skin' }).click();
  await expect(page.getByText(/^20\.\d × 20\.\d × 20\.\d mm, [\d,]+ triangles, closed with a 0\.\d+ mm skin/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^load\("open\.stl", wrap=0\.\d+\)$/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close it with a thin skin' })).toHaveCount(0);
});
