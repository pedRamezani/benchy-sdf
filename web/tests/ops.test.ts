import { expect, test } from 'vitest';
import { mesh, stl } from '../src/lib/mesher';
import { half, spline } from '../src/lib/data';
import { fromHalf } from '../src/lib/solid';
import { tokens } from '../src/lib/code';
import { places, put, settle, stance, turned, where } from '../src/lib/handles';
import { count, create, lines, MAX_OPS, MODEL, modelWith, type Op, OPS, type Pipe, plan, python, shape, SHAPES } from '../src/lib/ops';
import { field, uniforms } from '../src/lib/shader';
import { decode, encode, EXAMPLES } from '../src/lib/share';
import { build } from './build';
import fixtures from './fixtures.json';

const base = { lo: [-29.176499, -15.502432, 0], hi: [30.825824, 15.50241, 48] } as any;
const boat = (...ops: Op[]): Pipe => ({ source: MODEL, ops });

test.each(fixtures)('prints the Python that was verified: $name', (f: any) => {
  expect(lines(base, build(f)).join('\n')).toBe([f.start ?? 'benchy()', ...f.code].join('\n'));
});

test('every operation and shape has a parity fixture', () => {
  const covered = new Set(fixtures.flatMap((f: any) => [f.source?.[0], ...f.ops.map((o: any) => o[0])]).filter(Boolean));
  expect([...covered].sort()).toEqual([...Object.keys(OPS), ...Object.keys(SHAPES)].sort());
});

test.each(fixtures)('bounding box contains the shape: $name', (f: any) => {
  const { box } = plan(base, build(f)), { surface } = f;
  surface.forEach((x: number, i: number) => {
    expect(x).toBeGreaterThanOrEqual(box.lo[i % 3] - 0.02);
    expect(x).toBeLessThanOrEqual(box.hi[i % 3] + 0.02);
  });
});

test('the printed program starts from the chosen model', () => {
  expect(python(base, boat(), 'filled')).toContain('\n    benchy(filled=True)\n)');
  expect(python(base, boat(), 'filled_no_text')).toContain('benchy(text=False, filled=True)');
  expect(modelWith(false, true)).toBe('filled_no_text');
});

test('switched-off operations are commented out and change nothing', () => {
  const ops = [create('stretch', { z: 2 }), create('twist')];
  ops[0].on = false;
  expect(python(base, boat(...ops))).toContain('\n    # .stretch(z=2)\n    .twist(1.5)\n)');
  expect(plan(base, boat(...ops)).stages[0].after).toEqual(base);
});

test('offsets are flagged approximate only after a deformation', () => {
  const rough = (...ops: Op[]) => plan(base, boat(...ops)).stages.map((s) => s.rough.map(Number).join(''));
  expect(rough(create('inflate'), create('twist'), create('rotate'), create('inflate'), create('shell'))).toEqual(['00', '00', '00', '10', '00']);
  // A hard join reads no mm and passes the distortion of either shape on; a soft one needs both corrected.
  const twisted = { source: shape('box'), ops: [create('twist')] };
  expect(rough(create('subtract', {}, 1, twisted), create('inflate'))).toEqual(['00', '10']);
  expect(rough(create('subtract', { smooth: 1 }, 1, twisted), create('inflate'))).toEqual(['01', '00']);
});

test('a shape survives the URL', () => {
  for (const pipe of Object.values(EXAMPLES)) for (const model of ['original', 'filled'] as const) expect(decode(encode({ model, ...pipe }))).toEqual({ model, ...pipe });
  expect(encode({ model: 'original', ...boat() })).toBe('');
  expect(encode({ model: 'no_text', ...boat() })).toBe('#no_text');
  const off = [create('cut', { axis: 'x' })];
  off[0].on = false;
  expect(decode(encode({ model: 'original', ...boat(...off) })).ops).toEqual(off);
});

