import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { tokens } from '../src/lib/code';
import { guides, lockTo, opAt, places, put, settle, type Stance, stance, type Turn, turned, where } from '../src/lib/handles';
import { type Axis, type Box, count, create, defined, fileName, lines, MAX_OPS, MODEL, modelWith, type Op, OPS, type Pipe, plan, python, shape, SHAPES, type Vec3 } from '../src/lib/ops';
import { expression, pythonOf } from '../src/lib/ops/expression';
import { highlight, knobs, LIMIT, problem, shader, turn } from '../src/lib/ops/glsl';
import { field, uniforms } from '../src/lib/shader';
import { decode, encode, EXAMPLES } from '../src/lib/share';
import { build, type Fixture } from './build';
import json from './fixtures.json';

const fixtures = json as Fixture[];

/** Matches a number to so many decimals (vitest types its matchers as any). */
const close = (x: number, digits: number): unknown => expect.closeTo(x, digits);
const base: Box = { lo: [-29.176499, -15.502432, 0], hi: [30.825824, 15.50241, 48] };
const boat = (...ops: Op[]): Pipe => ({ source: MODEL, ops });

test.each(fixtures)('prints the Python that was verified: $name', (f) => {
  expect(lines(base, build(f)).join('\n')).toBe([f.start ?? 'benchy()', ...f.code].join('\n'));
  expect(defined(base, build(f))).toEqual(f.define ?? []);
});

