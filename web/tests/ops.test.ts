import { expect, test } from 'vitest';
import { mesh, stl } from '../src/lib/mesher';
import { approximate, boxes, create, lines, MAX_OPS, modelWith, type Op, OPS, python } from '../src/lib/ops';
import { decode, encode, EXAMPLES } from '../src/lib/share';
import fixtures from './fixtures.json';

const base = { lo: [-29.176499, -15.502432, 0], hi: [30.825824, 15.50241, 48] } as any;
const build = (ops: any): Op[] => ops.map(([id, values]: [string, any]) => create(id, values));

test.each(fixtures)('prints the Python that was verified: $name', ({ ops, code }) => {
  expect(lines(base, build(ops))).toEqual(code);
});

test('every operation has a parity fixture', () => {
  const covered = new Set(fixtures.flatMap((f: any) => f.ops.map((o: any) => o[0])));
  expect([...covered].sort()).toEqual(Object.keys(OPS).sort());
});

test.each(fixtures)('bounding box contains the shape: $name', ({ ops, surface }) => {
  const box = boxes(base, build(ops)).at(-1)!;
  surface.forEach((x: number, i: number) => {
    expect(x).toBeGreaterThanOrEqual(box.lo[i % 3] - 0.02);
    expect(x).toBeLessThanOrEqual(box.hi[i % 3] + 0.02);
  });
});

test('the printed program starts from the chosen model', () => {
  expect(python(base, [], 'filled')).toContain('\n    benchy(filled=True)\n)');
  expect(python(base, [], 'filled_no_text')).toContain('benchy(text=False, filled=True)');
  expect(modelWith(false, true)).toBe('filled_no_text');
});

test('switched-off operations are commented out and change nothing', () => {
  const ops = [create('stretch', { z: 2 }), create('twist')];
  ops[0].on = false;
  expect(python(base, ops)).toContain('\n    # .stretch(z=2)\n    .twist(1.5)\n)');
  expect(boxes(base, ops)[1]).toEqual(base);
});

test('offsets are flagged approximate only after a deformation', () => {
  expect(approximate([create('inflate'), create('twist'), create('rotate'), create('inflate'), create('shell')])).toEqual([false, false, false, true, false]);
});

test('a shape survives the URL', () => {
  for (const ops of Object.values(EXAMPLES)) for (const model of ['original', 'filled'] as const) expect(decode(encode({ model, ops }))).toEqual({ model, ops });
  expect(encode({ model: 'original', ops: [] })).toBe('');
  expect(encode({ model: 'no_text', ops: [] })).toBe('#no_text');
  const off = [create('cut', { axis: 'x' })];
  off[0].on = false;
  expect(decode(encode({ model: 'original', ops: off })).ops).toEqual(off);
});

test('a broken or hostile URL is cleaned up', () => {
  expect(decode('#%')).toEqual({ model: 'original', ops: [] });
  expect(decode('#{}').ops).toEqual([]);
  expect(decode('#constructor').model).toBe('original');
  const stack = (x: unknown) => decode('#' + encodeURIComponent(JSON.stringify(x))).ops;
  expect(stack([['constructor', {}, 1], ['nope', {}, 1], null])).toEqual([]);
  expect(stack([['twist', { rate: 999, evil: '";import os' }, 1]])).toEqual([create('twist', { rate: 4 })]);
  expect(stack([['cut', { axis: 'x");x("', at: 'y' }, 1]])).toEqual([create('cut')]);
  expect(stack(Array(50).fill(['twist', {}, 1]))).toHaveLength(MAX_OPS);
  expect(stack([['wave', { along: 'y', toward: 'y' }, 1]])).toEqual([create('wave')]);
});

function sample(f: (x: number, y: number, z: number) => number, n: number, voxel: number) {
  const values = new Float32Array(n ** 3), start = (-n * voxel) / 2 + 0.013;
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values[i++] = f(start + x * voxel, start + y * voxel, start + z * voxel);
  return { values, dim: [n, n, n] as [number, number, number], start: [start, start, start] as [number, number, number], voxel };
}

test.each([
  ['sphere', (x: number, y: number, z: number) => Math.hypot(x, y, z) - 5, (4 / 3) * Math.PI * 125],
  // Flat faces exactly on grid planes are the classic way to get holes and zero-area triangles.
  ['box', (x: number, y: number, z: number) => Math.max(Math.abs(x - 0.013), Math.abs(y - 0.013), Math.abs(z - 0.013)) - 4, 512]
])('meshes a %s into a closed solid', (_, f, volume) => {
  const m = mesh(sample(f, 60, 0.25)), edges = new Map<string, number>();
  for (let i = 0; i < m.triangles.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = m.triangles[i + k], b = m.triangles[i + ((k + 1) % 3)];
    edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1);
  }
  for (const [e, n] of edges) { expect(n).toBe(1); expect(edges.get(e.split(',').reverse().join())).toBe(1); }
  const { file, stats } = stl(m);
  expect(file.byteLength).toBe(84 + 50 * stats.triangles);
  expect(Math.abs(stats.volume / volume - 1)).toBeLessThan(0.01);
});
