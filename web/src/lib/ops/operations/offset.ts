/** Operations that grow, shrink or hollow the shape. */
import { type OpDef } from '../types';
import { grow, num, op, pick } from '../util';

export const OFFSET = {
  inflate: op({
    label: 'Inflate', group: 'Offset', hint: 'Grow evenly in every direction, or shrink',
    params: [num('r', 'Amount', -1.5, 4, 0.05, 0.5)],
    python: (v) => `.inflate(${v.r})`,
    uniforms: (v) => [v.r],
    glsl: (f, u) => `return ${f}(p) - ${u(0)};`,
    box: (b, v) => grow(b, Math.max(0, v.r)), needsDistance: true
  }),
  shell: op({
    label: 'Shell', group: 'Offset', hint: 'Keep only a wall centred on the surface',
    params: [num('thickness', 'Thickness', 0.1, 4, 0.05, 0.8)],
    python: (v) => `.shell(${v.thickness})`,
    uniforms: (v) => [v.thickness / 2],
    glsl: (f, u) => `return abs(${f}(p)) - ${u(0)};`,
    box: (b, v) => grow(b, v.thickness / 2), needsDistance: true
  }),
  hollow: op({
    label: 'Hollow', group: 'Offset', hint: 'Empty the inside, keeping the outer surface',
    params: [num('wall', 'Wall', 0.2, 5, 0.05, 1.2)],
    python: (v) => `.hollow(${v.wall})`,
    uniforms: (v) => [v.wall],
    glsl: (f, u) => `float d = ${f}(p); return max(d, -(d + ${u(0)}));`,
    box: (b) => b, needsDistance: true
  }),
  lattice: op({
    label: 'Lattice', group: 'Offset', hint: 'Fill with a light, printable gyroid sheet or rods',
    params: [
      pick('kind', 'Kind', ['gyroid', 'fcc'], 'gyroid', { gyroid: 'Gyroid sheet', fcc: 'Face-centred rods' }),
      num('cell', 'Cell', 3, 20, 0.1, 8), num('wall', 'Wall', 0.3, 3, 0.05, 0.8), num('skin', 'Skin', 0, 3, 0.05, 0),
      { ...num('smooth', 'Round joints', 0, 3, 0.05, 0), when: (v) => v.kind === 'fcc' || !!v.skin }
    ],
    python: (v) => `.lattice(cell=${v.cell}, wall=${v.wall}, skin=${v.skin}${v.kind === 'gyroid' ? '' : `, kind="${v.kind}"`}${v.smooth ? `, smooth=${v.smooth}` : ''})`,
    uniforms: (v) => [(2 * Math.PI) / v.cell, (v.wall / 2) * (1.5 / Math.sqrt(3)), v.skin, v.kind === 'fcc' ? 1 : 0, v.cell, v.wall / 2, v.smooth],
    glsl: (f, u) => `float d = ${f}(p), g;
      if (${u(3)} > .5) g = fcc(p, ${u(4)}, ${u(5)}, ${u(6)});
      else { vec3 s = sin(${u(0)} * p), c = cos(${u(0)} * p); g = abs(dot(s, c.yzx)) / (1.7320508 * ${u(0)}) - ${u(1)}; }
      if (${u(2)} > 0.) { float w = -(d + ${u(2)}); g = min(g, w) - soft(g, w, ${u(6)}); }
      return max(d, g);`,
    box: (b) => b, needsDistance: true, distorts: true
  }),
  ripple: op({
    label: 'Ripple', group: 'Offset', hint: 'Cover the surface in bumps',
    params: [num('amplitude', 'Height', 0, 2, 0.05, 0.5), num('wavelength', 'Spacing', 2, 20, 0.1, 6)],
    python: (v) => `.ripple(${v.amplitude}, ${v.wavelength})`,
    uniforms: (v) => [v.amplitude, (2 * Math.PI) / v.wavelength],
    glsl: (f, u) => `vec3 s = sin(${u(1)} * p); return (${f}(p) - ${u(0)} * s.x * s.y * s.z) / (1. + ${u(0)} * ${u(1)});`,
    box: (b, v) => grow(b, v.amplitude), needsDistance: true, distorts: true
  })
} satisfies Record<string, OpDef>;
