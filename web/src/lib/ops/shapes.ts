/** Shapes with a formula, the alternative to the boat as a start. */
import { type Box, type NumberParam, type ShapeDef, type Values, type ValuesOf, type Vec3 } from './types';
import equations from './equations.json' with { type: 'json' };
import { AXES, type Axis, entry, num, pick, shape, tidy } from './util';

export const pointing = pick('axis', 'Points along', AXES, 'z');
export const about = (half: number[]): Box => ({ lo: half.map((x) => -x) as Vec3, hi: half as Vec3 });
/** A shape around an axis: up to three sizes, then the axis. q.x points away from the axis, q.y along it. */
export const turned = <const S extends readonly NumberParam[]>(
  label: string, sizes: S, radius: (v: ValuesOf<S>) => number, half: (v: ValuesOf<S>) => number, glsl: (u: (i: number) => string) => string, name: string,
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
 * The equations Equation offers, in equations.json: each `expr` uses x, y and z in its own units, `unit` of them make one step of
 * the Scale, and a level from -1 to 1 makes the constant `base - k * level`. The level keeps away from the values where the
 * surface changes shape, and tests/test_shapes.py checks every `slope` for the `clamp` across that range.
 */
const EQUATIONS: Record<string, { name: string; expr: string; base: number; k: number; clamp: number; slope: number; unit: number }> = equations;
const KINDS = Object.keys(EQUATIONS) as [string, ...string[]];
const equation = (key: string) => entry(EQUATIONS, key) ?? EQUATIONS[KINDS[0]];
/** A constant added at the end of an equation, or nothing for 0. */
const plus = (c: number) => (c > 0 ? ` + ${c}` : c < 0 ? ` - ${-c}` : '');
const constant = (e: { base: number; k: number }, level: number) => tidy(e.base - e.k * level);
/** The expression as Python, with NumPy's functions. */
export const pythonOf = (expr: string) => expr.replace(/\b(sin|cos)\(/g, 'np.$1(');
/** The expression as GLSL: powers multiplied out, whole numbers as floats. */
export function glslOf(expr: string): string {
  let out = expr;
  for (let at = out.indexOf('**'); at >= 0; at = out.indexOf('**')) {
    const n = /^\d+/.exec(out.slice(at + 2))![0];
    let from = at;
    if (out[at - 1] === ')') for (let depth = 0; from-- > 0;) { depth += out[from] === ')' ? 1 : out[from] === '(' ? -1 : 0; if (!depth) break; }
    else while (from > 0 && /[\w.]/.test(out[from - 1])) from--;
    while (from > 0 && /\w/.test(out[from - 1])) from--; // a function the parentheses belong to
    const base = `(${out.slice(from, at)})`;
    out = `${out.slice(0, from)}(${Array<string>(Number(n)).fill(base).join(' * ')})${out.slice(at + 2 + n.length)}`;
  }
  return out.replace(/(?<![\w.])(\d+)(?![\w.])/g, '$1.');
}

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
  // The value of the equation over the length of its gradient (taken numerically, as in Python), held within the clamp and the
  // cube, then divided by the slope. Where the cube cuts the surface it says so in `cut`, which the view paints as a
  // section. The equation is part of the text, so choosing another one recompiles the shader.
  implicit: shape({
    label: 'Equation',
    params: [pick('equation', 'Equation', KINDS, KINDS[0], Object.fromEntries(KINDS.map((k) => [k, EQUATIONS[k].name]))), num('scale', 'Scale', 0.5, 20, 0.1, 3), num('level', 'Level', -1, 1, 0.05, 0, ''), num('size', 'Size', 2, 120, 1, 30)],
    python: (v) => {
      const e = equation(v.equation);
      return `implicit(lambda x, y, z: ${pythonOf(e.expr)}${plus(constant(e, v.level))}, ${tidy(v.size / 2)}, scale=${tidy(v.scale * e.unit)}, clamp=${e.clamp}, slope=${e.slope})`;
    },
    uniforms: (v) => { const e = equation(v.equation); return [tidy(v.scale * e.unit), constant(e, v.level), v.size / 2, e.clamp * tidy(v.scale * e.unit), e.slope]; },
    glsl: (u, v) => `const vec3 O[7] = vec3[7](vec3(0), vec3(1, 0, 0), vec3(-1, 0, 0), vec3(0, 1, 0), vec3(0, -1, 0), vec3(0, 0, 1), vec3(0, 0, -1));
      float f[7];
      for (int i = 0; i < 7; i++) { vec3 q = p / ${u(0)} + O[i] * 1e-3; float x = q.x, y = q.y, z = q.z; f[i] = ${glslOf(equation(v.equation).expr)} + ${u(1)}; }
      float d = clamp(f[0] * ${u(0)} / max(length(vec3(f[1] - f[2], f[3] - f[4], f[5] - f[6]) / 2e-3), 1e-30), -${u(3)}, ${u(3)});
      vec3 b = abs(p) - ${u(2)}; float c = length(max(b, 0.)) + min(max(b.x, max(b.y, b.z)), 0.), v = max(d, c) / ${u(4)};
      if (c > d) cut = min(cut, abs(v));
      return v;`,
    box: (v) => about([v.size / 2, v.size / 2, v.size / 2]),
    distorts: true,
    named: (v) => v.equation.replace(/[^a-z0-9]+/g, '_')
  })
};
