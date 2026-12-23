/** Operations that move the surface: stretch, twist, bend and the like. */
import { type Box, type OpDef, type Vec3 } from '../types';
import { AXES, center, named, num, op, pick, rad, smooth, span, stations, tuple } from '../util';
import { cellKey, rand } from '../hash';
import { carry, folds, path, pinned } from '../../path';

/** How far a place sinks, as a part of the height (sink() in warps.py, and in the GLSL). */
function sink(x: number, y: number, amount: number, uneven: number, seed: number, height: number): number {
  const k = (2 * Math.PI) / (height / 2);
  let n = 0;
  for (let i = 0; i < 3; i++) {
    const key = cellKey([i, 0, 0], seed), a = Math.PI * rand(key, 1), ph = Math.PI * rand(key, 2);
    n += Math.sin(k * (Math.cos(a) * x + Math.sin(a) * y) + ph);
  }
  return Math.min(0.45, Math.max(0, amount * (1 + (uneven * n) / 3)));
}

export const DEFORM = {
  stretch: op({
    label: 'Stretch', group: 'Deform', hint: 'Scale each direction on its own',
    params: [num('x', 'Length', 0.4, 2.5, 0.01, 1, '×'), num('y', 'Width', 0.4, 2.5, 0.01, 1, '×'), num('z', 'Height', 0.4, 2.5, 0.01, 1.4, '×')],
    python: (v) => `.stretch(${named(v, AXES, 1)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `vec3 s = vec3(${u(0)}, ${u(1)}, ${u(2)}); return ${f}(p / s) * min(s.x, min(s.y, s.z));`,
    map: (v) => ([x, y, z]) => [x * v.x, y * v.y, z * v.z],
    box: (b, v) => ({ lo: [b.lo[0] * v.x, b.lo[1] * v.y, b.lo[2] * v.z], hi: [b.hi[0] * v.x, b.hi[1] * v.y, b.hi[2] * v.z] }),
    distorts: true
  }),
  twist: op({
    label: 'Twist', group: 'Deform', hint: 'Turn more with height',
    params: [num('rate', 'Rate', -4, 4, 0.05, 1.5, '°/mm')],
    python: (v) => `.twist(${v.rate})`,
    uniforms: (v) => [rad(v.rate)],
    glsl: (f, u) => `float k = shear(abs(${u(0)}) * length(p.xy)); p.xy = turn(p.xy, -${u(0)} * p.z); return ${f}(p) * k;`,
    map: (v) => ([x, y, z]) => { const t = rad(v.rate) * z, c = Math.cos(t), s = Math.sin(t); return [c * x - s * y, s * x + c * y, z]; },
    distorts: true
  }),
  bend: op({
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
  }),
  wave: op({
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
  }),
  follow: op({
    label: 'Follow a path', group: 'Deform', hint: 'Curve the length along a path, set at three points from back to front',
    // Each point holds its third of the length (pinned, as follow() does), so moving one stretches only the parts beside it.
    params: [
      num('y1', 'Side, 1/3', -40, 40, 0.5, 3), num('y2', 'Side, 2/3', -40, 40, 0.5, 10), num('y3', 'Side, end', -40, 40, 0.5, 22),
      num('z1', 'Up, 1/3', -40, 40, 0.5, 0), num('z2', 'Up, 2/3', -40, 40, 0.5, 2), num('z3', 'Up, end', -40, 40, 0.5, 6)
    ],
    python: (v, b) => `.follow([${stations(v, b).map(tuple).join(', ')}], span=(${span(b, 0).join(', ')}))`,
    path: stations,
    warn: (v, b) => folds(path(stations(v, b)), [b.lo[1], b.hi[1]], [b.lo[2], b.hi[2]]) ? 'This bend is tighter than the shape is wide, so it folds into itself on the inside.' : undefined,
    uniforms: (v, b) => {
      const { length: L, knots: k } = path(stations(v, b)), a = k.map((s) => s / L);
      // Path per span, in the piece stretched least: distances shrink by at most that.
      const least = Math.min(...a.slice(1).map((x, i) => x - a[i])) * 3 * L / (span(b, 0)[1] - span(b, 0)[0]);
      return [...span(b, 0), L, a[1], a[2], least];
    },
    // A point can belong to several spots on the path, one wherever the line to it is square to the path.
    // Each shows as a sign change between stations, is found by false position, and counts.
    glsl: (f, u, row) => `vec3 X, T, U; const float N = 24.; float L = ${u(2)}, w = ${u(1)} - ${u(0)}, best = 1e9, prev = 0.;
      for (float i = 0.; i <= N + 1.; i++) {
        int node = int(min(i, N) * float(NODES - 1) / N); float t = float(node) / float(NODES - 1), g = ahead(${row}, node, p);
        float was = prev; prev = g; bool first = i == 0., last = i > N;
        if (first ? g > 0. : last ? was <= 0. : was * g > 0. || was == 0.) continue;
        along(${row}, t, X, T, U);
        if (!first && !last) {
          float a = float(int((i - 1.) * float(NODES - 1) / N)) / float(NODES - 1), b = t, ga = was, gb = g;
          for (int k = 0; k < 8; k++) {
            t = mix(a, b, ga / (ga - gb)); along(${row}, t, X, T, U); float m = dot(p - X, T);
            if (abs(m) < 1e-4) break;
            if (m * ga > 0.) { a = t; ga = m; gb *= .5; } else { b = t; gb = m; ga *= .5; }
          }
        }
        float e = 1. / 64., t0 = max(0., t - e), t1 = min(1., t + e);
        vec3 o = p - X, bend = (normalize(look(${row} * 3 + 1, t1)) - normalize(look(${row} * 3 + 1, t0))) / ((t1 - t0) * L);
        float beyond = first || last ? dot(o, T) : 0., tight = first || last ? 1. : abs(1. - dot(bend, o));
        float a1 = ${u(3)}, a2 = ${u(4)}, part = t < a1 ? t / a1 : t < a2 ? 1. + (t - a1) / (a2 - a1) : 2. + (t - a2) / (1. - a2);
        part += beyond / L / (first ? a1 : 1. - a2);
        float d = ${f}(vec3(${u(0)} + part / 3. * w, dot(o, cross(U, T)), dot(o, U)));
        best = min(best, d * clamp(${u(5)} * tight, .05, 1.));
      }
      return best;`,
    map: (v, b) => {
      const [lo, hi] = span(b, 0), c = path(stations(v, b));
      return ([x, y, z]) => carry(c, pinned(c, (x - lo) / (hi - lo)), y, z);
    },
    distorts: true
  }),
  bend_linear: op({
    label: 'Lean', group: 'Deform', hint: 'Shift the top sideways, easing in from the base',
    params: [num('x', 'Forward', -40, 40, 0.5, 12), num('y', 'Sideways', -40, 40, 0.5, 0)],
    python: (v, b) => `.bend_linear(x=${v.x}, y=${v.y}, span=(${span(b, 2).join(', ')}))`,
    uniforms: (v, b) => [v.x, v.y, ...span(b, 2)],
    glsl: (f, u) => `vec2 o = vec2(${u(0)}, ${u(1)}); float w = ${u(3)} - ${u(2)}, t = clamp((p.z - ${u(2)}) / w, 0., 1.);
      p.xy -= o * t * t * (3. - 2. * t); return ${f}(p) * shear(length(o) * 6. * t * (1. - t) / w);`,
    map: (v, b) => { const [lo, hi] = span(b, 2); return ([x, y, z]) => { const t = smooth((z - lo) / (hi - lo)); return [x + v.x * t, y + v.y * t, z]; }; },
    distorts: true
  }),
  bend_radial: op({
    label: 'Dish', group: 'Deform', hint: 'Lift or drop with distance from the centre',
    params: [num('dz', 'Lift', -30, 30, 0.5, 10), num('r0', 'Starts at', 0, 30, 0.5, 5), num('r1', 'Complete at', 31, 60, 0.5, 32)],
    python: (v) => `.bend_radial(${v.dz}, r0=${v.r0}, r1=${v.r1})`,
    uniforms: (v) => [v.dz, v.r0, v.r1],
    glsl: (f, u) => `float w = ${u(2)} - ${u(1)}, t = clamp((length(p.xy) - ${u(1)}) / w, 0., 1.);
      p.z -= ${u(0)} * t * t * (3. - 2. * t); return ${f}(p) * shear(abs(${u(0)}) * 6. * t * (1. - t) / w);`,
    map: (v) => ([x, y, z]) => [x, y, z + v.dz * smooth((Math.hypot(x, y) - v.r0) / (v.r1 - v.r0))],
    box: (b, v) => ({ lo: [b.lo[0], b.lo[1], b.lo[2] + Math.min(0, v.dz)], hi: [b.hi[0], b.hi[1], b.hi[2] + Math.max(0, v.dz)] }),
    distorts: true
  }),
  melt: op({
    label: 'Melt', group: 'Deform', hint: 'Sink the top and spread the base, unevenly',
    params: [num('amount', 'Sink', 0, 0.45, 0.01, 0.3, '×'), num('spread', 'Spread', 0, 1.5, 0.01, 0.4, '×'), num('uneven', 'Uneven', 0, 1, 0.01, 0.5, '×'), num('seed', 'Seed', 0, 99, 1, 0, '')],
    python: (v, b) => `.melt(${v.amount}, ${v.spread}, ${v.uneven}${v.seed ? `, seed=${v.seed}` : ''}, span=(${span(b, 2).join(', ')}), center=(${center(b).slice(0, 2).join(', ')}))`,
    uniforms: (v, b) => [v.amount, v.spread, v.uneven, v.seed, ...span(b, 2), ...center(b).slice(0, 2)],
    // Back through the melt in closed form; distances shrink by at most the norm of that map's Jacobian, bounded by
    // the root of its largest row and column sums.
    glsl: (f, u) => `vec4 a = vec4(${u(0)}, ${u(1)}, ${u(2)}, ${u(3)}), b = vec4(${u(4)}, ${u(5)}, ${u(6)}, ${u(7)});
      vec3 q = unmelt(p, a, b); const float h = .01;
      mat3 J = mat3(unmelt(p + vec3(h, 0, 0), a, b) - q, unmelt(p + vec3(0, h, 0), a, b) - q, unmelt(p + vec3(0, 0, h), a, b) - q) / h;
      vec3 rows = abs(J[0]) + abs(J[1]) + abs(J[2]), cols = vec3(dot(abs(J[0]), vec3(1)), dot(abs(J[1]), vec3(1)), dot(abs(J[2]), vec3(1)));
      return ${f}(q) / max(1., sqrt(max(rows.x, max(rows.y, rows.z)) * max(cols.x, max(cols.y, cols.z))));`,
    map: (v, b) => {
      const [lo, hi] = span(b, 2), [cx, cy] = center(b), H = hi - lo;
      return ([x, y, z]) => {
        const t = (z - lo) / H, w = Math.min(1, Math.max(0, t)), s = 1 + v.spread * (1 - w) ** 3, X = cx + (x - cx) * s, Y = cy + (y - cy) * s;
        const k = sink(X, Y, v.amount, v.uneven, v.seed, H);
        return [X, Y, lo + (w - k * w * w + (1 - 2 * k) * Math.max(t - 1, 0) + Math.min(t, 0)) * H];
      };
    },
    distorts: true
  }),
  taper: op({
    label: 'Taper', group: 'Deform', hint: 'Narrow or widen toward the top',
    params: [num('top', 'Top size', 0.2, 2, 0.01, 0.6, '×')],
    python: (v, b) => `.taper(${v.top}, span=(${span(b, 2).join(', ')}))`,
    uniforms: (v, b) => [v.top, ...span(b, 2)],
    glsl: (f, u) => `float w = ${u(2)} - ${u(1)}, t = (p.z - ${u(1)}) / w, g = (${u(0)} - 1.) / w, s = 1. + (${u(0)} - 1.) * clamp(t, 0., 1.);
      if (t < 0. || t > 1.) g = 0.;
      return ${f}(vec3(p.xy / s, p.z)) * min(1., s) * shear(abs(g) * length(p.xy) / s);`,
    map: (v, b) => { const [lo, hi] = span(b, 2); return ([x, y, z]) => { const s = 1 + (v.top - 1) * Math.min(1, Math.max(0, (z - lo) / (hi - lo))); return [x * s, y * s, z]; }; },
    distorts: true
  })
} satisfies Record<string, OpDef>;
