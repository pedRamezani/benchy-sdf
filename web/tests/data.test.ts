/** The boat's distance field as the app unpacks it. */
import { expect, test } from 'vitest';
import { half, spline } from '../src/lib/data';
import { fromHalf } from '../src/lib/solid';

test('the spline weights give back the samples they were made from', () => {
  const dim = [3, 9, 6], at = (x: number, y: number, z: number) => (x * 9 + y) * 6 + z, samples = new Uint16Array(3 * 9 * 6);
  for (let x = 0; x < 3; x++) for (let y = 0; y < 9; y++) for (let z = 0; z < 6; z++) samples[at(x, y, z)] = half(Math.hypot(x, y - 4, z - 2.2) - 2);
  const c = spline(samples, dim), w = [1 / 6, 2 / 3, 1 / 6];
  for (let y = 1; y < 8; y++) for (let z = 1; z < 5; z++) {
    let sum = 0;
    for (let i = 0; i < 27; i++) { const [a, b, d] = [Math.floor(i / 9), Math.floor(i / 3) % 3, i % 3]; sum += w[a] * w[b] * w[d] * fromHalf(c[at(a, y + b - 1, z + d - 1)]); }
    expect(sum).toBeCloseTo(fromHalf(samples[at(1, y, z)]), 2);
  }
});
