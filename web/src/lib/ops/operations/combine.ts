/** Operations that join a second shape. */
import { type Box, type OpDef, type Vec3 } from '../types';
import { center, grow, num, op, r2 } from '../util';

export const blend = num('smooth', 'Soft seam', 0, 20, 0.1, 0);
export const join = (
  label: string, hint: string, joins: OpDef['joins'], sign: [string, string, string], box: (b: Box, v: { smooth: number }, other: Box) => Box
): OpDef => op({
  label, group: 'Combine', hint, params: [blend], joins,
  python: (v) => (v.smooth ? `smooth=${v.smooth},` : ''),
  uniforms: (v) => [v.smooth],
  glsl: (f, u, _, g) => `float a = ${f}(p), b = ${sign[0]}${g}(p), k = ${u(0)}; return ${sign[1]}(a, b) ${sign[2]} soft(a, b, k);`,
  box, needsDistance: (v) => v.smooth > 0
});

export const COMBINE = {
  union: join('Add a shape', 'Merge with a second shape', { id: 'sphere', at: (b) => { const c = center(b); return [c[0], c[1], r2(b.hi[2])]; } }, ['', 'min', '-'],
    (b, v, o) => grow({ lo: b.lo.map((x, i) => Math.min(x, o.lo[i])) as Vec3, hi: b.hi.map((x, i) => Math.max(x, o.hi[i])) as Vec3 }, v.smooth / 4)),
  subtract: { ...join('Subtract a shape', 'Take a second shape away', { id: 'cylinder', at: center }, ['-', 'max', '+'], (b) => b), removes: true },
  intersect: { ...join('Keep the overlap', 'Keep only what both shapes share', { id: 'box', at: center }, ['', 'max', '+'], (b, _, o) => {
    const lo = b.lo.map((x, i) => Math.max(x, o.lo[i])) as Vec3;
    return { lo, hi: b.hi.map((x, i) => Math.max(lo[i], Math.min(x, o.hi[i]))) as Vec3 };
  }), removes: true },
} satisfies Record<string, OpDef>;
