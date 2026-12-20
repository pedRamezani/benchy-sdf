/** Shapes with a formula, the alternative to the boat as a start. */
import { type Box, type NumberParam, type ShapeDef, type Values, type ValuesOf, type Vec3 } from './types';
import { AXES, type Axis, num, pick, shape, tidy } from './util';

export const pointing = pick('axis', 'Points along', AXES, 'z');
export const about = (half: number[]): Box => ({ lo: half.map((x) => -x) as Vec3, hi: half as Vec3 });
/** A shape around an axis: up to three sizes, then the axis. q.x points away from the axis, q.y along it. */
export const turned = <const S extends readonly NumberParam[]>(
  label: string, sizes: S, radius: (v: ValuesOf<S>) => number, half: (v: ValuesOf<S>) => number, glsl: ShapeDef['glsl'], name: string,
  fit?: (v: ValuesOf<S>) => ValuesOf<S>
): ShapeDef => {
  const def: ShapeDef<ValuesOf<S> & Values & { axis: Axis }> = {
    label, params: [...sizes, pointing], ...(fit && { fit }),
    python: (v) => `${name}(${sizes.map((p) => v[p.key]).join(', ')}${v.axis === 'z' ? '' : `, axis="${v.axis}"`})`,
    uniforms: (v) => [AXES.indexOf(v.axis), ...sizes.map((p) => Number(v[p.key]))],
    glsl: (u) => `vec3 w = axial(p, ${u(0)}); vec2 q = vec2(length(w.xy), w.z); ${glsl((i) => u(1 + i))}`,
    box: (v) => about(AXES.map((a) => (a === v.axis ? half(v) : radius(v))))
  };
  return def;
};

/**
 * The equations Equation offers, as Python lambdas and as GLSL of `q` with the gradient `g`. Each gets a level from -1 to 1 as
 * the constant `c` it needs, and the clamp and slope that tests/test_shapes.py checks for every level.
 */
const EQUATIONS = {
  goursat: {
    python: (c: number) => `x**4 + y**4 + z**4 - 5 * (x**2 + y**2 + z**2) + ${c}`, constant: (l: number) => tidy(9.8 - 2 * l), clamp: 0.1, slope: 1.9,
    glsl: 'f = dot(q * q, q * q) - 5. * dot(q, q) + c; g = 4. * q * q * q - 10. * q;'
  },
  gyroid: {
    python: (c: number) => `np.sin(x) * np.cos(y) + np.sin(y) * np.cos(z) + np.sin(z) * np.cos(x)${plus(c)}`, constant: (l: number) => -l, clamp: 0.3, slope: 1.8,
    glsl: 'vec3 s = sin(q), k = cos(q); f = dot(s, k.yzx) + c; g = k * k.yzx - s.zxy * s;'
  },
  schwarz: {
    python: (c: number) => `np.cos(x) + np.cos(y) + np.cos(z)${plus(c)}`, constant: (l: number) => tidy(-0.8 * l), clamp: 0.3, slope: 2,
    glsl: 'f = cos(q.x) + cos(q.y) + cos(q.z) + c; g = -sin(q);'
  }
};
const KINDS = Object.keys(EQUATIONS) as (keyof typeof EQUATIONS)[];
/** A constant added at the end of an equation, or nothing for 0. */
const plus = (c: number) => (c > 0 ? ` + ${c}` : c < 0 ? ` - ${-c}` : '');

