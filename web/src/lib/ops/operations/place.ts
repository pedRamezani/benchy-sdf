/** Operations that move or turn the shape as a whole. */
import { type OpDef, type Vec3 } from '../types';
import { AXES, named, num, op, pick, rad } from '../util';

export const PLACE = {
  rotate: op({
    label: 'Rotate', group: 'Place', hint: 'Turn about an axis through the origin',
    params: [pick('axis', 'About', AXES, 'z'), num('degrees', 'Angle', -180, 180, 1, 45, '°')],
    python: (v) => `.rotate("${v.axis}", ${v.degrees})`,
    uniforms: (v) => [AXES.indexOf(v.axis), rad(v.degrees)],
    glsl: (f, u) => `float t = -${u(1)}; if (${u(0)} == 0.) p.yz = turn(p.yz, t); else if (${u(0)} == 1.) p.zx = turn(p.zx, t); else p.xy = turn(p.xy, t); return ${f}(p);`,
    map: (v) => {
      const a = AXES.indexOf(v.axis), i = (a + 1) % 3, j = (a + 2) % 3, c = Math.cos(rad(v.degrees)), s = Math.sin(rad(v.degrees));
      return (p) => { const q: Vec3 = [...p]; q[i] = c * p[i] - s * p[j]; q[j] = s * p[i] + c * p[j]; return q; };
    }
  }),
  translate: op({
    label: 'Move', group: 'Place', hint: 'Shift, which changes the centre of a later twist or dish',
    params: [num('x', 'x', -120, 120, 0.5, 10), num('y', 'y', -120, 120, 0.5, 0), num('z', 'z', -120, 120, 0.5, 0)],
    python: (v) => `.translate(${named(v, AXES, 0)})`,
    uniforms: (v) => [v.x, v.y, v.z],
    glsl: (f, u) => `return ${f}(p - vec3(${u(0)}, ${u(1)}, ${u(2)}));`,
    map: (v) => ([x, y, z]) => [x + v.x, y + v.y, z + v.z],
    box: (b, v) => ({ lo: [b.lo[0] + v.x, b.lo[1] + v.y, b.lo[2] + v.z], hi: [b.hi[0] + v.x, b.hi[1] + v.y, b.hi[2] + v.z] })
  })
} satisfies Record<string, OpDef>;
