/** Shapes with a formula, the alternative to the boat as a start. */
import { type Box, type NumberParam, type ShapeDef, type Values, type ValuesOf, type Vec3 } from './types';
import equations from './equations.json' with { type: 'json' };
import { solid, solidGlsl } from './solids';
import { GlslError, problem, shader } from './glsl';
import { expression, pythonOf, wrongExpression } from './expression';
import { AXES, type Axis, entry, num, pick, shape, text, tidy } from './util';

/** The code a GLSL shape starts with. */
const OWN = `// map(p) is the distance from p to the surface in mm, negative inside.
// A const or #define with a range after it gets a slider.
const float R = 1.5; // 0..4
const int HOLES = 3; // 1..5

float roundBox(vec3 p, vec3 size, float r) {
  vec3 q = abs(p) - size + r;
  return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - r;
}

float map(vec3 p) {
  float d = roundBox(p, vec3(12, 8, 5), R);
  for (int i = 0; i < HOLES; i++) {
    float x = (float(i) - float(HOLES - 1) * .5) * 4.;
    d = max(d, 2. - length(p.xy - vec2(x, 0)));
  }
  return d;
}
`;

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
/** An expression as GLSL, or one that draws nothing if it is wrong, so a bad link cannot break the shader. */
const glslOf = (expr: string) => { try { return expression(expr); } catch (e) { if (e instanceof GlslError) return '1.'; throw e; } };
/** The equation an Equation of your own starts with: a torus, 2 wide around its axis and 1 thick. */
const OWN_EQUATION = '(x**2 + y**2 + z**2 + 3)**2 - 16 * (x**2 + y**2)';
/** How far from its surface, in its own units, an equation of your own is held, as implicit() in Python. */
const OWN_CLAMP = 0.2;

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
  frame: shape({
    label: 'Box frame',
    params: [num('dx', 'Length', 2, 120, 0.5, 40), num('dy', 'Width', 2, 120, 0.5, 40), num('dz', 'Height', 2, 120, 0.5, 40), num('bar', 'Bar', 0.2, 20, 0.1, 3)],
    fit: (v) => ({ ...v, bar: Math.min(v.bar, tidy(Math.min(v.dx, v.dy, v.dz) * 0.45)) }),
    python: (v) => `frame((${v.dx}, ${v.dy}, ${v.dz}), ${v.bar})`,
    uniforms: (v) => [v.dx / 2, v.dy / 2, v.dz / 2, v.bar],
    // Outside, the nearest of the bars along x, y and z; inside, the nearest empty space: beyond the box or in a hole through it.
    glsl: (u) => `float b = ${u(3)}; vec3 e = abs(p) - vec3(${u(0)}, ${u(1)}, ${u(2)}), i = abs(e + b * .5) - b * .5;
      float d = min(beyond(vec3(e.x, i.yz)), min(beyond(vec3(i.x, e.y, i.z)), beyond(vec3(i.xy, e.z))));
      return d > 0. ? d : max(beyond(e), -min(corner(e.yz + b), min(corner(e.zx + b), corner(e.xy + b))));`,
    box: (v) => about([v.dx / 2, v.dy / 2, v.dz / 2])
  }),
  sphere: shape({
    label: 'Sphere', params: [num('radius', 'Radius', 0.5, 60, 0.5, 10)],
    python: (v) => `sphere(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => `return length(p) - ${u(0)};`,
    box: (v) => about([v.radius, v.radius, v.radius])
  }),
  sector: turned('Sector', [num('radius', 'Radius', 0.5, 60, 0.5, 20), num('angle', 'Opening', 1, 359, 1, 60, '°')],
    (v) => (v.angle > 180 ? v.radius : v.radius * Math.sin((v.angle * Math.PI) / 360)), (v) => (v.radius - Math.min(0, v.radius * Math.cos((v.angle * Math.PI) / 360))) / 2,
    // The part of a ball within an angle of its axis. x is from the tip, which sits below the middle of the box.
    (u) => `float R = ${u(0)}, a = radians(${u(1)}) * .5, c = cos(a), s = sin(a), tip = (min(0., R * c) + R) * .5;
      vec2 x = vec2(q.x, q.y + tip), rim = R * vec2(s, c); bool within = c * x.x - s * x.y <= 0.;
      float ball = length(x), d = min(within ? abs(ball - R) : length(x - rim), length(x - rim * clamp(dot(x, rim) / (R * R), 0., 1.)));
      return within && ball < R ? -d : d;`, 'sector'),
  cylinder: shape({
    label: 'Cylinder',
    params: [num('radius', 'Radius', 0.5, 60, 0.1, 6), num('height', 'Height', 0.5, 150, 0.5, 60), pointing, num('rounding', 'Rounding', 0, 30, 0.1, 0)],
    fit: (v) => ({ ...v, rounding: Math.min(v.rounding, v.radius, v.height / 2) }),
    python: (v) => `cylinder(${v.radius}, ${v.height}${v.axis === 'z' ? '' : `, axis="${v.axis}"`}${v.rounding ? `, rounding=${v.rounding}` : ''})`,
    uniforms: (v) => [AXES.indexOf(v.axis), v.radius, v.height, v.rounding],
    glsl: (u) => `vec3 w = axial(p, ${u(0)}); float k = ${u(3)}; return corner(vec2(length(w.xy) - ${u(1)} + k, abs(w.z) - ${u(2)} * .5 + k)) - k;`,
    box: (v) => about(AXES.map((a) => (a === v.axis ? v.height / 2 : v.radius)))
  }),
  capsule: turned('Capsule', [num('radius', 'Radius', 0.5, 40, 0.1, 6), num('height', 'Height', 1, 150, 0.5, 40)], (v) => v.radius, (v) => Math.max(v.height / 2, v.radius),
    (u) => `return length(vec2(q.x, max(abs(q.y) - max(${u(1)} * .5 - ${u(0)}, 0.), 0.))) - ${u(0)};`, 'capsule'),
  cone: turned('Cone', [num('bottom', 'Bottom radius', 0, 60, 0.1, 12), num('top', 'Top radius', 0, 60, 0.1, 0), num('height', 'Height', 0.5, 120, 0.5, 30)], (v) => Math.max(v.bottom, v.top), (v) => v.height / 2,
    (u) => `float h = ${u(2)} * .5; vec2 s = vec2(${u(1)} - ${u(0)}, ${u(2)}), tip = vec2(${u(1)}, h);
      vec2 a = vec2(q.x - min(q.x, q.y < 0. ? ${u(0)} : ${u(1)}), abs(q.y) - h), b = q - tip + s * clamp(dot(tip - q, s) / dot(s, s), 0., 1.);
      return (b.x < 0. && a.y < 0. ? -1. : 1.) * sqrt(min(dot(a, a), dot(b, b)));`, 'cone', (v) => (v.bottom || v.top ? v : { ...v, bottom: v.height / 10 })),
  round_cone: turned('Round cone', [num('bottom', 'Bottom radius', 0.5, 60, 0.1, 10), num('top', 'Top radius', 0.5, 60, 0.1, 4), num('height', 'Height', 1, 150, 0.5, 40)], (v) => Math.max(v.bottom, v.top), (v) => v.height / 2,
    // Two balls and the cone touching both, which leans by the sine s. t runs along its wall.
    (u) => `float r = ${u(0)}, z = ${u(2)} * .5, a = r - z, b = z - ${u(1)}, s = (r - ${u(1)}) / (b - a), c = sqrt(1. - s * s), t = c * (q.y - a) - s * q.x;
      return t < 0. ? length(vec2(q.x, q.y - a)) - r : t > c * (b - a) ? length(vec2(q.x, q.y - b)) - ${u(1)} : c * q.x + s * (q.y - a) - r;`,
    'round_cone', (v) => ({ ...v, height: Math.max(v.height, tidy(2 * Math.max(v.bottom, v.top) + 0.5)) })),
  prism: turned('Prism', [num('sides', 'Sides', 3, 12, 1, 6, ''), num('radius', 'To each side', 0.5, 60, 0.05, 8), num('height', 'Height', 0.5, 150, 0.5, 20)], (v) => v.radius / Math.cos(Math.PI / v.sides), (v) => v.height / 2,
    (u) => `float n = 3.14159265 / ${u(0)}, t = mod((q.x == 0. ? 0. : atan(w.y, w.x)) + n, 2. * n) - n;
      float x = q.x * cos(t) - ${u(1)}, y = max(abs(q.x * sin(t)) - ${u(1)} * tan(n), 0.);
      return corner(vec2(x > 0. ? length(vec2(x, y)) : x, abs(q.y) - ${u(2)} * .5));`, 'prism', (v) => ({ ...v, sides: Math.round(v.sides) })),
  pyramid: turned('Pyramid', [num('base', 'Base', 1, 120, 0.5, 40), num('height', 'Height', 1, 120, 0.5, 30)], (v) => v.base / 2, (v) => v.height / 2,
    // Folded so that only half of one side and a corner of the base are left. Inside, the nearer of their planes.
    (u) => `float a = ${u(0)} * .5, z = ${u(1)} * .5; vec2 r = abs(w.xy); vec3 x = vec3(max(r.x, r.y), min(r.x, r.y), w.z);
      float k = max((${u(1)} * x.x + a * x.z - a * z) / length(vec2(${u(1)}, a)), -z - x.z);
      return k > 0. ? min(toTriangle(x, vec3(a, 0., -z), vec3(a, a, -z), vec3(0., 0., z)), toTriangle(x, vec3(0., 0., -z), vec3(a, a, -z), vec3(a, 0., -z))) : k;`, 'pyramid'),
  octahedron: shape({
    label: 'Octahedron', params: [num('radius', 'To each corner', 0.5, 80, 0.5, 20)],
    python: (v) => `octahedron(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => `vec3 q = abs(p); float r = ${u(0)}, k = (q.x + q.y + q.z - r) * .57735027;
      return k > 0. ? toTriangle(q, vec3(r, 0., 0.), vec3(0., r, 0.), vec3(0., 0., r)) : k;`,
    box: (v) => about([v.radius, v.radius, v.radius])
  }),
  tetrahedron: shape({
    label: 'Tetrahedron', params: [num('radius', 'To each corner', 0.5, 80, 0.5, 20)],
    python: (v) => `tetrahedron(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => solidGlsl('tetrahedron', u(0)),
    box: (v) => about(solid('tetrahedron').reach.map((x) => x * v.radius))
  }),
  dodecahedron: shape({
    label: 'Dodecahedron', params: [num('radius', 'To each corner', 0.5, 80, 0.5, 20)],
    python: (v) => `dodecahedron(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => solidGlsl('dodecahedron', u(0)),
    box: (v) => about(solid('dodecahedron').reach.map((x) => x * v.radius))
  }),
  icosahedron: shape({
    label: 'Icosahedron', params: [num('radius', 'To each corner', 0.5, 80, 0.5, 20)],
    python: (v) => `icosahedron(${v.radius})`,
    uniforms: (v) => [v.radius],
    glsl: (u) => solidGlsl('icosahedron', u(0)),
    box: (v) => about(solid('icosahedron').reach.map((x) => x * v.radius))
  }),
  torus: shape({
    label: 'Torus',
    params: [num('radius', 'Radius', 1, 80, 0.5, 15), num('tube', 'Tube radius', 0.2, 30, 0.1, 4), pointing, num('angle', 'Angle', 5, 360, 1, 360, '°')],
    fit: (v) => {
      const tube = Math.min(v.tube, tidy(v.radius * 0.95)), most = Math.floor(360 - (Math.asin(tube / v.radius) * 360) / Math.PI);
      return { ...v, tube, angle: v.angle < 360 ? Math.min(v.angle, most) : 360 };
    },
    python: (v) => `torus(${v.radius}, ${v.tube}${v.axis === 'z' ? '' : `, axis="${v.axis}"`}${v.angle < 360 ? `, angle=${v.angle}` : ''})`,
    uniforms: (v) => [AXES.indexOf(v.axis), v.radius, v.tube, v.angle],
    // Below 360 degrees an arc centred on x, with round ends: past either end, the distance to that end.
    glsl: (u) => `vec3 w = axial(p, ${u(0)}); float R = ${u(1)}, a = radians(${u(3)}) * .5; vec2 e = R * vec2(cos(a), sin(a)); float y = abs(w.y);
      return (${u(3)} >= 360. || e.x * y - e.y * w.x <= 0. ? length(vec2(length(w.xy) - R, w.z)) : length(vec3(w.x - e.x, y - e.y, w.z))) - ${u(2)};`,
    box: (v) => {
      const k = AXES.indexOf(v.axis), a = (v.angle * Math.PI) / 360, R = v.radius, t = v.tube;
      const lo = [a < Math.PI ? R * Math.cos(a) : -R, a < Math.PI / 2 ? -R * Math.sin(a) : -R, 0], hi = [R, a < Math.PI / 2 ? R * Math.sin(a) : R, 0];
      const world = (l: number[], d: number) => [0, 1, 2].map((i) => l[(i - k + 2) % 3] + d) as Vec3;
      return { lo: world(lo, -t), hi: world(hi, t) };
    }
  }),
  link: shape({
    label: 'Chain link',
    params: [num('length', 'Length', 2, 150, 0.5, 50), num('radius', 'Radius', 1, 60, 0.5, 10), num('tube', 'Tube radius', 0.2, 30, 0.1, 3), pointing],
    fit: (v) => {
      const tube = Math.min(v.tube, tidy(v.radius * 0.95));
      return { ...v, tube, length: Math.max(v.length, tidy(2 * (v.radius + tube))) };
    },
    python: (v) => `link(${v.length}, ${v.radius}, ${v.tube}${v.axis === 'z' ? '' : `, axis="${v.axis}"`})`,
    uniforms: (v) => [AXES.indexOf(v.axis), v.length, v.radius, v.tube],
    // A torus about z whose middle is drawn out along x.
    glsl: (u) => `vec3 w = axial(p, ${u(0)}); float s = ${u(1)} * .5 - ${u(2)} - ${u(3)};
      return length(vec2(length(vec2(max(abs(w.x) - s, 0.), w.y)) - ${u(2)}, w.z)) - ${u(3)};`,
    // Long along the axis after its own: x for z, y for x, z for y.
    box: (v) => {
      const k = AXES.indexOf(v.axis);
      return about([0, 1, 2].map((i) => (i === k ? v.tube : i === (k + 1) % 3 ? v.length / 2 : v.radius + v.tube)));
    }
  }),
  // The value of the equation over the length of its gradient (taken numerically, as in Python), held within the clamp and the
  // cube, then divided by the slope. Where the cube cuts the surface it says so in `cut`, which the view paints as a
  // section. The equation is part of the text, so choosing another one recompiles the shader.
  implicit: shape({
    label: 'Equation',
    params: [
      pick('equation', 'Equation', [...KINDS, 'custom'], KINDS[0], { ...Object.fromEntries(KINDS.map((k) => [k, EQUATIONS[k].name])), custom: 'Your own' }),
      num('scale', 'Scale', 0.5, 20, 0.1, 3), { ...num('level', 'Level', -1, 1, 0.05, 0, ''), when: (v: Values) => v.equation !== 'custom' }, num('size', 'Size', 2, 120, 1, 30),
      text('expr', 'Equation', OWN_EQUATION, wrongExpression), { ...num('slope', 'Slope', 1, 1000, 0.01, 1, ''), when: () => false }
    ],
    python: (v) => {
      if (v.equation === 'custom') return `implicit(lambda x, y, z: ${pythonOf(v.expr)}, ${tidy(v.size / 2)}, scale=${tidy(v.scale)}, slope=${v.slope})`;
      const e = equation(v.equation);
      return `implicit(lambda x, y, z: ${pythonOf(e.expr)}${plus(constant(e, v.level))}, ${tidy(v.size / 2)}, scale=${tidy(v.scale * e.unit)}, clamp=${e.clamp}, slope=${e.slope})`;
    },
    uniforms: (v) => {
      if (v.equation === 'custom') return [tidy(v.scale), 0, v.size / 2, OWN_CLAMP * tidy(v.scale), v.slope];
      const e = equation(v.equation);
      return [tidy(v.scale * e.unit), constant(e, v.level), v.size / 2, e.clamp * tidy(v.scale * e.unit), e.slope];
    },
    glsl: (u, v) => `const vec3 O[7] = vec3[7](vec3(0), vec3(1, 0, 0), vec3(-1, 0, 0), vec3(0, 1, 0), vec3(0, -1, 0), vec3(0, 0, 1), vec3(0, 0, -1));
      float f[7];
      for (int i = 0; i < 7; i++) { vec3 q = p / ${u(0)} + O[i] * 1e-3; float x = q.x, y = q.y, z = q.z; f[i] = ${glslOf(v.equation === 'custom' ? v.expr : equation(v.equation).expr)} + ${u(1)}; }
      float d = clamp(f[0] * ${u(0)} / max(length(vec3(f[1] - f[2], f[3] - f[4], f[5] - f[6]) / 2e-3), 1e-30), -${u(3)}, ${u(3)});
      vec3 b = abs(p) - ${u(2)}; float c = length(max(b, 0.)) + min(max(b.x, max(b.y, b.z)), 0.), v = max(d, c) / ${u(4)};
      if (c > d) cut = min(cut, abs(v));
      return v;`,
    box: (v) => about([v.size / 2, v.size / 2, v.size / 2]),
    distorts: true,
    named: (v) => (v.equation === 'custom' ? 'surface' : v.equation.replace(/[^a-z0-9]+/g, '_')),
    // Editing one from the list makes it your own, with the same scale in mm and its level written into the equation.
    edit: {
      what: 'equation',
      shown: (v) => (v.equation === 'custom' ? pythonOf(v.expr) : `${pythonOf(equation(v.equation).expr)}${plus(constant(equation(v.equation), v.level))}`),
      around: (line, shown) => { const at = line.indexOf('lambda x, y, z: ') + 16; return [line.slice(0, at), line.slice(at + shown.length)]; },
      set: (v, text) => ({ equation: 'custom', expr: text.trim().replace(/\bnp\./g, ''), scale: v.equation === 'custom' ? v.scale : Math.min(20, Math.max(0.5, tidy(v.scale * equation(v.equation).unit))) }),
      check: wrongExpression,
      measured: (v) => v.equation === 'custom',
      line: true,
      reach: (v) => OWN_CLAMP * tidy(v.scale)
    }
  }),
  glsl: shape({
    label: 'GLSL',
    params: [text('code', 'Code', OWN, problem), num('size', 'Size', 2, 120, 1, 30), { ...num('slope', 'Slope', 1, 1000, 0.01, 1, ''), when: () => false }],
    python: (v) => `glsl(${pythonText(v.code)}, ${tidy(v.size / 2)}, slope=${v.slope})`,
    uniforms: (v) => [v.size / 2, v.slope],
    head: (v, prefix) => {
      try { return shader(v.code, prefix); } catch (e) {
        if (!(e instanceof GlslError)) throw e;
        return shader('float map(vec3 p) { return 1.; }', prefix); // code the checks refuse draws nothing rather than breaking the shader
      }
    },
    glsl: (u, _, prefix) => `${prefix}steps = 0; float d = ${prefix}map(p);
      vec3 b = abs(p) - ${u(0)}; float c = length(max(b, 0.)) + min(max(b.x, max(b.y, b.z)), 0.), v = max(d, c) / ${u(1)};
      if (c > d) cut = min(cut, abs(v));
      return v;`,
    box: (v) => about([v.size / 2, v.size / 2, v.size / 2]),
    distorts: true,
    named: () => 'custom',
    edit: { what: 'code', shown: (v) => v.code, around: (line) => quoted(line) ?? [line, ''], set: (_, code) => ({ code }), check: problem, measured: () => true }
  })
};

/** Code as a Python string over several lines. The backslash after the opening quotes keeps its lines numbered as in the app. */
export const pythonText = (code: string) => `"""\\\n${code.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"').replace(/\n*$/, '')}\n"""`;

/** A definition printed with pythonText, split around its code: the text before it and the text after. */
export function quoted(line: string): [string, string] | undefined {
  const open = line.indexOf('"""\\\n'), close = line.lastIndexOf('\n"""');
  return open < 0 || close < open ? undefined : [line.slice(0, open + 4), line.slice(close + 1)];
}