test('a broken or hostile URL is cleaned up', () => {
  expect(decode('#%')).toEqual({ model: 'original', ...boat() });
  expect(decode('#{}').ops).toEqual([]);
  expect(decode('#constructor').model).toBe('original');
  const stack = (x: unknown) => decode('#' + encodeURIComponent(JSON.stringify(x))).ops;
  expect(stack([['constructor', {}, 1], ['nope', {}, 1], null])).toEqual([]);
  expect(stack([['twist', { rate: 999, evil: '";import os' }, 1]])).toEqual([create('twist', { rate: 4 })]);
  expect(stack([['cut', { axis: 'x");x("', at: 'y' }, 1]])).toEqual([create('cut')]);
  expect(stack(Array(50).fill(['twist', {}, 1]))).toHaveLength(MAX_OPS);
  expect(stack([['wave', { along: 'y', toward: 'y' }, 1]])).toEqual([create('wave')]);
});

test('nested pipes are cleaned up and counted like the rest', () => {
  const read = (x: unknown) => decode('#' + encodeURIComponent(JSON.stringify(x)));
  const pipe = read([['box', { dx: 1e9, x: '1)' }], ['subtract', { smooth: -4 }, 1, [['prism', { sides: 99, axis: '");' }], ['nope'], ['twist', {}, 0]]], ['sphere', {}]]);
  expect(pipe.source).toEqual(shape('box', { dx: 120 }));
  expect(pipe.ops).toEqual([create('subtract', {}, 1, { source: shape('prism', { sides: 12 }), ops: [{ ...create('twist'), on: false }] })]);
  let deep: unknown[] = [];
  for (let i = 0; i < 60; i++) deep = [['subtract', {}, 1, deep], ['twist', {}, 1]];
  expect(count(read(deep))).toBe(MAX_OPS);
  expect(uniforms(plan(base, read(deep))).length).toBe(8 * (2 * MAX_OPS + 1));
  // Links from before shapes could be combined.
  expect(read([['twist', { rate: 2 }, 1]])).toEqual({ model: 'original', ...boat(create('twist', { rate: 2 })) });
});

test('links from when shapes held their own place still mean the same', () => {
  const read = (x: unknown) => decode('#' + encodeURIComponent(JSON.stringify(x)));
  const { ops, source } = read([['torus', { radius: 20, x: 5, y: 0, z: 4 }], ['union', {}, 1, [['sphere', { radius: 10, x: 0, y: 0, z: 0 }], ['stretch', { x: 2 }, 1]]]]);
  expect(source).toEqual(shape('torus', { radius: 20 }));
  expect(ops.map((o) => o.id)).toEqual(['translate', 'union']);
  expect(ops[0].values).toEqual({ x: 5, y: 0, z: 4 });
  expect(ops[1].other!.ops.map((o) => o.id)).toEqual(['stretch']);
});

test('placing writes the last lines of a shape and nothing else', () => {
  const pipe: Pipe = { source: shape('sphere'), ops: [create('translate', { x: 1 }), create('stretch'), create('union')] };
  const ids = () => pipe.ops.map((o) => o.id);
  const ball = () => places(base, pipe)[0];
  expect(where(ball())).toEqual([0, 0, 0]);
  expect(put(ball(), [4, 0, 2], 1, 0)).toBe(false); // no room
  expect(put(ball(), [4, 0, 2], 1, 1)).toBe(true);
  expect(ids()).toEqual(['translate', 'stretch', 'translate', 'union']);
  expect(ball().at).toEqual([5, 0, 2]);
  const line = pipe.ops[2];
  settle(pipe, turned(stance(pipe), [1, 0, 0], 'z', 90, 0.5), 1);
  expect(ids()).toEqual(['translate', 'stretch', 'rotate', 'translate', 'union']);
  ball().at.forEach((v, i) => expect(v).toBeCloseTo([5, 0, 2][i])); // it turns on the spot
  expect(line.id).toBe('translate');
  settle(pipe, { turns: [{ axis: 'z', degrees: 0 }], move: [0, 0, 0] }, 1, Infinity, true);
  expect(ids()).toEqual(['translate', 'stretch', 'union']);
});

