/** The STL mesher: closed and manifold meshes, sharp corners, sparse grids and merging. */
import { expect, test } from 'vitest';
import { blocks, contour, corners, crossings, dense, FINE, merge, type Mesh, sparse, stl, trouble, withoutFins, withoutSlivers } from '../src/lib/mesher';

function sample(f: (x: number, y: number, z: number) => number, n: number, voxel: number) {
  const values = new Float32Array(n ** 3), start = (-n * voxel) / 2 + 0.013;
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values[i++] = f(start + x * voxel, start + y * voxel, start + z * voxel);
  return { values, dim: [n, n, n] as [number, number, number], start: [start, start, start] as [number, number, number], voxel };
}

/** Every edge of the mesh is used once each way: closed and manifold. */
function manifold(m: Mesh) {
  const count = new Map<string, number>();
  for (let i = 0; i < m.triangles.length; i += 3) for (let k = 0; k < 3; k++) {
    const key = `${m.triangles[i + k]},${m.triangles[i + ((k + 1) % 3)]}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  for (const [e, n] of count) { expect(n).toBe(1); expect(count.get(e.split(',').reverse().join())).toBe(1); }
}

/** Value and gradient at points, as Renderer.probe gives them. */
function probe(f: (x: number, y: number, z: number) => number, p: Float32Array) {
  const out = new Float32Array((p.length / 3) * 4), h = 1e-4;
  for (let i = 0; i < p.length / 3; i++) {
    const [x, y, z] = p.subarray(i * 3, i * 3 + 3);
    out.set([f(x, y, z), (f(x + h, y, z) - f(x - h, y, z)) / (2 * h), (f(x, y + h, z) - f(x, y - h, z)) / (2 * h), (f(x, y, z + h) - f(x, y, z - h)) / (2 * h)], i * 4);
  }
  return out;
}

test.each([
  ['sphere', (x: number, y: number, z: number) => Math.hypot(x - 1, y, z + 2) - 5, (4 / 3) * Math.PI * 125, [1, 0, -2]],
  // Flat faces exactly on grid planes are the classic way to get holes and zero-area triangles.
  ['box', (x: number, y: number, z: number) => Math.max(Math.abs(x - 0.013), Math.abs(y - 0.013), Math.abs(z - 0.013)) - 4, 512, [0.013, 0.013, 0.013]],
  ['turned box', (x: number, y: number, z: number) => { const c = Math.cos(0.4), s = Math.sin(0.4); return Math.max(Math.abs(c * x - s * y), Math.abs(s * x + c * y), Math.abs(z - 0.1)) - 4; }, 512, [0, 0, 0.1]]
])('contours a %s into a closed solid with sharp corners', (name, f, volume, center) => {
  const g = dense(sample(f, 60, 0.25)), { edges, points } = crossings(g), m = contour(g, edges, points, probe(f, points));
  manifold(m);
  const { file, stats } = stl(m);
  expect(file.byteLength).toBe(84 + 50 * stats.triangles);
  expect(Math.abs(stats.volume / volume - 1)).toBeLessThan(name === 'sphere' ? 0.005 : 5e-4);
  stats.center.forEach((x, k) => expect(x).toBeCloseTo(center[k], 2));
  let worst = 0;
  for (let i = 0; i < m.positions.length; i += 3) worst = Math.max(worst, Math.abs(f(m.positions[i], m.positions[i + 1], m.positions[i + 2])));
  expect(worst).toBeLessThan(name === 'sphere' ? 0.01 : 3e-3);
});

test.each([
  ['disc thinner than a cell', (x: number, y: number, z: number) => Math.max(Math.abs(z - 0.06) - 0.09, Math.hypot(x, y) - 5)],
  ['two balls that touch', (x: number, y: number, z: number) => Math.min(Math.hypot(x - 2.51, y, z) - 2.5, Math.hypot(x + 2.51, y - 0.1, z) - 2.5)],
  ['wavy shell', (x: number, y: number, z: number) => Math.abs(Math.hypot(x, y, z) - 5 + 0.4 * Math.sin(3 * x) * Math.sin(3 * y)) - 0.11]
])('contours a %s into a manifold mesh', (_, f) => {
  const g = dense(sample(f, 60, 0.25)), { edges, points } = crossings(g), m = contour(g, edges, points, probe(f, points));
  manifold(m);
});

test('merging keeps the surface closed and within the tolerance, with far fewer triangles', async () => {
  const f = (x: number, y: number, z: number) => Math.min(Math.max(Math.abs(x) - 4, Math.abs(y) - 3, Math.abs(z) - 2), Math.hypot(x - 4, y, z) - 2.5);
  const g = dense(sample(f, 60, 0.25)), { edges, points } = crossings(g), m = contour(g, edges, points, probe(f, points));
  const triangles = await merge(m, 0.01);
  expect(trouble(triangles)).toEqual([]);
  expect(triangles.length).toBeLessThan(m.triangles.length / 3);
  expect(stl({ positions: m.positions, triangles }).stats.volume).toBeCloseTo(stl(m).stats.volume, 0);
});

test('a triangle on three corners in a line is turned away, with the surface closed and the volume the same', () => {
  // A tetrahedron whose side A B D is split at M, the middle of A B, and closed by the sliver A B M.
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0, 0]), [A, B, C, D, M] = [0, 1, 2, 3, 4];
  const before = new Uint32Array([A, C, B, A, M, D, M, B, D, A, D, C, B, C, D, A, B, M]);
  const volume = (t: Uint32Array) => {
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
      const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((k) => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]]);
      v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    return v;
  };
  const after = withoutSlivers(positions, before);
  expect(trouble(before)).toEqual([]);
  expect(trouble(after)).toEqual([]);
  expect(volume(after)).toBeCloseTo(volume(before), 12);
  for (let i = 0; i < after.length; i += 3) expect(new Set([after[i], after[i + 1], after[i + 2]]).has(M) && new Set([after[i], after[i + 1], after[i + 2]]).has(A) && new Set([after[i], after[i + 1], after[i + 2]]).has(B)).toBe(false);
});

test('fins of two triangles on the same corners are dropped', () => {
  expect(Array.from(withoutFins(new Uint32Array([0, 1, 2, 2, 1, 0, 0, 2, 3])))).toEqual([0, 2, 3]);
});

test('a grid known only near the surface gives the same mesh as one known everywhere', () => {
  const f = (x: number, y: number, z: number) => Math.max(Math.hypot(x, y) - 4 - 0.3 * Math.sin(5 * z), Math.abs(z) - 3);
  const coarse = sample(f, 30, 0.5), list = blocks(coarse), at = corners(coarse, list), step = coarse.voxel / FINE;
  const values = new Float32Array(list.length * FINE ** 3);
  for (let b = 0; b < list.length; b++) for (let i = 0; i < FINE ** 3; i++) {
    values[b * FINE ** 3 + i] = f(at[b * 3] + (i % FINE) * step, at[b * 3 + 1] + (Math.floor(i / FINE) % FINE) * step, at[b * 3 + 2] + Math.floor(i / FINE ** 2) * step);
  }
  const fine = sparse(coarse, list, values), { edges, points } = crossings(fine), m = contour(fine, edges, points, probe(f, points));
  manifold(m);
  // Far fewer nodes than the whole fine grid, and the same mesh as from it.
  expect(list.length * FINE ** 3).toBeLessThan(0.5 * 117 ** 3);
  const whole = dense({ values: new Float32Array(117 ** 3).map((_, i) => f(coarse.start[0] + (i % 117) * step, coarse.start[1] + (Math.floor(i / 117) % 117) * step, coarse.start[2] + Math.floor(i / 117 ** 2) * step)), dim: [117, 117, 117], start: coarse.start, voxel: step });
  const all = crossings(whole);
  expect(Array.from(all.edges).sort((x, y) => x - y)).toEqual(Array.from(edges).sort((x, y) => x - y));
  expect(stl(m).stats.volume).toBeCloseTo(stl(contour(whole, all.edges, all.points, probe(f, all.points))).stats.volume, 6);
});
