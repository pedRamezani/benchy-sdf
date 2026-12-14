/**
 * Every operation, defined once: its controls, its Python, its GLSL and its effect on the bounding box.
 * tests/app.e2e.ts checks that the GLSL and the Python really describe the same shape.
 */
import { carry, folds, path } from './path';

export type Vec3 = [number, number, number];
export interface Box { lo: Vec3; hi: Vec3 }
export interface NumberParam { key: string; label: string; min: number; max: number; step: number; value: number; unit: string }
/** `not` names another choice that must stay different. */
export interface ChoiceParam { key: string; label: string; options: string[]; value: string; not?: string }
export type Param = NumberParam | ChoiceParam;
export type Values = Record<string, number | string>;
export interface Op { id: string; on: boolean; values: Values }

interface OpDef {
  label: string;
  group: 'Deform' | 'Offset' | 'Cut and fold' | 'Place';
  hint: string;
  params: Param[];
  python: (v: any, box: Box) => string;
  /** Up to 8 numbers the GLSL reads as u(0) to u(7). */
  uniforms: (v: any, box: Box) => number[];
  /** Function body taking `vec3 p`, returning a distance. `f` evaluates the shape before this operation. */
  glsl: (f: string, u: (i: number) => string, row: number) => string;
  /** Points of a curve the GLSL can look up with along(row, t, ...). */
  path?: (v: any, box: Box) => Vec3[];
  box: (b: Box, v: any) => Box;
  /** Something worth saying about these values, if anything. */
  warn?: (v: any, box: Box) => string | undefined;
  /** Reads true distances from its input, so a distorted input has to be corrected first. */
  needsDistance?: boolean;
  /** Returns values smaller than the true distance. */
  distorts?: boolean;
}

const num = (key: string, label: string, min: number, max: number, step: number, value: number, unit = ' mm'): NumberParam =>
  ({ key, label, min, max, step, value, unit });
const pick = (key: string, label: string, options: string[], value = options[0]): ChoiceParam => ({ key, label, options, value });

/**
 * How many times larger than the boat a model is, as 1, 2 or 5 times a power of ten. Every length a control
 * offers is multiplied by it, so the ranges suit a ring as well as a vase.
 */
export function unitFor(b: Box): number {
  const x = Math.hypot(...b.lo.map((l, i) => b.hi[i] - l)) / 82.6, p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return tidy(p * (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10));
}
const tidy = (x: number) => Number(x.toPrecision(9));
const factor = (p: Param, unit: number) => (!isNumber(p) ? 1 : p.unit === ' mm' ? unit : p.unit === '°/mm' ? 1 / unit : 1);
/** The controls of an operation for a model of that size. */
export const params = (id: string, unit = 1): Param[] => OPS[id].params.map((p) => {
  const f = factor(p, unit);
  return f === 1 || !isNumber(p) ? p : { ...p, min: tidy(p.min * f), max: tidy(p.max * f), step: tidy(p.step * f), value: tidy(p.value * f) };
});
/** Operations meant for the boat, resized. */
export const resize = (ops: Op[], unit: number): Op[] => ops.map((op) => ({
  ...op, values: Object.fromEntries(OPS[op.id].params.map((p) => [p.key, isNumber(p) ? tidy((op.values[p.key] as number) * factor(p, unit)) : op.values[p.key]]))
}));

export const isNumber = (p: Param): p is NumberParam => 'min' in p;
export const AXES = ['x', 'y', 'z'];
const r2 = (x: number) => Math.round(x * 100) / 100;
const span = (b: Box, a: number): [number, number] => [r2(b.lo[a]), r2(b.hi[a])];
const center = (b: Box) => b.lo.map((x, i) => r2((x + b.hi[i]) / 2)) as Vec3;
const rad = (d: number) => (d * Math.PI) / 180;
const smooth = (t: number) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };
const grow = (b: Box, r: number): Box => ({ lo: b.lo.map((x) => x - r) as Vec3, hi: b.hi.map((x) => x + r) as Vec3 });

