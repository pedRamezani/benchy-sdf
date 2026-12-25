/** Text of a shape of your own, GLSL or an equation: checked on the GPU, and how much its values have to be divided by to stay a safe bound. */
import { SHAPES, type Source } from './ops';
import { shader } from './ops/glsl';
import type { Renderer } from './renderer';

export type Checked = { slope: number } | { error: string };

/**
 * Checks `text` as the app and Python both read it. GLSL is then compiled alone, so the GPU's complaint names its own
 * lines. The slope is the steepest change between close pairs of random points in the shape's box, as glsl() in
 * src/benchysdf/shapes.py measures it, and what it has beyond 1 gets a tenth more for the peaks in between. A shape
 * that brings its own slope, as an equation from the list does, keeps it.
 */
export function check(r: Renderer, source: Source, text: string): Checked {
  const def = SHAPES[source.id], edit = def.edit!;
  const wrong = edit.check(text);
  if (wrong) return { error: wrong };
  const values = { ...source.values, ...edit.set(source.values, text) };
  if (source.id === 'glsl') {
    const log = r.complaint(`#version 300 es\nprecision highp float; precision highp int;\nout vec4 frag;\n${shader(text, 'own_')}\nvoid main() { own_steps = 0; frag = vec4(own_map(vec3(0))); }\n`);
    if (log !== undefined) return { error: tidy(log) };
  }
  if (!edit.measured(values)) return { slope: Number(values.slope) };
  const pipe = { source: { id: source.id, values: { ...values, slope: 1 } }, ops: [] }, { lo, hi } = def.box(values), rand = random(1);
  const most = edit.reach ? alongAxes(r, pipe, lo, hi, edit.reach(values), rand) : betweenPairs(r, pipe, lo, hi, rand);
  if (!Number.isFinite(most)) return { error: `${source.id === 'glsl' ? 'map(p)' : 'The equation'} is not a number somewhere in the box` };
  // Within a thousandth of 1 is the GPU's rounding.
  return { slope: most < 1.001 ? 1 : Math.ceil((1.1 * most - 0.1) * 100) / 100 };
}

type Pipe = Parameters<Renderer['sample']>[0];
const N = 20000;

/** The steepest change between close pairs of random points in the box, as glsl() in Python. */
function betweenPairs(r: Renderer, pipe: Pipe, lo: number[], hi: number[], rand: () => number): number {
  const step = Math.max(...hi.map((h, a) => h - lo[a])) * 1e-3, xyz = new Float32Array(N * 6);
  for (let i = 0; i < N; i++) {
    let d: number[];
    do d = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]; while (Math.hypot(...d) > 1 || Math.hypot(...d) < 0.1);
    const k = step / Math.hypot(...d);
    for (let a = 0; a < 3; a++) { xyz[i * 3 + a] = lo[a] + rand() * (hi[a] - lo[a]); xyz[(N + i) * 3 + a] = xyz[i * 3 + a] + d[a] * k; }
  }
  const f = r.sample(pipe, xyz);
  let most = 0;
  for (let i = 0; i < N; i++) {
    const apart = Math.hypot(xyz[(N + i) * 3] - xyz[i * 3], xyz[(N + i) * 3 + 1] - xyz[i * 3 + 1], xyz[(N + i) * 3 + 2] - xyz[i * 3 + 2]);
    most = Math.max(most, Math.abs(f[N + i] - f[i]) / apart);
  }
  return most;
}

/** The steepest gradient where the field is not held at `reach`, by central steps along the axes, as implicit() in Python. */
function alongAxes(r: Renderer, pipe: Pipe, lo: number[], hi: number[], reach: number, rand: () => number): number {
  const all = 200000, first = new Float32Array(all * 3);
  for (let i = 0; i < all * 3; i++) first[i] = lo[i % 3] + rand() * (hi[i % 3] - lo[i % 3]);
  const f = r.sample(pipe, first), near: number[] = [];
  for (let i = 0; i < all; i++) if (Math.abs(f[i]) < reach * 0.999) near.push(i); // the GPU's float holds a little short of the clamp
  // A twentieth of the reach, not Python's thousandth: in the GPU's 32-bit floats that small a step measures mostly rounding.
  const step = 0.05 * reach, xyz = new Float32Array(near.length * 18);
  near.forEach((i, j) => {
    for (let s = 0; s < 6; s++) for (let a = 0; a < 3; a++) xyz[(j * 6 + s) * 3 + a] = first[i * 3 + a] + (a === s >> 1 ? (s & 1 ? -step : step) : 0);
  });
  const g = r.sample(pipe, xyz);
  let most = 0;
  for (let j = 0; j < near.length; j++) {
    const d = [0, 1, 2].map((a) => (g[j * 6 + a * 2] - g[j * 6 + a * 2 + 1]) / (2 * step));
    most = Math.max(most, Math.hypot(...d));
  }
  return most;
}

/** The first error of a GPU log, as "line N: ...", without the prefix the names were given. */
function tidy(log: string): string {
  const m = /ERROR:\s*\d+:(\d+):\s*(.*)/.exec(log);
  return (m ? `line ${m[1]}: ${m[2]}` : log.replace(/^shader:\s*/, '')).replaceAll('own_', '').trim();
}

/** Repeatable numbers from 0 to 1 (mulberry32). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