test('a shape with a long call is defined once by name, two different ones by two names', () => {
  const gyroid = (level: number) => shape('implicit', { equation: 'gyroid', level });
  const p = { source: gyroid(0), ops: [create('union', { smooth: 0 }, 1, { source: gyroid(0), ops: [] }), create('union', { smooth: 0 }, 1, { source: gyroid(0.5), ops: [] })] };
  expect(defined(base, p).map((l) => l.split(' = ')[0])).toEqual(['gyroid', 'gyroid_2']);
  expect(python(base, p)).toMatch(/^import numpy as np\nfrom benchysdf import implicit\n\ngyroid = implicit\(.*\ngyroid_2 = implicit\(.*\n\nshape = \(\n {4}gyroid\n {4}\.union\(\n {8}gyroid,\n/s);
});

test('every operation and shape has a parity fixture', () => {
  const covered = new Set(fixtures.flatMap((f) => [f.source?.[0], ...f.ops.map((o) => o[0])]).filter(Boolean));
  expect([...covered].sort()).toEqual([...Object.keys(OPS), ...Object.keys(SHAPES)].sort());
});

test.each(fixtures)('bounding box contains the shape: $name', (f) => {
  const { box } = plan(base, build(f)), { surface } = f;
  surface.forEach((x, i) => {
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
  const map = (turns: Turn[], p: Vec3) => turns.reduce((q, t) => OPS.rotate.map!(t, base)!(q), p);
  const runs: [Axis, number][][] = [
    [['x', 30], ['y', 45], ['x', -75], ['z', 100], ['y', 15], ['x', 160]],
    [['y', 90], ['x', 30], ['z', 45], ['x', 15]]
  ];
  for (const run of runs) {
    let now: Stance = { turns: [], move: [0, 0, 0] };
    const long: Turn[] = [];
    for (const [axis, by] of run) {
      now = turned(now, [0, 0, 0], axis, by, 0.5);
      long.push({ axis, degrees: by });
      expect(now.turns.length).toBeLessThanOrEqual(3);
    }
    for (const p of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) map(now.turns, p).forEach((v, i) => expect(v).toBeCloseTo(map(long, p)[i], 1));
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


test('a file closed with a skin says so in the code', () => {
  expect(python(base, boat(), 'original', 'cup.stl', 0.35)).toContain('\n    load("cup.stl", wrap=0.35)\n)');
  expect(python(base, boat(), 'original', 'cup.stl')).toContain('\n    load("cup.stl")\n)');
});

test('an open Elongate shows the faces of both halves, and nothing once closed', () => {
  const op = create('elongate', { x: 20, cx: -10, z: 8 }), pipe: Pipe = { source: MODEL, ops: [op] };
  const faces = guides(base, pipe, op).faces, at = (n: number, a: number) => faces[n].map((q) => Math.round(q[a] * 100) / 100);
  const [cx, , cz] = plan(base, { source: MODEL, ops: [] }).box.lo.map((lo, i) => Math.round(((lo + base.hi[i]) / 2) * 100) / 100);
  expect(faces).toHaveLength(4);
  expect(new Set([...at(0, 0), ...at(1, 0)])).toEqual(new Set([cx - 20, cx]));
  expect(new Set([...at(2, 2), ...at(3, 2)])).toEqual(new Set([cz - 4, cz + 4]));
  expect(guides(base, pipe).faces).toEqual([]);
});

test('an open Cut or Mirror half shows its plane', () => {
  for (const id of ['cut', 'symmetrize']) {
    const op = create(id, { axis: 'y', at: 4 }), { faces } = guides(base, boat(op), op);
    expect(faces).toHaveLength(1);
    expect(new Set(faces[0].map((q) => q[1]))).toEqual(new Set([4]));
  }
});

test('an open path shows where it runs, with a point that can be dragged for each set of values', () => {
  const sweep = create('sweep', {}), g = guides(base, boat(sweep), sweep), mid = base.lo.map((x: number, i: number) => (x + base.hi[i]) / 2);
  expect(g.curves).toHaveLength(1);
  expect(g.curves[0][0].map((x, i) => x - mid[i])).toEqual([0, 0, 0].map((x) => close(x, 6)));
  expect(g.knobs.map((k) => k.keys)).toEqual([['vx', 'vy', 'vz'], ['x', 'y', 'z']]);
  expect(g.knobs[1].at.map((x, i) => x - mid[i])).toEqual([40, 0, 15].map((x) => close(x, 6)));
  // The points of Follow sit on its path and only move across the length.
  const follow = create('follow', {}), f = guides(base, boat(follow), follow), end = f.curves[0].at(-1)!;
  expect(f.knobs.map((k) => k.keys[0])).toEqual([undefined, undefined, undefined]);
  expect(f.knobs[2].at).toEqual(end.map((x) => close(x, 4)));
  expect(opAt(boat(follow), f.trail)).toBe(follow);
});

test('an open operation that throws part away adds the shape without it to the shader, and only then', () => {
  const cut = create('cut', {}), twist = create('twist', {}), pipe = boat(cut, twist), p = plan(base, pipe);
  const { source } = field(p, cut);
  expect(source).toContain('#define GHOST');
  // The ghost skips the cut and keeps the twist after it.
  expect(source).toMatch(new RegExp(`float kf${p.stages[0].slot}\\(vec3 p\\) \\{ return f0\\(p\\); \\}`));
  expect(source).toContain(`float ghost(vec3 p) { return kf${p.stages[1].slot}(p); }`);
  expect(field(p).source).not.toContain('ghost');
  expect(field(plan(base, boat(twist)), cut).source).not.toContain('ghost');
});

test('planes have dots that move them: Cut and Mirror half along their axis, Elongate its cut and its length', () => {
  const cut = create('cut', { axis: 'x', at: 7 }), { knobs } = guides(base, boat(cut), cut);
  expect(knobs.map((k) => k.keys)).toEqual([['at', undefined, undefined]]);
  expect(knobs[0].at[0]).toBe(7);
  const op = create('elongate', { x: 20, cx: -10 }), e = guides(base, boat(op), op), mid = (base.lo[0] + base.hi[0]) / 2;
  expect(e.knobs.map((k) => k.keys[0])).toEqual(['cx', 'x', 'x']);
  expect(e.knobs.map((k) => k.at[0])).toEqual([-10, -20, 0].map((d) => close(Math.round(mid * 100) / 100 + d, 6)));
});

test('Twist shows the line it turns about, Dish also the rings where its lift starts and is complete', () => {
  const twist = create('twist', {}), t = guides(base, boat(twist), twist);
  expect(t.curves).toHaveLength(1);
  expect(t.curves[0].every((q) => q[0] === 0 && q[1] === 0)).toBe(true);
  const dish = create('bend_radial', { dz: 10, r0: 5, r1: 32 }), d = guides(base, boat(dish), dish);
  expect(d.curves.slice(1).map((c) => Math.round(Math.hypot(c[7][0], c[7][1])))).toEqual([5, 32]);
  expect(d.curves[2][0][2]).toBe(base.lo[2] + 10);
  expect(d.knobs.map((k) => k.keys)).toEqual([['r0', undefined, undefined], ['r1', undefined, 'dz']]);
});

test('Bend shows its arc with a dot at the end for the angle, Wave its wave with dots on two crests', () => {
  const bend = create('bend', { degrees: 60 }), b = guides(base, boat(bend), bend);
  expect(b.knobs.map((k) => k.keys)).toEqual([[undefined, undefined, 'degrees']]);
  expect(b.knobs[0].at).toEqual(b.curves[0].at(-1));
  const wave = create('wave', { phase: 350 }), w = guides(base, boat(wave), wave), xs = w.curves[0].map((q) => q[0]);
  expect(w.knobs.map((k) => k.keys)).toEqual([['phase', undefined, 'amplitude'], ['wavelength', undefined, undefined]]);
  // Both dots are crests: as high as the wave goes, and on the line, which reaches them.
  for (const k of w.knobs) {
    expect(k.at[2]).toBeCloseTo((base.lo[2] + base.hi[2]) / 2 + 3, 6);
    expect(k.at[0]).toBeGreaterThanOrEqual(Math.min(...xs) - 1e-9);
    expect(k.at[0]).toBeLessThanOrEqual(Math.max(...xs) + 1e-9);
  }
  expect(Math.abs(w.knobs[1].at[0] - w.knobs[0].at[0])).toBeCloseTo(30, 6);
});

test('a drag that starts along an arm moves along that arm alone, one across moves freely, and Shift always locks', () => {
  const s: [number, number][] = [[1, 0], [0, -1], [0.7, 0.7]];
  expect(lockTo(s, [0, 1], [10, 1])).toBe(0);
  expect(lockTo(s, [0, 1], [-10, -1])).toBe(0); // against the arm counts too
  expect(lockTo(s, [0, 1], [1, 8])).toBe(1);
  expect(lockTo(s, [0, 1], [5, 5])).toBeUndefined();
  expect(lockTo(s, [0, 1], [5, 4], true)).toBe(0);
  expect(lockTo(s, [0, 1, 2], [5, 5])).toBe(2);
});

const REFUSED = JSON.parse(readFileSync(new URL('../../tests/glsl/refused.json', import.meta.url), 'utf8')) as [string, string][];

test.each(REFUSED)('refuses the GLSL that Python refuses: %s', (code, says) => {
  expect(problem(code)).toContain(says);
});

test('GLSL of your own gets its own names and a loop budget in the shader', () => {
  const code = '#define N 3\nconst float R = 2.;\nfloat ring(vec3 p, float r) { return length(p) - r; }\nfloat map(vec3 p) {\n  float d = 1e9;\n  for (int i = 0; i < N; i++) d = min(d, ring(p, R * float(i)));\n  return d;\n}\n';
  expect(problem(code)).toBeUndefined();
  const out = shader(code, 'own3_');
  expect(out).toMatch(/^int own3_steps;\n#line 1\n/);
  // Names from the top get the prefix, locals and built-ins keep theirs, and lines stay where they were.
  expect(out.split('\n').slice(2)).toEqual([
    '',
    'const float own3_R = 2. ; ',
    'float own3_ring ( vec3 p , float r ) { return length ( p ) - r ; } ',
    'float own3_map ( vec3 p ) { ',
    'float d = 1e9 ; ',
    `for ( int i = 0 ; i < 3 ; i ++ ) { if (++own3_steps > ${LIMIT}) break; d = min ( d , own3_ring ( p , own3_R * float ( i ) ) ) ; } `,
    'return d ; ',
    '} ',
    ''
  ]);
  // A shape of your own prints its code as Python reads it, numbered from the same first line.
  const s = shape('glsl', { code, size: 10, slope: 1.25 });
  expect(SHAPES.glsl.python(s.values)).toBe(`glsl("""\\\n${code.trimEnd()}\n""", 5, slope=1.25)`);
  expect(field(plan(base, { source: s, ops: [] })).source).toContain('own0_steps = 0; float d = own0_map(p);');
});

test('a link cannot bring in GLSL the checks refuse', () => {
  const s = shape('glsl', {});
  const bad = encode({ model: 'original', source: { ...s, values: { ...s.values, code: 'uniform float t; float map(vec3 p) { return t; }' } }, ops: [] });
  expect(decode(bad).source.values.code).toBe(s.values.code);
});

test('GLSL is coloured in pieces that join up to the code again, half typed or not', () => {
  for (const code of [SHAPES.glsl.params[0].value as string, 'float f(vec3 p) { /* open', '#define K 2\nuniform float t;']) {
    expect(highlight(code).map((l) => l.text).join('')).toBe(code);
  }
  const kinds = Object.fromEntries(highlight('#define K 2\nfloat x = sin(1.5); // hi\nhalf y; while').filter((l) => l.kind !== 'plain').map((l) => [l.text.trim(), l.kind]));
  expect(kinds).toEqual({ '#define K 2': 'define', float: 'type', sin: 'call', '1.5': 'number', '// hi': 'comment', half: 'bad', while: 'bad' });
});

test('a top-level const with a range gets a slider, which writes its number back into the code', () => {
  const code = 'const int SIDES = 6; // 3..12\nconst float TWIST_RATE = .5;  //0..2\nconst float R = 1.;\nconst int BAD = 20; // 1..5\nconst int F = 2; // 0.5..4\n';
  const found = knobs(code);
  expect(found.map(({ name, label, int, value, min, max, step }) => ({ name, label, int, value, min, max, step }))).toEqual([
    { name: 'SIDES', label: 'Sides', int: true, value: 6, min: 3, max: 12, step: 1 },
    { name: 'TWIST_RATE', label: 'Twist rate', int: false, value: 0.5, min: 0, max: 2, step: 0.01 }
  ]);
  const turned = turn(turn(code, found[1], 1), found[0], 9.4);
  expect(turned.split('\n').slice(0, 2)).toEqual(['const int SIDES = 9; // 3..12', 'const float TWIST_RATE = 1.0;  //0..2']);
  expect(problem(turned + 'float map(vec3 p) { return length(p) - TWIST_RATE * float(SIDES); }')).toBeUndefined();
  expect(knobs(SHAPES.glsl.params[0].value as string).map((k) => k.name)).toEqual(['R', 'HOLES']);
});

test('a #define of a number with a range gets a slider too, an int unless its number has a point', () => {
  const code = '#define N 6 // 3..12\n  # define TWIST 1. // 0..2\n#define K 2\n#define F(x) x // 0..1\n';
  const found = knobs(code);
  expect(found.map(({ name, int, value, step }) => ({ name, int, value, step }))).toEqual([{ name: 'N', int: true, value: 6, step: 1 }, { name: 'TWIST', int: false, value: 1, step: 0.01 }]);
  const turned = turn(turn(code, found[1], 2), found[0], 4);
  expect(turned.split('\n').slice(0, 2)).toEqual(['#define N 4 // 3..12', '  # define TWIST 2.0 // 0..2']);
  expect(problem(turned.split('\n').slice(0, 2).join('\n') + '\nfloat map(vec3 p) { return length(p) - TWIST * float(N); }')).toBeUndefined();
});

test('an equation of your own reads as Python and as GLSL alike, and refuses what the two read differently', () => {
  expect(expression('-x**2 + 2*y - np.sin(pi * z) / 3')).toBe('-((x * x)) + 2. * y - sin(3.14159265358979 * z) / 3.');
  expect(expression('(x**2 + y**2 + z**2 + 3)**2 - 16 * (x**2 + y**2)')).toContain('((x * x) + (y * y) + (z * z) + 3.) * ((x * x)');
  expect(expression('- -x')).toBe('-(-(x))'); // never --, which GLSL reads as one step down
  expect(pythonOf('sin(x) + np.cos(y) * pi')).toBe('np.sin(x) + np.cos(y) * np.pi');
  for (const [bad, says] of [['min(x, y)', 'unknown name'], ['x**0.5', 'whole number'], ['x ** y', 'whole number'], ['(x + 1', "expected ')'"], ['x y', "unexpected 'y'"], ['p.x', "unknown name 'p'"], ['', 'empty'], ['__import__("os")', 'unknown name']]) {
    expect(() => expression(bad)).toThrow(says);
  }
  // The listed equations go through the same translator.
  for (const kind of (SHAPES.implicit.params[0] as { options: readonly string[] }).options) if (kind !== 'custom') expect(field(plan(base, { source: shape('implicit', { equation: kind }), ops: [] })).source).toContain('f[i] = ');
});

test('editing a listed equation makes it your own, with its scale in mm and its level written in', () => {
  const edit = SHAPES.implicit.edit!, values = shape('implicit', { equation: 'cassini', level: 0, scale: 4 }).values;
  const text = edit.shown(values);
  expect(text.startsWith('((x - 1)**2')).toBe(true);
  const own = { ...values, ...edit.set(values, text), slope: 1.5 };
  expect(own).toMatchObject({ equation: 'custom', scale: 6 });
  expect(SHAPES.implicit.python(own)).toBe(`implicit(lambda x, y, z: ${text}, 15, scale=6, slope=1.5)`);
  const line = `surface = ${SHAPES.implicit.python(own)}`;
  expect(edit.around(line, text)).toEqual(['surface = implicit(lambda x, y, z: ', ', 15, scale=6, slope=1.5)']);
});

test('a typed file name is made safe, and Python saves under it', () => {
  expect(fileName('  my/boat:v2?.3mf ')).toBe('myboatv2');
  expect(fileName('a\u0000b.STL')).toBe('ab');
  expect(python(base, { source: shape('sphere', {}), ops: [] }, 'original', undefined, 0, 'ball').trimEnd().split('\n').at(-1)).toBe('shape.save("ball.3mf")');
});
