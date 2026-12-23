/** A shape of your own in GLSL: checked on the GPU, and how much its values have to be divided by to stay a safe bound. */
import { problem, shader } from './ops/glsl';
import type { Renderer } from './renderer';

export type Checked = { slope: number } | { error: string };

/**
 * Checks `code` as the app and Python both read it, then compiles it alone, so the GPU's complaint names its own lines.
 * The slope is the steepest change between close pairs of random points in the box `size` mm wide, as glsl() in
 * src/benchysdf/shapes.py measures it, and what it has beyond 1 gets a tenth more for the peaks in between.
 */
export function check(r: Renderer, code: string, size: number): Checked {
  const wrong = problem(code);
  if (wrong) return { error: wrong };
  const log = r.complaint(`#version 300 es\nprecision highp float; precision highp int;\nout vec4 frag;\n${shader(code, 'own_')}\nvoid main() { own_steps = 0; frag = vec4(own_map(vec3(0))); }\n`);
  if (log !== undefined) return { error: tidy(log) };
  const n = 20000, h = size / 2, step = size * 1e-3, xyz = new Float32Array(n * 6), rand = random(1);
  for (let i = 0; i < n; i++) {
    let d: number[];
    do d = [rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1]; while (Math.hypot(...d) > 1 || Math.hypot(...d) < 0.1);
    const k = step / Math.hypot(...d);
    for (let a = 0; a < 3; a++) { xyz[i * 3 + a] = (rand() * 2 - 1) * h; xyz[(n + i) * 3 + a] = xyz[i * 3 + a] + d[a] * k; }
  }
  const f = r.sample({ source: { id: 'glsl', values: { code, size, slope: 1 } }, ops: [] }, xyz);
  let most = 0;
  for (let i = 0; i < n; i++) {
    const apart = Math.hypot(xyz[(n + i) * 3] - xyz[i * 3], xyz[(n + i) * 3 + 1] - xyz[i * 3 + 1], xyz[(n + i) * 3 + 2] - xyz[i * 3 + 2]);
    most = Math.max(most, Math.abs(f[n + i] - f[i]) / apart);
  }
  if (!Number.isFinite(most)) return { error: 'map(p) is not a number somewhere in the box' };
  // Within a thousandth of 1 is the GPU's rounding.
  return { slope: most < 1.001 ? 1 : Math.ceil((1.1 * most - 0.1) * 100) / 100 };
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