/** Bounding box of a box pushed through a continuous map, sampled on a lattice with a small margin. */
function warp(b: Box, fn: (p: Vec3) => Vec3): Box {
  const N = 10, lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) for (let k = 0; k <= N; k++) {
    const t = [i, j, k], q = fn(b.lo.map((x, a) => x + ((b.hi[a] - x) * t[a]) / N) as Vec3);
    for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], q[a]); hi[a] = Math.max(hi[a], q[a]); }
  }
  return grow({ lo, hi }, 0.5);
}

const named = (v: Values, keys: string[], skip: number) =>
  keys.filter((k) => v[k] !== skip).map((k) => `${k}=${v[k]}`).join(', ');

const tuple = (p: Vec3) => `(${p.join(', ')})`;
const route = (v: any): Vec3[] => [[0, 0, 0], [v.vx, v.vy, v.vz], [v.x, v.y, v.z]];
/** Four stations at equal steps along the length; the stern one stays where it is. */
const stations = (v: any, b: Box): Vec3[] => {
  const [lo, hi] = span(b, 0);
  return [[lo, 0, 0], [r2(lo + (hi - lo) / 3), v.y1, v.z1], [r2(lo + ((hi - lo) * 2) / 3), v.y2, v.z2], [hi, v.y3, v.z3]];
};

