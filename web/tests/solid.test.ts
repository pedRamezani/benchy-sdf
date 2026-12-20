import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { bake } from '../src/lib/open';
import { type Box, create, MODEL, params, python, resize, unitFor } from '../src/lib/ops';
import { decode, encode, EXAMPLES } from '../src/lib/share';
import { fromHalf, Solid } from '../src/lib/solid';
import { ball, binary, cube } from './stl';

vi.mock('../src/lib/solid.worker?worker&inline', () => ({ default: class Stub { terminate() {} } }));
const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const core = new WebAssembly.Module(read('../src/lib/core.wasm'));

test('core.wasm was compiled from the current C++ (if not: make wasm)', () => {
  const hash = createHash('sha256');
  const parts = readdirSync(new URL('../../src/benchysdf/core/', import.meta.url)).filter((n) => n.endsWith('.h')).sort();
  for (const name of ['_core.cpp', ...parts.map((n) => `core/${n}`)]) hash.update(read(`../../src/benchysdf/${name}`));
  expect(read('../src/lib/core.sha256').toString().trim()).toBe(hash.digest('hex'));
});

test('reads, repairs and refuses files like Python does', () => {
  const box = cube(20, [100, 50, 7]), open = (t: number[][][]) => new Solid(core, binary(t)).info;
  expect(open(box)).toMatchObject({ vertices: 8, triangles: 12, holes: 0, flipped: 0, lo: [-10, -10, 0], hi: [10, 10, 20] });
  expect(open(box.map((t, i) => (i === 3 ? [t[0], t[2], t[1]] : t)))).toMatchObject({ flipped: 1 });
  expect(open(box.slice(1)).holes).toBe(1);
  expect(open([...box, ...cube(20, [200, 50, 7]).map((t) => [...t].reverse())])).toMatchObject({ holes: 0, flipped: 12 });
  expect(() => open(box.slice(4))).toThrow('open surface');
  expect(() => new Solid(core, new TextEncoder().encode('not a model'))).toThrow('not an STL');
});

test.each([0.2, 10, 900])('the bricks hold true distances for a ball of radius %d', async (r) => {
  const solid = new Solid(core, binary(ball(r, 96)));
  const { data } = { data: await bake(solid.info, 2000, (...a) => Promise.resolve(solid.blocks(...a)), () => {}) };
  expect(data.count).toBeGreaterThan(1000);
  expect(data.count).toBeLessThanOrEqual(2400);
  const { dim, size, origin, B } = data, M = B + 1, index = data.variants.original.index, voxel = size / B;
  let worst = 0, inside = 0;
  for (let c = 0; c < index.length; c++) {
    if (index[c] < 0) continue;
    const at = [Math.floor(c / (dim[1] * dim[2])), Math.floor(c / dim[2]) % dim[1], c % dim[2]];
    for (let i = 0; i < M ** 3; i += 7) {
      const p = [Math.floor(i / (M * M)), Math.floor(i / M) % M, i % M].map((k, a) => origin[a] + at[a] * size + k * voxel);
      const d = fromHalf(data.bricks[index[c] * M ** 3 + i]), true_ = Math.hypot(p[0], p[1], p[2] - r) - r;
      worst = Math.max(worst, Math.abs(d - true_) / r); inside += +(d < 0);
    }
  }
  // 2% of at most one brick, plus the flat facets of the ball.
  expect(worst).toBeLessThan((0.02 * 1.2 * size) / r + 0.0015);
  expect(inside).toBeGreaterThan(1000);
});

test('controls, examples and links follow the size of the model', () => {
  const box = (s: number): Box => ({ lo: [0, 0, 0], hi: [60 * s, 31 * s, 48 * s] });
  expect([0.04, 0.3, 1, 1.9, 4, 12].map((s) => unitFor(box(s)))).toEqual([0.05, 0.2, 1, 2, 5, 10]);
  expect(params('inflate', 10)[0]).toMatchObject({ min: -15, max: 40, step: 0.5, value: 5 });
  expect(params('twist', 10)[0]).toMatchObject({ max: 0.4, value: 0.15 });
  expect(params('stretch', 10)).toEqual(params('stretch'));
  for (const pipe of Object.values(EXAMPLES)) for (const unit of [0.05, 0.2, 10]) {
    const sized = resize(pipe, unit);
    expect(decode(encode({ model: 'original', ...sized }), unit)).toEqual({ model: 'original', ...sized });
  }
});

test('the program loads the file by name, whatever the name is', () => {
  const base: Box = { lo: [0, 0, 0], hi: [1, 1, 1] }, code = python(base, { source: MODEL, ops: [create('twist')] }, 'original', 'my "part".STL');
  expect(code).toContain('from benchysdf import load\n');
  expect(code).toContain('    load("my \\"part\\".STL")\n    .twist(1.5)\n');
  expect(code).toContain('shape.save("my \\"part\\"-sdf.3mf")');
});