/** Shapes with a formula, all centred on the origin: operations do the placing. Each is also a function in src/benchysdf/shapes.py. */
export const SHAPES: Record<string, ShapeDef> = {
  box: shape({
    label: 'Box',
    params: [num('dx', 'Length', 1, 120, 0.5, 20), num('dy', 'Width', 1, 120, 0.5, 20), num('dz', 'Height', 1, 120, 0.5, 20), num('rounding', 'Rounding', 0, 20, 0.1, 0)],
    fit: (v) => ({ ...v, rounding: Math.min(v.rounding, v.dx / 2, v.dy / 2, v.dz / 2) }),
    python: (v) => `box((${v.dx}, ${v.dy}, ${v.dz})${v.rounding ? `, rounding=${v.rounding}` : ''})`,
    uniforms: (v) => [v.dx / 2, v.dy / 2, v.dz / 2, v.rounding],
    glsl: (u) => `float r = ${u(3)}; vec3 q = abs(p) - vec3(${u(0)}, ${u(1)}, ${u(2)}) + r; return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r;`,
    box: (v) => about([v.dx / 2, v.dy / 2, v.dz / 2])
  }),
  sphere: shape({
    label: 'Sphere', params: [num('radius', 'Radius', 0.5, 60, 0.5, 10)],
    python: (v) => `sphere(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => `return length(p) - ${u(0)};`,
    box: (v) => about([v.radius, v.radius, v.radius])
  }),
  cylinder: turned('Cylinder', [num('radius', 'Radius', 0.5, 60, 0.1, 6), num('height', 'Height', 0.5, 150, 0.5, 60)], (v) => v.radius, (v) => v.height / 2,
    (u) => `return corner(vec2(q.x - ${u(0)}, abs(q.y) - ${u(1)} * .5));`, 'cylinder'),
  capsule: turned('Capsule', [num('radius', 'Radius', 0.5, 40, 0.1, 6), num('height', 'Height', 1, 150, 0.5, 40)], (v) => v.radius, (v) => Math.max(v.height / 2, v.radius),
    (u) => `return length(vec2(q.x, max(abs(q.y) - max(${u(1)} * .5 - ${u(0)}, 0.), 0.))) - ${u(0)};`, 'capsule'),
  cone: turned('Cone', [num('bottom', 'Bottom radius', 0, 60, 0.1, 12), num('top', 'Top radius', 0, 60, 0.1, 0), num('height', 'Height', 0.5, 120, 0.5, 30)], (v) => Math.max(v.bottom, v.top), (v) => v.height / 2,
    (u) => `float h = ${u(2)} * .5; vec2 s = vec2(${u(1)} - ${u(0)}, ${u(2)}), tip = vec2(${u(1)}, h);
      vec2 a = vec2(q.x - min(q.x, q.y < 0. ? ${u(0)} : ${u(1)}), abs(q.y) - h), b = q - tip + s * clamp(dot(tip - q, s) / dot(s, s), 0., 1.);
      return (b.x < 0. && a.y < 0. ? -1. : 1.) * sqrt(min(dot(a, a), dot(b, b)));`, 'cone', (v) => (v.bottom || v.top ? v : { ...v, bottom: v.height / 10 })),
  prism: turned('Prism', [num('sides', 'Sides', 3, 12, 1, 6, ''), num('radius', 'To each side', 0.5, 60, 0.05, 8), num('height', 'Height', 0.5, 150, 0.5, 20)], (v) => v.radius / Math.cos(Math.PI / v.sides), (v) => v.height / 2,
    (u) => `float n = 3.14159265 / ${u(0)}, t = mod((q.x == 0. ? 0. : atan(w.y, w.x)) + n, 2. * n) - n;
      float x = q.x * cos(t) - ${u(1)}, y = max(abs(q.x * sin(t)) - ${u(1)} * tan(n), 0.);
      return corner(vec2(x > 0. ? length(vec2(x, y)) : x, abs(q.y) - ${u(2)} * .5));`, 'prism', (v) => ({ ...v, sides: Math.round(v.sides) })),
  torus: turned('Torus', [num('radius', 'Radius', 1, 80, 0.5, 15), num('tube', 'Tube radius', 0.2, 30, 0.1, 4)], (v) => v.radius + v.tube, (v) => v.tube,
    (u) => `return length(vec2(q.x - ${u(0)}, q.y)) - ${u(1)};`, 'torus', (v) => ({ ...v, tube: Math.min(v.tube, tidy(v.radius * 0.95)) })),
  // The value of the equation over the length of its gradient, held within the clamp and the cube, then divided by the slope.
  implicit: shape({
    label: 'Equation',
    params: [pick('equation', 'Equation', KINDS), num('scale', 'Scale', 0.5, 20, 0.1, 3), num('level', 'Level', -1, 1, 0.05, 0, ''), num('size', 'Size', 2, 120, 1, 30)],
    python: (v) => {
      const e = EQUATIONS[v.equation];
      return `implicit(lambda x, y, z: ${e.python(e.constant(v.level))}, ${tidy(v.size / 2)}, scale=${v.scale}, clamp=${e.clamp}, slope=${e.slope})`;
    },
    uniforms: (v) => { const e = EQUATIONS[v.equation]; return [KINDS.indexOf(v.equation), v.scale, e.constant(v.level), v.size / 2, e.clamp * v.scale, e.slope]; },
    glsl: (u) => `vec3 q = p / ${u(1)}, g; float f, c = ${u(2)}, k = ${u(0)};
      if (k < .5) { ${EQUATIONS.goursat.glsl} } else if (k < 1.5) { ${EQUATIONS.gyroid.glsl} } else { ${EQUATIONS.schwarz.glsl} }
      float d = clamp(f * ${u(1)} / max(length(g), 1e-30), -${u(4)}, ${u(4)});
      vec3 b = abs(p) - ${u(3)};
      return max(d, length(max(b, 0.)) + min(max(b.x, max(b.y, b.z)), 0.)) / ${u(5)};`,
    box: (v) => about([v.size / 2, v.size / 2, v.size / 2]),
    distorts: true
  })
};