test('any number of turns fits in three rotations', () => {
  const map = (s: any, p: any) => s.turns.reduce((q: any, t: any) => OPS.rotate.map!(t, base)!(q), p);
  for (const hard of [false, true]) {
    let now = { turns: [], move: [0, 0, 0] } as any, long = { turns: [] as any[] };
    for (const [axis, by] of hard ? [['y', 90], ['x', 30], ['z', 45], ['x', 15]] : [['x', 30], ['y', 45], ['x', -75], ['z', 100], ['y', 15], ['x', 160]]) {
      now = turned(now, [0, 0, 0], axis as string, by as number, 0.5);
      long.turns.push({ axis, degrees: by });
      expect(now.turns.length).toBeLessThanOrEqual(3);
    }
    for (const p of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) map(now, p).forEach((v: number, i: number) => expect(v).toBeCloseTo(map(long, p)[i], 1));
  }
});

test('code is coloured without changing it', () => {
  for (const line of [...lines(base, EXAMPLES['Boat imprint']), '# .cut("z", -2.5, keep="above")', 'load("a \\" #1.stl")', "from benchysdf import benchy"]) expect(tokens(line).map((t) => t.text).join('')).toBe(line);
  expect(tokens('.cut("z", -2.5)').filter((t) => t.kind === 'value').map((t) => t.text)).toEqual(['"z"', '-2.5']);
  expect(tokens('# .twist(1)').map((t) => t.kind)).toEqual(['note']);
});

test('nested lines stay valid Python when some are switched off', () => {
  const off = { ...create('twist'), on: false }, inner = { source: shape('sphere'), ops: [create('shell'), off] };
  const text = python(base, boat({ ...create('subtract', { smooth: 1 }, 1, inner) }, { ...create('union', {}, 1, inner), on: false }));
  expect(text).toBe(`from benchysdf import benchy, sphere

shape = (
    benchy()
    .subtract(
        sphere(10)
        .shell(0.8),
        # .twist(1.5)
        smooth=1,
    )
    # .union(
    #     sphere(10)
    #     .shell(0.8),
    #     # .twist(1.5)
    # )
)
shape.save("benchy.3mf")
`);
});

test('moving a slider never changes the shader, except to or from a hard seam', () => {
  const twisted = (smooth: number, rate: number) => field(plan(base, boat(create('twist', { rate }), create('union', { smooth }, 1, { source: shape('box', { dx: rate * 9 }), ops: [] })))).source;
  expect(twisted(1, 1)).toBe(twisted(5, 2));
  expect(twisted(0, 1)).not.toBe(twisted(5, 1));
});

function sample(f: (x: number, y: number, z: number) => number, n: number, voxel: number) {
  const values = new Float32Array(n ** 3), start = (-n * voxel) / 2 + 0.013;
  for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values[i++] = f(start + x * voxel, start + y * voxel, start + z * voxel);
  return { values, dim: [n, n, n] as [number, number, number], start: [start, start, start] as [number, number, number], voxel };
}

test.each([
  ['sphere', (x: number, y: number, z: number) => Math.hypot(x - 1, y, z + 2) - 5, (4 / 3) * Math.PI * 125, [1, 0, -2]],
  // Flat faces exactly on grid planes are the classic way to get holes and zero-area triangles.
  ['box', (x: number, y: number, z: number) => Math.max(Math.abs(x - 0.013), Math.abs(y - 0.013), Math.abs(z - 0.013)) - 4, 512, [0.013, 0.013, 0.013]]
])('meshes a %s into a closed solid', (_, f, volume, center) => {
  const m = mesh(sample(f, 60, 0.25)), edges = new Map<string, number>();
  for (let i = 0; i < m.triangles.length; i += 3) for (let k = 0; k < 3; k++) {
    const a = m.triangles[i + k], b = m.triangles[i + ((k + 1) % 3)];
    edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1);
  }
  for (const [e, n] of edges) { expect(n).toBe(1); expect(edges.get(e.split(',').reverse().join())).toBe(1); }
  const { file, stats } = stl(m);
  expect(file.byteLength).toBe(84 + 50 * stats.triangles);
  expect(Math.abs(stats.volume / volume - 1)).toBeLessThan(0.01);
  stats.center.forEach((x, k) => expect(x).toBeCloseTo(center[k], 2));
});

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

test('a file closed with a skin says so in the code', () => {
  expect(python(base, boat(), 'original', 'cup.stl', 0.35)).toContain('\n    load("cup.stl", wrap=0.35)\n)');
  expect(python(base, boat(), 'original', 'cup.stl')).toContain('\n    load("cup.stl")\n)');
});
