/** The shader against Python: the same shapes, to a few microns. */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import * as defs from '../src/lib/ops';
import { build } from './build';
import { opening } from './e2e';

opening();

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));

const SEAM = [5.05, 11.49, 42.56, -11.09, 9.89, 35.80, 17.14, 1.79, 37.30, 1.69, -12.49, 24.65, -12.73, -0.41, 29.42, 9.35, -12.78, 23.17, 5.65, 9.15, 24.12, -0.90, -10.01, 44.46, 10.66, 7.00, 20.08, -12.97, -3.61, 30.70, -2.15, -12.52, 29.27, 15.72, -8.77, 40.60, 13.83, -12.61, 32.00, 0.22, -9.31, 21.80, 4.55, -12.16, 21.50, 13.63, 6.57, 43.22, -4.85, 9.52, 44.60, -12.19, -4.51, 27.20, -13.46, -4.51, 38.80, 12.68, 9.69, 34.70, 6.65, -4.51, 45.98, -9.10, 4.05, 48.73, -13.66, -1.13, 34.61, 5.30, -0.91, 14.80, -6.51, -5.94, 45.97, 16.36, 6.71, 36.27, -11.54, 6.60, 31.40, 12.44, 8.79, 42.29, 2.49, 11.16, 23.48, -5.05, 8.94, 46.00, 1.36, -1.47, 21.01, -1.89, -10.68, 26.57, -11.14, -5.51, 24.40, 2.65, -14.62, 34.42, 5.79, 3.59, 17.30, 13.84, 2.89, 20.60, 14.85, -1.06, 27.80, 12.55, 2.29, 44.33, -12.84, 4.79, 37.00, 5.80, 12.68, 40.15, 16.35, -5.72, 40.14, 2.18, -3.56, 19.92, -13.39, -0.11, 33.51, -6.20, 12.99, 28.61, 7.25, -1.51, 46.25, 13.95, -11.91, 30.29, -2.39, 5.45, 16.30, -6.05, 12.32, 25.60, 9.25, -13.36, 42.29, 2.93, 3.89, 20.33, 3.05, -14.61, 40.15, -10.22, 4.09, 24.20, 0.80, -7.51, 20.55, -9.00, 4.99, 48.10, -13.23, 0.79, 39.20, 4.75, -14.39, 41.17, 6.58, -3.41, 46.21, 15.97, -0.71, 31.40, -1.39, -11.33, 27.27, 10.86, 2.39, 44.94];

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
