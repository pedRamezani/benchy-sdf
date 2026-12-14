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
/** Where a shape starts: the measured model ("model") or one of SHAPES. */
export interface Source { id: string; values: Values }
/** A source and what happens to it. Operations that join two shapes carry the second one, itself a pipe. */
export interface Pipe { source: Source; ops: Op[] }
export interface Op { id: string; on: boolean; values: Values; other?: Pipe }

interface OpDef {
  label: string;
  group: 'Combine' | 'Deform' | 'Offset' | 'Cut and fold' | 'Place';
  hint: string;
  params: Param[];
  python: (v: any, box: Box) => string;
  /** Up to 8 numbers the GLSL reads as u(0) to u(7). */
  uniforms: (v: any, box: Box) => number[];
  /** Function body taking `vec3 p`, returning a distance. `f` evaluates the shape before this operation, `g` the second one. */
  glsl: (f: string, u: (i: number) => string, row: number, g: string) => string;
  /** Points of a curve the GLSL can look up with along(row, t, ...). */
  path?: (v: any, box: Box) => Vec3[];
  /** Where a point of the shape goes, for operations that move it. The box follows from it unless `box` knows a tighter one. */
  map?: (v: any, box: Box) => ((p: Vec3) => Vec3) | undefined;
  box?: (b: Box, v: any, other: Box) => Box;
  /** Something worth saying about these values, if anything. */
  warn?: (v: any, box: Box) => string | undefined;
  /** Reads true distances from its input, so a distorted input has to be corrected first. */
  needsDistance?: boolean | ((v: any) => boolean);
  /** Takes a second shape. The value is where it appears at first, in a part of this box. */
  joins?: { id: string; at: (b: Box) => Vec3 };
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
const controls = (id: string): Param[] => (OPS[id] ?? SHAPES[id])?.params ?? [];
/** The controls of an operation or shape for a model of that size. */
export const params = (id: string, unit = 1): Param[] => controls(id).map((p) => {
  const f = factor(p, unit);
  return f === 1 || !isNumber(p) ? p : { ...p, min: tidy(p.min * f), max: tidy(p.max * f), step: tidy(p.step * f), value: tidy(p.value * f) };
});
const grown = (id: string, values: Values, unit: number): Values =>
  Object.fromEntries(controls(id).map((p) => [p.key, isNumber(p) ? tidy((values[p.key] as number) * factor(p, unit)) : values[p.key]]));
/** A pipe meant for the boat, resized. */
export const resize = ({ source, ops }: Pipe, unit: number): Pipe => ({
  source: { ...source, values: grown(source.id, source.values, unit) },
  ops: ops.map((op) => ({ ...op, values: grown(op.id, op.values, unit), ...(op.other && { other: resize(op.other, unit) }) }))
});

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

const blend = num('smooth', 'Soft seam', 0, 20, 0.1, 0);
const join = (label: string, hint: string, joins: OpDef['joins'], sign: [string, string, string], box: NonNullable<OpDef['box']>): OpDef => ({
  label, group: 'Combine', hint, params: [blend], joins,
  python: (v) => (v.smooth ? `smooth=${v.smooth},` : ''),
  uniforms: (v) => [v.smooth],
  glsl: (f, u, _, g) => `float a = ${f}(p), b = ${sign[0]}${g}(p), k = ${u(0)}; return ${sign[1]}(a, b) ${sign[2]} soft(a, b, k);`,
  box, needsDistance: (v) => v.smooth > 0
});

export const OPS: Record<string, OpDef> = {
  union: join('Add a shape', 'Merge with a second shape', { id: 'sphere', at: (b) => { const c = center(b); return [c[0], c[1], r2(b.hi[2])]; } }, ['', 'min', '-'],
    (b, v, o) => grow({ lo: b.lo.map((x, i) => Math.min(x, o.lo[i])) as Vec3, hi: b.hi.map((x, i) => Math.max(x, o.hi[i])) as Vec3 }, v.smooth / 4)),
  subtract: join('Subtract a shape', 'Take a second shape away', { id: 'cylinder', at: center }, ['-', 'max', '+'], (b) => b),
  intersect: join('Keep the overlap', 'Keep only what both shapes share', { id: 'box', at: center }, ['', 'max', '+'], (b, _, o) => {
    const lo = b.lo.map((x, i) => Math.max(x, o.lo[i])) as Vec3;
    return { lo, hi: b.hi.map((x, i) => Math.max(lo[i], Math.min(x, o.hi[i]))) as Vec3 };
  }),
  stretch: {
    label: 'Stretch', group: 'Deform', hint: 'Scale each direction on its own',
    params: [num('x', 'Length', 0.4, 2.5, 0.01, 1, '×'), num('y', 'Width', 0.4, 2.5, 0.01, 1, '×'), num('z', 'Height', 0.4, 2.5, 0.01, 1.4, '×')],
    python: (v) => `.stretch(${named(v, AXES, 1)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `vec3 s = vec3(${u(0)}, ${u(1)}, ${u(2)}); return ${f}(p / s) * min(s.x, min(s.y, s.z));`,
    map: (v) => ([x, y, z]) => [x * v.x, y * v.y, z * v.z],
    box: (b, v) => ({ lo: [b.lo[0] * v.x, b.lo[1] * v.y, b.lo[2] * v.z], hi: [b.hi[0] * v.x, b.hi[1] * v.y, b.hi[2] * v.z] }),
    distorts: true
  },
  twist: {
    label: 'Twist', group: 'Deform', hint: 'Turn more with height',
    params: [num('rate', 'Rate', -4, 4, 0.05, 1.5, '°/mm')],
    python: (v) => `.twist(${v.rate})`,
    uniforms: (v) => [rad(v.rate)],
    glsl: (f, u) => `float k = shear(abs(${u(0)}) * length(p.xy)); p.xy = turn(p.xy, -${u(0)} * p.z); return ${f}(p) * k;`,
    map: (v) => ([x, y, z]) => { const t = rad(v.rate) * z, c = Math.cos(t), s = Math.sin(t); return [c * x - s * y, s * x + c * y, z]; },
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
    map: (v, b) => {
      if (!v.degrees) return;
      const [lo, hi] = span(b, 0), m = (lo + hi) / 2, r = (hi - lo) / rad(v.degrees);
      return ([x, y, z]) => { const t = (x - m) / r, q = r - z; return [m + q * Math.sin(t), y, r - q * Math.cos(t)]; };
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
    map: (v) => (p) => { const q: Vec3 = [...p]; q[AXES.indexOf(v.toward)] += v.amplitude * Math.sin((2 * Math.PI * p[AXES.indexOf(v.along)]) / v.wavelength + rad(v.phase)); return q; },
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
    map: (v, b) => {
      const [lo, hi] = span(b, 0), c = path(stations(v, b));
      return ([x, y, z]) => carry(c, ((x - lo) / (hi - lo)) * c.length, y, z);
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
    map: (v, b) => { const [lo, hi] = span(b, 2); return ([x, y, z]) => { const t = smooth((z - lo) / (hi - lo)); return [x + v.x * t, y + v.y * t, z]; }; },
    distorts: true
  },
  bend_radial: {
    label: 'Dish', group: 'Deform', hint: 'Lift or drop with distance from the centre',
    params: [num('dz', 'Lift', -30, 30, 0.5, 10), num('r0', 'Starts at', 0, 30, 0.5, 5), num('r1', 'Complete at', 31, 60, 0.5, 32)],
    python: (v) => `.bend_radial(${v.dz}, r0=${v.r0}, r1=${v.r1})`,
    uniforms: (v) => [v.dz, v.r0, v.r1],
    glsl: (f, u) => `float w = ${u(2)} - ${u(1)}, t = clamp((length(p.xy) - ${u(1)}) / w, 0., 1.);
      p.z -= ${u(0)} * t * t * (3. - 2. * t); return ${f}(p) * shear(abs(${u(0)}) * 6. * t * (1. - t) / w);`,
    map: (v) => ([x, y, z]) => [x, y, z + v.dz * smooth((Math.hypot(x, y) - v.r0) / (v.r1 - v.r0))],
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
    map: (v, b) => { const [lo, hi] = span(b, 2); return ([x, y, z]) => { const s = 1 + (v.top - 1) * Math.min(1, Math.max(0, (z - lo) / (hi - lo))); return [x * s, y * s, z]; }; },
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
    map: (v) => {
      const a = AXES.indexOf(v.axis), i = (a + 1) % 3, j = (a + 2) % 3, c = Math.cos(rad(v.degrees)), s = Math.sin(rad(v.degrees));
      return (p) => { const q: Vec3 = [...p]; q[i] = c * p[i] - s * p[j]; q[j] = s * p[i] + c * p[j]; return q; };
    }
  },
  translate: {
    label: 'Move', group: 'Place', hint: 'Shift, which changes the centre of a later twist or dish',
    params: [num('x', 'x', -60, 60, 0.5, 10), num('y', 'y', -60, 60, 0.5, 0), num('z', 'z', -60, 60, 0.5, 0)],
    python: (v) => `.translate(${named(v, AXES, 0)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `return ${f}(p - vec3(${u(0)}, ${u(1)}, ${u(2)}));`,
    map: (v) => ([x, y, z]) => [x + v.x, y + v.y, z + v.z],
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

/** The part of a shape's controls that says where it is. The defaults stand it on the bed. */
const place = (z: number): Param[] => [num('x', 'Centre x', -60, 60, 0.5, 0), num('y', 'Centre y', -60, 60, 0.5, 0), num('z', 'Centre z', -60, 90, 0.5, z)];
const pointing = pick('axis', 'Points along', AXES, 'z');
const spot = (v: Values) => [v.x, v.y, v.z] as number[];
/** The arguments after the sizes, left out where they are the default. */
const rest = (v: Values) => `${v.axis && v.axis !== 'z' ? `, axis="${v.axis}"` : ''}${spot(v).some(Boolean) ? `, center=(${spot(v).join(', ')})` : ''}`;
const around = (v: Values, radius: number, half: number): Box => {
  const size = AXES.map((a) => (a === v.axis ? half : radius)), c = spot(v);
  return { lo: c.map((x, i) => x - size[i]) as Vec3, hi: c.map((x, i) => x + size[i]) as Vec3 };
};

interface ShapeDef {
  label: string;
  params: Param[];
  python: (v: any) => string;
  uniforms: (v: any) => number[];
  /** Function body taking `vec3 p`, returning the exact distance. */
  glsl: (u: (i: number) => string) => string;
  box: (v: any) => Box;
  /** Values that cannot be drawn as they are, put right. */
  fit?: (v: any) => Values;
}
/** A shape around an axis: up to three sizes, then axis and centre. q.x points away from the axis, q.y along it. */
const turned = (label: string, sizes: Param[], z: number, radius: (v: any) => number, half: (v: any) => number, glsl: ShapeDef['glsl'], name: string, fit?: ShapeDef['fit']): ShapeDef => ({
  label, params: [...sizes, pointing, ...place(z)], fit,
  python: (v) => `${name}(${sizes.map((p) => v[p.key]).join(', ')}${rest(v)})`,
  uniforms: (v) => [AXES.indexOf(v.axis), ...spot(v), ...sizes.map((p) => v[p.key])],
  glsl: (u) => `vec3 w = axial(p - vec3(${u(1)}, ${u(2)}, ${u(3)}), ${u(0)}); vec2 q = vec2(length(w.xy), w.z); ${glsl((i) => u(4 + i))}`,
  box: (v) => around(v, radius(v), half(v))
});

/** Shapes with a formula. Each is also a function in src/benchysdf/shapes.py. */
export const SHAPES: Record<string, ShapeDef> = {
  box: {
    label: 'Box',
    params: [num('dx', 'Length', 1, 120, 0.5, 20), num('dy', 'Width', 1, 120, 0.5, 20), num('dz', 'Height', 1, 120, 0.5, 20), num('rounding', 'Rounding', 0, 20, 0.1, 0), ...place(10)],
    fit: (v) => ({ ...v, rounding: Math.min(v.rounding, v.dx / 2, v.dy / 2, v.dz / 2) }),
    python: (v) => `box((${v.dx}, ${v.dy}, ${v.dz})${v.rounding ? `, rounding=${v.rounding}` : ''}${rest(v)})`,
    uniforms: (v) => [v.dx / 2, v.dy / 2, v.dz / 2, v.rounding, ...spot(v)],
    glsl: (u) => `float r = ${u(3)}; vec3 q = abs(p - vec3(${u(4)}, ${u(5)}, ${u(6)})) - vec3(${u(0)}, ${u(1)}, ${u(2)}) + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r;`,
    box: (v) => { const c = spot(v), h = [v.dx / 2, v.dy / 2, v.dz / 2]; return { lo: c.map((x, i) => x - h[i]) as Vec3, hi: c.map((x, i) => x + h[i]) as Vec3 }; }
  },
  sphere: {
    label: 'Sphere', params: [num('radius', 'Radius', 0.5, 60, 0.5, 10), ...place(10)],
    python: (v) => `sphere(${v.radius}${rest(v)})`,
    uniforms: (v) => [v.radius, ...spot(v)],
    glsl: (u) => `return length(p - vec3(${u(1)}, ${u(2)}, ${u(3)})) - ${u(0)};`,
    box: (v) => around(v, v.radius, v.radius)
  },
  cylinder: turned('Cylinder', [num('radius', 'Radius', 0.5, 60, 0.1, 6), num('height', 'Height', 0.5, 150, 0.5, 60)], 30, (v) => v.radius, (v) => v.height / 2,
    (u) => `return corner(vec2(q.x - ${u(0)}, abs(q.y) - ${u(1)} * .5));`, 'cylinder'),
  capsule: turned('Capsule', [num('radius', 'Radius', 0.5, 40, 0.1, 6), num('height', 'Height', 1, 150, 0.5, 40)], 20, (v) => v.radius, (v) => Math.max(v.height / 2, v.radius),
    (u) => `return length(vec2(q.x, max(abs(q.y) - max(${u(1)} * .5 - ${u(0)}, 0.), 0.))) - ${u(0)};`, 'capsule'),
  cone: turned('Cone', [num('bottom', 'Bottom radius', 0, 60, 0.1, 12), num('top', 'Top radius', 0, 60, 0.1, 0), num('height', 'Height', 0.5, 120, 0.5, 30)], 15, (v) => Math.max(v.bottom, v.top), (v) => v.height / 2,
    (u) => `float h = ${u(2)} * .5; vec2 s = vec2(${u(1)} - ${u(0)}, ${u(2)}), tip = vec2(${u(1)}, h);
      vec2 a = vec2(q.x - min(q.x, q.y < 0. ? ${u(0)} : ${u(1)}), abs(q.y) - h), b = q - tip + s * clamp(dot(tip - q, s) / dot(s, s), 0., 1.);
      return (b.x < 0. && a.y < 0. ? -1. : 1.) * sqrt(min(dot(a, a), dot(b, b)));`, 'cone', (v) => (v.bottom || v.top ? v : { ...v, bottom: v.height / 10 })),
  prism: turned('Prism', [num('sides', 'Sides', 3, 12, 1, 6, ''), num('radius', 'To each side', 0.5, 60, 0.05, 8), num('height', 'Height', 0.5, 150, 0.5, 20)], 10, (v) => v.radius / Math.cos(Math.PI / v.sides), (v) => v.height / 2,
    (u) => `float n = 3.14159265 / ${u(0)}, t = mod((q.x == 0. ? 0. : atan(w.y, w.x)) + n, 2. * n) - n;
      float x = q.x * cos(t) - ${u(1)}, y = max(abs(q.x * sin(t)) - ${u(1)} * tan(n), 0.);
      return corner(vec2(x > 0. ? length(vec2(x, y)) : x, abs(q.y) - ${u(2)} * .5));`, 'prism', (v) => ({ ...v, sides: Math.round(v.sides) })),
  torus: turned('Torus', [num('radius', 'Radius', 1, 80, 0.5, 15), num('tube', 'Tube radius', 0.2, 30, 0.1, 4)], 4, (v) => v.radius + v.tube, (v) => v.tube,
    (u) => `return length(vec2(q.x - ${u(0)}, q.y)) - ${u(1)};`, 'torus', (v) => ({ ...v, tube: Math.min(v.tube, tidy(v.radius * 0.95)) }))
};

export const GROUPS = ['Combine', 'Deform', 'Offset', 'Cut and fold', 'Place'] as const;
/** Operations in one shape, with those of nested ones. Each takes a place among the uniforms, as does each source. */
export const MAX_OPS = 16;
export const MAX_SLOTS = 2 * MAX_OPS + 1;
export const count = (pipe: Pipe): number => pipe.ops.reduce((n, op) => n + 1 + (op.other ? count(op.other) : 0), 0);

const snap = (x: number, step: number) => tidy(Math.round(x / step) * step) || 0;
const defaults = (id: string, unit: number): Values => Object.fromEntries(params(id, unit).map((p) => [p.key, p.value]));
/** A source with its default size, at a place if one is given. */
export const shape = (id: string, values: Values = {}, unit = 1, at?: Vec3): Source => {
  if (!SHAPES[id]) return { id: 'model', values: {} };
  return { id, values: { ...defaults(id, unit), ...(at && Object.fromEntries(['x', 'y', 'z'].map((k, i) => [k, snap(at[i], 0.5 * unit)]))), ...values } };
};
/** An operation with its default values. One that joins gets a fitting second shape, inside `box` if that is given. */
export const create = (id: string, values: Values = {}, unit = 1, other?: Pipe, box?: Box): Op => {
  const { joins } = OPS[id];
  return { id, on: true, values: { ...defaults(id, unit), ...values }, ...(joins && { other: other ?? { source: shape(joins.id, {}, unit, box && joins.at(box)), ops: [] } }) };
};
export const MODEL: Source = { id: 'model', values: {} };

/** One operation in place: its number among the uniforms, the box around the shape before and after it. */
export interface Stage { op: Op; slot: number; before: Box; after: Box; other?: Plan; /** Which inputs (the shape, the second one) are not in mm although this operation reads them so. */ rough: [boolean, boolean] }
export interface Plan { /** With values that fit together. */ source: Source; slot: number; start: Box; stages: Stage[]; box: Box; /** Whether the values are smaller than mm in the end. */ distorted: boolean }

/** Walks a pipe and everything nested in it once. `base` is the box of the measured model. Switched-off operations change nothing. */
export function plan(base: Box, { source: { id, values }, ops }: Pipe, next = { slot: 0 }): Plan {
  const source = { id, values: SHAPES[id]?.fit?.(values) ?? values }, slot = next.slot++, start = source.id === 'model' ? base : SHAPES[source.id].box(source.values);
  let box = start, dirty = false;
  const stages = ops.map((op): Stage => {
    const def = OPS[op.id], slot = next.slot++, before = box, other = op.other && plan(base, op.other, next);
    if (!op.on) return { op, slot, before, after: before, other, rough: [false, false] };
    const needs = typeof def.needsDistance === 'function' ? def.needsDistance(op.values) : !!def.needsDistance;
    const rough: Stage['rough'] = [needs && dirty, needs && !!other?.distorted];
    dirty = !!def.distorts || (!needs && (dirty || !!other?.distorted));
    const map = def.map?.(op.values, before);
    box = def.box ? def.box(before, op.values, other?.box ?? before) : map ? warp(before, map) : before;
    return { op, slot, before, after: box, other, rough };
  });
  return { source, slot, start, stages, box, distorted: dirty };
}

/** The first line of a pipe: one of the boats, a file of one's own, or a shape. */
export const source = ({ id, values }: Source, model: Model, file?: string) =>
  id !== 'model' ? SHAPES[id].python(values) : file === undefined ? start(model) : `load(${JSON.stringify(file)})`;
export const stem = ({ id }: Source, file?: string) => (id !== 'model' ? id : file === undefined ? 'benchy' : `${file.replace(/\.stl$/i, '')}-sdf`);

/** What one operation prints. For one that joins that is the opening line, and `closing` are the lines after the second shape. */
export const head = ({ op, before }: Stage) => (op.other ? `.${op.id}(` : OPS[op.id].python(op.values, before));
export const closing = ({ op, before }: Stage) => [OPS[op.id].python(op.values, before), ')'].filter(Boolean);
/** The last line that is in use, which is where a nested pipe needs its comma: -1 is the source. */
export const comma = (p: Plan) => p.stages.reduce((last, s, i) => (s.op.on ? i : last), -1);

function print(p: Plan, model: Model, file: string | undefined, nested: boolean): string[] {
  const last = nested ? comma(p) : undefined;
  return [source(p.source, model, file) + (last === -1 ? ',' : ''), ...p.stages.flatMap((s, i) => {
    const body = s.other ? [head(s), ...print(s.other, model, file, true).map((l) => `    ${l}`), ...closing(s).map((l) => (l === ')' ? l : `    ${l}`))] : [head(s)];
    if (i === last) body[body.length - 1] += ',';
    return s.op.on ? body : body.map((l) => `# ${l}`);
  })];
}
/** The Python of a pipe, source first. */
export const lines = (base: Box, pipe: Pipe, model: Model = 'original', file?: string) => print(plan(base, pipe), model, file, false);

const names = ({ source, ops }: Pipe, file?: string): string[] =>
  [source.id !== 'model' ? source.id : file === undefined ? 'benchy' : 'load', ...ops.flatMap((op) => (op.other ? names(op.other, file) : []))];
export const imports = (pipe: Pipe, file?: string) => `from benchysdf import ${[...new Set(names(pipe, file))].sort().join(', ')}`;

export function python(base: Box, pipe: Pipe, model: Model = 'original', file?: string): string {
  return [imports(pipe, file), '', 'shape = (', ...lines(base, pipe, model, file).map((l) => `    ${l}`), ')', `shape.save(${JSON.stringify(stem(pipe.source, file) + '.3mf')})`, ''].join('\n');
}
