/** The shader against Python: the same shapes, to a few microns. */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import * as defs from '../src/lib/ops';
import { build } from './build';
import { opening } from './e2e';

opening();

const fixtures = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url), 'utf8'));

// Points of the Python result in the soft seam of the test below, at least 2 mm from both the hull and the ball:
// benchy().follow([...], pin=True).union(sphere(10).translate(1, 0, 35), smooth=18.3), meshed at 0.3 mm.
const SEAM = [4.05, -5.55, 46.20, -11.25, -5.11, 24.00, 17.19, 0.99, 36.60, 0.75, -2.61, 21.06, -12.75, 0.09, 40.63, 7.35, -14.08, 29.40, 4.35, 12.85, 30.30, -1.65, -11.83, 42.90, 8.85, -10.71, 43.49, -13.05, -1.01, 40.20, -2.85, -9.81, 44.10, 15.55, 4.29, 26.70, 13.05, 0.09, 44.24, -0.75, 12.39, 24.83, 3.15, 13.58, 33.00, 12.75, 7.59, 43.11, -5.55, -12.05, 32.40, -12.45, -6.01, 30.30, -13.77, -0.81, 36.60, 10.95, 11.02, 36.60, 5.25, -14.99, 35.40, -9.45, -9.66, 32.70, -13.82, -2.91, 35.70, 3.78, 8.19, 21.60, -7.35, -3.82, 48.51, 16.67, -3.21, 33.90, -11.55, -7.71, 40.24, 10.65, -5.61, 44.53, 1.65, -11.17, 21.30, -5.85, -11.21, 29.10, 0.18, 12.39, 25.20, -2.74, -7.72, 20.10, -11.80, 1.59, 27.90, 1.65, -4.41, 48.66, 4.08, 9.39, 23.10, 13.35, 9.72, 35.70, 15.15, 7.86, 32.70, 10.95, 6.69, 44.03, -12.93, -6.81, 38.40, 4.65, -14.37, 31.50, 16.65, -1.84, 33.00, 1.05, 12.72, 26.70, -13.58, -5.31, 35.10, -7.33, 11.79, 25.80, 5.44, 6.09, 20.10, 13.95, -4.41, 43.52, -3.15, 12.09, 42.45, -6.87, 6.99, 48.60, 7.35, -14.34, 31.20, 1.88, 12.99, 28.20, 1.95, -4.41, 20.17, -10.76, 4.29, 43.80, -0.15, 8.71, 46.80, -9.45, -8.94, 29.10, -13.20, -6.51, 35.70, 3.45, 9.82, 22.50, 4.95, 13.42, 37.80, 15.95, 7.89, 37.80, -2.25, -8.91, 44.74, 8.85, -13.65, 27.30];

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
