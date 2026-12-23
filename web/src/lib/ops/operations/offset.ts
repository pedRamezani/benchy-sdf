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
    label: 'Gyroid lattice', group: 'Offset', hint: 'Fill with a light, printable gyroid sheet',
    params: [num('cell', 'Cell', 3, 20, 0.1, 8), num('wall', 'Wall', 0.3, 3, 0.05, 0.8), num('skin', 'Skin', 0, 3, 0.05, 0)],
    python: (v) => `.lattice(cell=${v.cell}, wall=${v.wall}, skin=${v.skin})`,
    uniforms: (v) => [(2 * Math.PI) / v.cell, (v.wall / 2) * (1.5 / Math.sqrt(3)), v.skin],
    glsl: (f, u) => `float d = ${f}(p); vec3 s = sin(${u(0)} * p), c = cos(${u(0)} * p);
      float g = abs(dot(s, c.yzx)) / (1.7320508 * ${u(0)}) - ${u(1)};
      if (${u(2)} > 0.) g = min(g, -(d + ${u(2)}));
      return max(d, g);`,
    box: (b) => b, needsDistance: true, distorts: true
  }),
  ripple: op({
    label: 'Ripple', group: 'Offset', hint: 'Cover the surface in bumps',
    params: [
      pick('pattern', 'Pattern', ['bumps', 'knit'] as const, 'bumps', { bumps: 'Bumps', knit: 'Knitted stitches' }),
      num('amplitude', 'Height', 0, 2, 0.05, 0.5), num('wavelength', 'Spacing', 1, 20, 0.1, 6)
    ],
    python: (v) => `.ripple(${v.amplitude}, ${v.wavelength}${v.pattern === 'bumps' ? '' : `, pattern="${v.pattern}"`})`,
    uniforms: (v) => {
      const knit = v.pattern === 'knit';
      return [v.amplitude, (2 * Math.PI) / v.wavelength, knit ? 1 : 0, v.wavelength, v.amplitude * (knit ? (20 + 4 * Math.sqrt(3)) / v.wavelength : (2 * Math.PI) / v.wavelength)];
    },
    // Knit: the stitches drawn in each axis plane, weighted by how squarely the surface faces it, from a gradient
    // over half a stitch kept inside the unit ball (as ripple() in Python). Both stay within the height of the surface.
    glsl: (f, u) => `float a = ${u(0)}, w = ${u(3)}, d = ${f}(p), h;
      if (${u(2)} == 0.) { vec3 s = sin(${u(1)} * p); h = a * s.x * s.y * s.z; }
      else {
        float e = w / 2.; vec2 m = vec2(1, -1);
        vec3 g = (m.xyy * ${f}(p + e * m.xyy) + m.yyx * ${f}(p + e * m.yyx) + m.yxy * ${f}(p + e * m.yxy) + m.xxx * ${f}(p + e * m.xxx)) / (4. * e);
        vec3 n = g / max(length(g), 1.); n *= n;
        h = a * (n.x * stitch(p.yz, w) + n.y * stitch(p.xz, w) + n.z * stitch(p.yx, w));
      }
      return clamp((d - h) / (1. + ${u(4)}), d - a, d + a);`,
    box: (b, v) => grow(b, v.amplitude), needsDistance: true, distorts: true
  })
} satisfies Record<string, OpDef>;
