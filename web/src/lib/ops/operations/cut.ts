/** Operations that cut, sweep, elongate or mirror the shape. */
import { type Box, type OpDef } from '../types';
import { AXES, center, num, pick, route, tuple } from '../util';
import { path } from '../../path';

export const CUT: Record<string, OpDef> = {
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
  }
};