export const OPS: Record<string, OpDef> = {
  stretch: {
    label: 'Stretch', group: 'Deform', hint: 'Scale each direction on its own',
    params: [num('x', 'Length', 0.4, 2.5, 0.01, 1, '×'), num('y', 'Width', 0.4, 2.5, 0.01, 1, '×'), num('z', 'Height', 0.4, 2.5, 0.01, 1.4, '×')],
    python: (v) => `.stretch(${named(v, AXES, 1)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `vec3 s = vec3(${u(0)}, ${u(1)}, ${u(2)}); return ${f}(p / s) * min(s.x, min(s.y, s.z));`,
    box: (b, v) => ({ lo: [b.lo[0] * v.x, b.lo[1] * v.y, b.lo[2] * v.z], hi: [b.hi[0] * v.x, b.hi[1] * v.y, b.hi[2] * v.z] }),
    distorts: true
  },
  twist: {
    label: 'Twist', group: 'Deform', hint: 'Turn more with height',
    params: [num('rate', 'Rate', -4, 4, 0.05, 1.5, '°/mm')],
    python: (v) => `.twist(${v.rate})`,
    uniforms: (v) => [rad(v.rate)],
    glsl: (f, u) => `float k = shear(abs(${u(0)}) * length(p.xy)); p.xy = turn(p.xy, -${u(0)} * p.z); return ${f}(p) * k;`,
    box: (b, v) => warp(b, ([x, y, z]) => { const t = rad(v.rate) * z, c = Math.cos(t), s = Math.sin(t); return [c * x - s * y, s * x + c * y, z]; }),
    distorts: true
  },
  bend: {
    label: 'Bend', group: 'Deform', hint: 'Curl the length upward into an arc',
    params: [num('degrees', 'Angle', -120, 120, 1, 50, '°')],
    python: (v, b) => `.bend(${v.degrees}, span=(${span(b, 0).join(', ')}))`,
    uniforms: (v, b) => { const [lo, hi] = span(b, 0); return [(lo + hi) / 2, v.degrees ? (hi - lo) / rad(v.degrees) : 0]; },
    glsl: (f, u) => `float m = ${u(0)}, r = ${u(1)}; if (r == 0.) return ${f}(p);
      vec2 v = vec2(p.x - m, r - p.z) * sign(r); float q = length(v);
      return ${f}(vec3(m + r * atan(v.x, v.y), p.y, r - q * sign(r))) * clamp(q / abs(r), .05, 1.);`,
    box: (b, v) => {
      if (!v.degrees) return b;
      const [lo, hi] = span(b, 0), m = (lo + hi) / 2, r = (hi - lo) / rad(v.degrees);
      return warp(b, ([x, y, z]) => { const t = (x - m) / r, q = r - z; return [m + q * Math.sin(t), y, r - q * Math.cos(t)]; });
    },
    distorts: true
  },
  wave: {
    label: 'Wave', group: 'Deform', hint: 'Make the whole shape wavy along one axis',
    params: [
      { ...pick('along', 'Runs along', AXES, 'x'), not: 'toward' }, { ...pick('toward', 'Moves', AXES, 'z'), not: 'along' },
      num('amplitude', 'Height', 0, 15, 0.1, 3), num('wavelength', 'Length', 8, 120, 0.5, 30), num('phase', 'Shift', 0, 360, 5, 0, '°')
    ],
    python: (v) => `.wave("${v.along}", "${v.toward}", ${v.amplitude}, ${v.wavelength}, phase=${v.phase})`,
    uniforms: (v) => [AXES.indexOf(v.along), AXES.indexOf(v.toward), v.amplitude, (2 * Math.PI) / v.wavelength, rad(v.phase)],
    glsl: (f, u) => `p[int(${u(1)})] -= ${u(2)} * sin(${u(3)} * p[int(${u(0)})] + ${u(4)}); return ${f}(p) * shear(${u(2)} * ${u(3)});`,
    box: (b, v) => {
      const a = AXES.indexOf(v.toward), out: Box = { lo: [...b.lo], hi: [...b.hi] };
      out.lo[a] -= v.amplitude; out.hi[a] += v.amplitude;
      return out;
    },
    distorts: true
  },
  follow: {
    label: 'Follow a path', group: 'Deform', hint: 'Curve the length along a path, set at three points from back to front',
    params: [
      num('y1', 'Side, 1/3', -40, 40, 0.5, 3), num('y2', 'Side, 2/3', -40, 40, 0.5, 10), num('y3', 'Side, end', -40, 40, 0.5, 22),
      num('z1', 'Up, 1/3', -40, 40, 0.5, 0), num('z2', 'Up, 2/3', -40, 40, 0.5, 2), num('z3', 'Up, end', -40, 40, 0.5, 6)
    ],
    python: (v, b) => `.follow([${stations(v, b).map(tuple).join(', ')}], span=(${span(b, 0).join(', ')}))`,
    path: stations,
    warn: (v, b) => folds(path(stations(v, b)), [b.lo[1], b.hi[1]], [b.lo[2], b.hi[2]]) ? 'This bend is tighter than the shape is wide, so it folds into itself on the inside.' : undefined,
    uniforms: (v, b) => [...span(b, 0), path(stations(v, b)).length],
    // A point can belong to several spots on the path, one wherever the line to it is square to the path.
    // Each shows as a sign change between stations, is found by false position, and counts.
    glsl: (f, u, row) => `vec3 X, T, U; const float N = 24.; float L = ${u(2)}, w = ${u(1)} - ${u(0)}, best = 1e9, prev = 0.;
      for (float i = 0.; i <= N + 1.; i++) {
        float t = min(i, N) / N; along(${row}, t, X, T, U); float g = dot(p - X, T);
        float was = prev; prev = g; bool first = i == 0., last = i > N;
        if (first ? g > 0. : last ? was <= 0. : was * g > 0. || was == 0.) continue;
        if (!first && !last) {
          float a = (i - 1.) / N, b = t, ga = was, gb = g;
          for (int k = 0; k < 8; k++) {
            t = mix(a, b, ga / (ga - gb)); along(${row}, t, X, T, U); float m = dot(p - X, T);
            if (abs(m) < 1e-4) break;
            if (m * ga > 0.) { a = t; ga = m; gb *= .5; } else { b = t; gb = m; ga *= .5; }
          }
        }
        float e = 1. / 64., t0 = max(0., t - e), t1 = min(1., t + e);
        vec3 o = p - X, bend = (normalize(look(${row} * 3 + 1, t1)) - normalize(look(${row} * 3 + 1, t0))) / ((t1 - t0) * L);
        float beyond = first || last ? dot(o, T) : 0., tight = first || last ? 1. : abs(1. - dot(bend, o));
        float d = ${f}(vec3(${u(0)} + (t * L + beyond) / L * w, dot(o, cross(U, T)), dot(o, U)));
        best = min(best, d * clamp(L / w * tight, .05, 1.));
      }
      return best;`,
    box: (b, v) => {
      const [lo, hi] = span(b, 0), c = path(stations(v, b));
      return warp(b, ([x, y, z]) => carry(c, ((x - lo) / (hi - lo)) * c.length, y, z));
    },
    distorts: true
  },
  bend_linear: {
    label: 'Lean', group: 'Deform', hint: 'Shift the top sideways, easing in from the base',
    params: [num('x', 'Forward', -40, 40, 0.5, 12), num('y', 'Sideways', -40, 40, 0.5, 0)],
    python: (v, b) => `.bend_linear(x=${v.x}, y=${v.y}, span=(${span(b, 2).join(', ')}))`,
    uniforms: (v, b) => [v.x, v.y, ...span(b, 2)],
    glsl: (f, u) => `vec2 o = vec2(${u(0)}, ${u(1)}); float w = ${u(3)} - ${u(2)}, t = clamp((p.z - ${u(2)}) / w, 0., 1.);
      p.xy -= o * t * t * (3. - 2. * t); return ${f}(p) * shear(length(o) * 6. * t * (1. - t) / w);`,
    box: (b, v) => { const [lo, hi] = span(b, 2); return warp(b, ([x, y, z]) => { const t = smooth((z - lo) / (hi - lo)); return [x + v.x * t, y + v.y * t, z]; }); },
    distorts: true
  },
  bend_radial: {
    label: 'Dish', group: 'Deform', hint: 'Lift or drop with distance from the centre',
    params: [num('dz', 'Lift', -30, 30, 0.5, 10), num('r0', 'Starts at', 0, 30, 0.5, 5), num('r1', 'Complete at', 31, 60, 0.5, 32)],
    python: (v) => `.bend_radial(${v.dz}, r0=${v.r0}, r1=${v.r1})`,
    uniforms: (v) => [v.dz, v.r0, v.r1],
    glsl: (f, u) => `float w = ${u(2)} - ${u(1)}, t = clamp((length(p.xy) - ${u(1)}) / w, 0., 1.);
      p.z -= ${u(0)} * t * t * (3. - 2. * t); return ${f}(p) * shear(abs(${u(0)}) * 6. * t * (1. - t) / w);`,
    box: (b, v) => ({ lo: [b.lo[0], b.lo[1], b.lo[2] + Math.min(0, v.dz)], hi: [b.hi[0], b.hi[1], b.hi[2] + Math.max(0, v.dz)] }),
    distorts: true
  },
  taper: {
    label: 'Taper', group: 'Deform', hint: 'Narrow or widen toward the top',
    params: [num('top', 'Top size', 0.2, 2, 0.01, 0.6, '×')],
    python: (v, b) => `.taper(${v.top}, span=(${span(b, 2).join(', ')}))`,
    uniforms: (v, b) => [v.top, ...span(b, 2)],
    glsl: (f, u) => `float w = ${u(2)} - ${u(1)}, t = (p.z - ${u(1)}) / w, g = (${u(0)} - 1.) / w, s = 1. + (${u(0)} - 1.) * clamp(t, 0., 1.);
      if (t < 0. || t > 1.) g = 0.;
      return ${f}(vec3(p.xy / s, p.z)) * min(1., s) * shear(abs(g) * length(p.xy) / s);`,
    box: (b, v) => { const [lo, hi] = span(b, 2); return warp(b, ([x, y, z]) => { const s = 1 + (v.top - 1) * Math.min(1, Math.max(0, (z - lo) / (hi - lo))); return [x * s, y * s, z]; }); },
    distorts: true
  },
  inflate: {
    label: 'Inflate', group: 'Offset', hint: 'Grow evenly in every direction, or shrink',
    params: [num('r', 'Amount', -1.5, 4, 0.05, 0.5)],
    python: (v) => `.inflate(${v.r})`,
    uniforms: (v) => [v.r],
    glsl: (f, u) => `return ${f}(p) - ${u(0)};`,
    box: (b, v) => grow(b, Math.max(0, v.r)), needsDistance: true
  },
  shell: {
    label: 'Shell', group: 'Offset', hint: 'Keep only a wall centred on the surface',
    params: [num('thickness', 'Thickness', 0.1, 4, 0.05, 0.8)],
    python: (v) => `.shell(${v.thickness})`,
    uniforms: (v) => [v.thickness / 2],
    glsl: (f, u) => `return abs(${f}(p)) - ${u(0)};`,
    box: (b, v) => grow(b, v.thickness / 2), needsDistance: true
  },
  hollow: {
    label: 'Hollow', group: 'Offset', hint: 'Empty the inside, keeping the outer surface',
    params: [num('wall', 'Wall', 0.2, 5, 0.05, 1.2)],
    python: (v) => `.hollow(${v.wall})`,
    uniforms: (v) => [v.wall],
    glsl: (f, u) => `float d = ${f}(p); return max(d, -(d + ${u(0)}));`,
    box: (b) => b, needsDistance: true
  },
  lattice: {
    label: 'Gyroid lattice', group: 'Offset', hint: 'Fill with a light, printable gyroid sheet',
    params: [num('cell', 'Cell', 3, 20, 0.1, 8), num('wall', 'Wall', 0.3, 3, 0.05, 0.8), num('skin', 'Skin', 0, 3, 0.05, 0)],
    python: (v) => `.lattice(cell=${v.cell}, wall=${v.wall}, skin=${v.skin})`,
    uniforms: (v) => [(2 * Math.PI) / v.cell, (v.wall / 2) * (1.5 / Math.sqrt(3)), v.skin],
    glsl: (f, u) => `float d = ${f}(p); vec3 s = sin(${u(0)} * p), c = cos(${u(0)} * p);
      float g = abs(dot(s, c.yzx)) / (1.7320508 * ${u(0)}) - ${u(1)};
      if (${u(2)} > 0.) g = min(g, -(d + ${u(2)}));
      return max(d, g);`,
    box: (b) => b, needsDistance: true, distorts: true
  },
  ripple: {
    label: 'Ripple', group: 'Offset', hint: 'Cover the surface in bumps',
    params: [num('amplitude', 'Height', 0, 2, 0.05, 0.5), num('wavelength', 'Spacing', 2, 20, 0.1, 6)],
    python: (v) => `.ripple(${v.amplitude}, ${v.wavelength})`,
    uniforms: (v) => [v.amplitude, (2 * Math.PI) / v.wavelength],
    glsl: (f, u) => `vec3 s = sin(${u(1)} * p); return (${f}(p) - ${u(0)} * s.x * s.y * s.z) / (1. + ${u(0)} * ${u(1)});`,
    box: (b, v) => grow(b, v.amplitude), needsDistance: true, distorts: true
  },
  cut: {
    label: 'Cut', group: 'Cut and fold', hint: 'Slice flat and keep one side',
    params: [pick('axis', 'Across', AXES, 'z'), num('at', 'Position', -60, 90, 0.1, 10), pick('keep', 'Keep', ['above', 'below'])],
    python: (v) => `.cut("${v.axis}", ${v.at}, keep="${v.keep}")`,
    uniforms: (v) => [AXES.indexOf(v.axis), v.at, v.keep === 'above' ? 1 : -1],
    glsl: (f, u) => `return max(${f}(p), ${u(2)} * (${u(1)} - p[int(${u(0)})]));`,
    box: (b, v) => {
      const a = AXES.indexOf(v.axis), out: Box = { lo: [...b.lo], hi: [...b.hi] };
      out[v.keep === 'above' ? 'lo' : 'hi'][a] = Math.min(b.hi[a], Math.max(b.lo[a], v.at));
      return out;
    }
  },
  sweep: {
    label: 'Sweep', group: 'Cut and fold', hint: 'Drag the shape along a path and keep everything it passes through',
    params: [
      num('x', 'End forward', 5, 80, 0.5, 40), num('y', 'End side', -60, 60, 0.5, 0), num('z', 'End up', -60, 60, 0.5, 15),
      num('vx', 'Via forward', -60, 60, 0.5, 20), num('vy', 'Via side', -60, 60, 0.5, 10), num('vz', 'Via up', -60, 60, 0.5, 0)
    ],
    python: (v) => `.sweep([${route(v).map(tuple).join(', ')}])`,
    path: route,
    uniforms: (v) => [path(route(v)).length],
    // Copies stand closer together where the surface is close, then the best one is nudged into place.
    glsl: (f, u, row) => `vec3 X; float L = ${u(0)}, best = 1e9, at = 0., s = 0., d;
      for (int i = 0; i < 64; i++) {
        d = ${f}(p - spot(${row}, s / L)); if (d < best) { best = d; at = s; }
        if (s >= L) break;
        s = min(L, s + max(max(d - best, abs(d) * .5), L / 60.));
      }
      float w = max(L / 60., abs(best) * .5);
      for (int i = 0; i < 5; i++) {
        w *= .5; float m = at;
        for (float q = -1.; q < 2.; q += 2.) { float r = clamp(m + q * w, 0., L); d = ${f}(p - spot(${row}, r / L)); if (d < best) { best = d; at = r; } }
      }
      return best;`,
    box: (b, v) => {
      const c = path(route(v)).position, out: Box = { lo: [...b.lo], hi: [...b.hi] };
      for (let a = 0; a < 3; a++) { const x = c.map((q) => q[a]); out.lo[a] += Math.min(...x); out.hi[a] += Math.max(...x); }
      return out;
    }
  },
  elongate: {
    label: 'Elongate', group: 'Cut and fold', hint: 'Insert straight length in the middle, leaving the ends alone',
    params: [num('x', 'Length', 0, 80, 0.5, 20), num('y', 'Width', 0, 40, 0.5, 0), num('z', 'Height', 0, 40, 0.5, 0)],
    python: (v, b) => `.elongate(${AXES.filter((k) => v[k]).map((k) => `${k}=${v[k]}, `).join('')}center=(${center(b).join(', ')}))`,
    uniforms: (v, b) => [v.x / 2, v.y / 2, v.z / 2, ...center(b)],
    glsl: (f, u) => `vec3 h = vec3(${u(0)}, ${u(1)}, ${u(2)}); return ${f}(p - clamp(p - vec3(${u(3)}, ${u(4)}, ${u(5)}), -h, h));`,
    box: (b, v) => ({ lo: [b.lo[0] - v.x / 2, b.lo[1] - v.y / 2, b.lo[2] - v.z / 2], hi: [b.hi[0] + v.x / 2, b.hi[1] + v.y / 2, b.hi[2] + v.z / 2] })
  },
  symmetrize: {
    label: 'Mirror half', group: 'Cut and fold', hint: 'Keep one half and reflect it onto the other',
    params: [pick('axis', 'Across', AXES, 'x'), num('at', 'Position', -60, 90, 0.1, 0), pick('keep', 'Keep', ['above', 'below'])],
    python: (v) => `.symmetrize("${v.axis}", ${v.at}, keep="${v.keep}")`,
    uniforms: (v) => [AXES.indexOf(v.axis), v.at, v.keep === 'above' ? 1 : -1],
    glsl: (f, u) => `int a = int(${u(0)}); p[a] = ${u(1)} + ${u(2)} * abs(p[a] - ${u(1)}); return ${f}(p);`,
    box: (b, v) => {
      const a = AXES.indexOf(v.axis), out: Box = { lo: [...b.lo], hi: [...b.hi] };
      const reach = Math.max(0, v.keep === 'above' ? b.hi[a] - v.at : v.at - b.lo[a]);
      out.lo[a] = v.at - reach; out.hi[a] = v.at + reach;
      return out;
    }
  },
  rotate: {
    label: 'Rotate', group: 'Place', hint: 'Turn about an axis through the origin',
    params: [pick('axis', 'About', AXES, 'z'), num('degrees', 'Angle', -180, 180, 1, 45, '°')],
    python: (v) => `.rotate("${v.axis}", ${v.degrees})`,
    uniforms: (v) => [AXES.indexOf(v.axis), rad(v.degrees)],
    glsl: (f, u) => `float t = -${u(1)}; if (${u(0)} == 0.) p.yz = turn(p.yz, t); else if (${u(0)} == 1.) p.zx = turn(p.zx, t); else p.xy = turn(p.xy, t); return ${f}(p);`,
    box: (b, v) => {
      const a = AXES.indexOf(v.axis), i = (a + 1) % 3, j = (a + 2) % 3, c = Math.cos(rad(v.degrees)), s = Math.sin(rad(v.degrees));
      return warp(b, (p) => { const q: Vec3 = [...p]; q[i] = c * p[i] - s * p[j]; q[j] = s * p[i] + c * p[j]; return q; });
    }
  },
  translate: {
    label: 'Move', group: 'Place', hint: 'Shift, which changes the centre of a later twist or dish',
    params: [num('x', 'x', -60, 60, 0.5, 10), num('y', 'y', -60, 60, 0.5, 0), num('z', 'z', -60, 60, 0.5, 0)],
    python: (v) => `.translate(${named(v, AXES, 0)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `return ${f}(p - vec3(${u(0)}, ${u(1)}, ${u(2)}));`,
    box: (b, v) => ({ lo: [b.lo[0] + v.x, b.lo[1] + v.y, b.lo[2] + v.z], hi: [b.hi[0] + v.x, b.hi[1] + v.y, b.hi[2] + v.z] })
  }
};

/** The options of benchy() in Python. The names are used in the data file and the URL. */
export const MODELS = {
  original: { text: true, filled: false }, no_text: { text: false, filled: false },
  filled: { text: true, filled: true }, filled_no_text: { text: false, filled: true }
};
export type Model = keyof typeof MODELS;
export const modelWith = (text: boolean, filled: boolean) =>
  (Object.keys(MODELS) as Model[]).find((m) => MODELS[m].text === text && MODELS[m].filled === filled)!;
export const start = (model: Model) =>
  `benchy(${[!MODELS[model].text && 'text=False', MODELS[model].filled && 'filled=True'].filter(Boolean).join(', ')})`;

export const GROUPS = ['Deform', 'Offset', 'Cut and fold', 'Place'] as const;
export const MAX_OPS = 12;

export const create = (id: string, values: Values = {}, unit = 1): Op =>
  ({ id, on: true, values: { ...Object.fromEntries(params(id, unit).map((p) => [p.key, p.value])), ...values } });

/** The bounding box in front of every operation, then the final one. Switched-off operations change nothing. */
export function boxes(base: Box, ops: Op[]): Box[] {
  const out = [base];
  for (const op of ops) out.push(op.on ? OPS[op.id].box(out.at(-1)!, op.values) : out.at(-1)!);
  return out;
}

export function lines(base: Box, ops: Op[]): string[] {
  const b = boxes(base, ops);
  return ops.map((op, i) => OPS[op.id].python(op.values, b[i]));
}

/** The first line of the program: one of the boats, or a file of one's own. */
export const source = (model: Model, file?: string) => (file === undefined ? start(model) : `load(${JSON.stringify(file)})`);
export const stem = (file?: string) => (file === undefined ? 'benchy' : `${file.replace(/\.stl$/i, '')}-sdf`);

export function python(base: Box, ops: Op[], model: Model = 'original', file?: string): string {
  const body = lines(base, ops).map((l, i) => (ops[i].on ? `    ${l}` : `    # ${l}`));
  return [`from benchysdf import ${file === undefined ? 'benchy' : 'load'}`, '', 'shape = (', `    ${source(model, file)}`, ...body, ')', `shape.save(${JSON.stringify(stem(file) + '.3mf')})`, ''].join('\n');
}

/** Operations whose preview is only approximate because they measure distance in an already warped shape. */
export function approximate(ops: Op[]): boolean[] {
  let dirty = false;
  return ops.map((op) => {
    if (!op.on) return false;
    const def = OPS[op.id], hit = !!def.needsDistance && dirty;
    if (def.needsDistance) dirty = false;
    if (def.distorts) dirty = true;
    return hit;
  });
}
