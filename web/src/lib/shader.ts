import { LENS } from './camera';
import { MAX_SLOTS, measures, OPS, type Plan, SHAPES, type Stage } from './ops';
import { NODES, path } from './path';

/** Each correction multiplies the cost by seven, so only this many are applied in one shape. */
const MAX_CORRECTIONS = 2;
/** Numbers per operation or source, kept in two vec4. */
const SLOTS = 8;

/** SMOOTH is only worth its cost where an operation can put the surface outside the bricks. */
const HEAD = (smooth: boolean) => `#version 300 es
${smooth ? '#define SMOOTH\n' : ''}#define NODES ${NODES}
precision highp float; precision highp int; precision highp sampler3D; precision highp isampler3D; precision highp sampler2D;
uniform sampler3D atlas, coarse; uniform isampler3D index;
uniform vec3 origin; uniform ivec3 dim; uniform int perRow, B; uniform float size, unit; uniform vec4 u[${MAX_SLOTS * SLOTS / 4}]; uniform sampler2D paths;

// Singular value of a shear of the given strength: how much it can shorten a distance.
float shear(float h) { return 2. / (h + sqrt(h * h + 4.)); }
vec2 turn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }

// How far a soft seam of width k moves the surface, see _smooth() in sdf.py.
float soft(float a, float b, float k) { if (k <= 0.) return 0.; float h = max(k - abs(a - b), 0.) / k; return h * h * k * .25; }
// Distance to a corner from how far a point is beyond each of its two sides.
float corner(vec2 q) { return length(max(q, 0.)) + min(max(q.x, q.y), 0.); }
// The axis (0, 1 or 2) becomes z.
vec3 axial(vec3 p, float axis) { return axis == 0. ? p.yzx : axis == 1. ? p.zxy : p; }

// Curves of the operations that need one: three rows each, for position, tangent and up. t runs from 0 to 1.
vec3 look(int y, float t) {
  float f = clamp(t, 0., 1.) * float(NODES - 1); int i = min(int(f), NODES - 2);
  return mix(texelFetch(paths, ivec2(i, y), 0).xyz, texelFetch(paths, ivec2(i + 1, y), 0).xyz, f - float(i));
}
// How far p is ahead of a node of the path.
float ahead(int row, int node, vec3 p) { vec4 a = texelFetch(paths, ivec2(node, row * 3 + 1), 0); return dot(a.xyz, p) + a.w; }
vec3 spot(int row, float t) { return look(row * 3, t); }
void along(int row, float t, out vec3 X, out vec3 T, out vec3 U) {
  X = look(row * 3, t); T = normalize(look(row * 3 + 1, t)); U = normalize(look(row * 3 + 2, t));
}

// While a ray is still away from the surface it only needs a distance that is not too long. What costs a lot is left out then.
bool rushed = false;
float plain(vec3 x) { return texture(coarse, (x + .5) / vec3(dim.zyx * 2 + 1)).r; }
#ifdef SMOOTH
// The coarse grid as a cubic spline, in eight reads. Straight lines between its points would show as stairs wherever
// a wide seam or an offset puts the surface out here.
float wide(vec3 x) {
  if (rushed) return plain(x);
  vec3 n = vec3(dim.zyx * 2 + 1), i = floor(x), f = x - i, g = 1. - f;
  vec3 a = g * g * g / 6., b = 2. / 3. - .5 * f * f * (2. - f), d = f * f * f / 6., c = 1. - a - b - d, l = a + b, h = c + d;
  vec3 p = (i - .5 + b / l) / n, q = (i + 1.5 + d / h) / n;
  vec4 v = vec4(texture(coarse, p).r, texture(coarse, vec3(p.xy, q.z)).r, texture(coarse, vec3(p.x, q.y, p.z)).r, texture(coarse, vec3(p.x, q.yz)).r);
  vec4 w = vec4(texture(coarse, vec3(q.x, p.yz)).r, texture(coarse, vec3(q.x, p.y, q.z)).r, texture(coarse, vec3(q.xy, p.z)).r, texture(coarse, q).r);
  v = v * l.x + w * h.x; v.xy = v.xy * l.y + v.zw * h.y;
  return v.x * l.z + v.y * h.z;
}

// Whether there is no brick here.
bool bare(ivec3 c) { return any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, dim)) || texelFetch(index, c.zyx, 0).r < 0; }
#else
float wide(vec3 x) { return plain(x); }
#endif

// The measured model, as it is: fine bricks near the surface, a coarse grid elsewhere, a lower bound outside.
float f0(vec3 p) {
  vec3 w = (p - origin) / size, q = clamp(w, vec3(0), vec3(dim)); float o = length(w - q) * size, d;
  ivec3 c = min(ivec3(q), dim - 1); int id = texelFetch(index, c.zyx, 0).r;
  if (id >= 0) {
    float M = float(B + 1); vec3 l = q - vec3(c);
    vec3 cell = vec3(id % perRow, (id / perRow) % perRow, id / (perRow * perRow));
    d = texture(atlas, (cell * M + l.zyx * float(B) + .5) / (float(perRow) * M)).r;
#ifdef SMOOTH
    // The two do not agree to the last hundredth of a mm, so fade over in the last part of the outermost bricks.
    vec3 near = max(abs(l - .5) * 4. - 1., 0.); ivec3 s = ivec3(step(.5, l)) * 2 - 1;
    if (near.x > 0. && !bare(c + ivec3(s.x, 0, 0))) near.x = 0.;
    if (near.y > 0. && !bare(c + ivec3(0, s.y, 0))) near.y = 0.;
    if (near.z > 0. && !bare(c + ivec3(0, 0, s.z))) near.z = 0.;
    float k = max(near.x, max(near.y, near.z));
    if (k > 0.) d = mix(d, wide(q.zyx * 2.), k * k * (3. - 2. * k));
#endif
  } else d = wide(q.zyx * 2.);
  return o > 0. ? sqrt(d * d + o * o) : d;
}
`;

// First-order distance: value over gradient length. Good near the surface, which is where it is read.
// One-sided slopes, longer than a voxel (an eighth of `size`): anything else vanishes in the middle of a thin wall.
// `reach` is how far from the surface the values still count, in mm. Stopping short of it leaves a ledge.
// The true value lies between d and five times d, the limits of the clamp. `way` tells which of the two keeps a ray from going too far.
const correction = (name: string, f: string, reach: string, way: number) => `float ${name}(vec3 p) {
  float d = ${f}(p); if (abs(d) > max(6. * size, ${reach})) return d;${way ? ` if (rushed) return ${way > 0 ? 'min' : 'max'}(d, 5. * d);` : ''}
  vec2 e = vec2(.15 * size, 0);
  vec3 g = max(abs(vec3(${f}(p + e.xyy), ${f}(p + e.yxy), ${f}(p + e.yyx)) - d), abs(vec3(${f}(p - e.xyy), ${f}(p - e.yxy), ${f}(p - e.yyx)) - d));
  return d / clamp(length(g) / e.x, .2, 1.);
}
`;

/** GLSL for a pipe and everything nested in it, ending in `float map(vec3 p)`. Equal text means nothing to recompile. */
export function field(p: Plan): string {
  let src = HEAD(all(p).some((s) => measures(s.op))), corrections = 0;
  const u = (slot: number) => (i: number) => `u[${slot * 2 + (i >> 2)}].${'xyzw'[i & 3]}`;
  const correct = (f: string, wanted: boolean, reach: string, way: number) => {
    if (!wanted || corrections++ >= MAX_CORRECTIONS) return f;
    src += correction(`n${corrections}`, f, reach, way);
    return `n${corrections}`;
  };
  // Functions come before the ones that call them, so a nested pipe is written out first.
  const pipe = (p: Plan, way: number): string => {
    let f = 'f0';
    if (p.source.id !== 'model') src += `float ${(f = `s${p.slot}`)}(vec3 p) { ${SHAPES[p.source.id].glsl(u(p.slot))} }\n`;
    // From the end: an operation sees its input through all that come after it.
    const ways = p.stages.map(() => [0, 0]);
    for (let i = p.stages.length - 1, w = way; i >= 0; i--) { const s = p.stages[i].op; if (!s.on) continue; ways[i] = (OPS[s.id].way ?? [1, 1]).map((x) => x * w); w = ways[i][0]; }
    for (const [i, { op, slot, other, rough }] of p.stages.entries()) {
      if (!op.on) continue;
      // On the blended surface neither shape is further away than 1.25 times the seam.
      const reach = other ? `1.3 * ${u(slot)(0)}` : '0.';
      const g = other ? correct(pipe(other, ways[i][1]), rough[1], reach, ways[i][1]) : '';
      f = correct(f, rough[0], reach, ways[i][0]);
      src += `float f${slot}(vec3 p) { ${OPS[op.id].glsl(f, u(slot), slot, g)} }\n`;
      f = `f${slot}`;
    }
    return f;
  };
  const last = pipe(p, 1);
  return `${src}float map(vec3 p) { return ${last}(p); }\n`;
}

/** Every operation in use, nested ones too. */
const all = (p: Plan): Stage[] => p.stages.flatMap((s) => (s.op.on ? [s, ...(s.other ? all(s.other) : [])] : []));

export function uniforms(p: Plan): Float32Array {
  const out = new Float32Array(MAX_SLOTS * SLOTS);
  const sources = (p: Plan) => {
    if (p.source.id !== 'model') out.set(SHAPES[p.source.id].uniforms(p.source.values), p.slot * SLOTS);
    for (const s of p.stages) if (s.other) sources(s.other);
  };
  sources(p);
  for (const { op, slot, before } of all(p)) out.set(OPS[op.id].uniforms(op.values, before), slot * SLOTS);
  return out;
}

/** RGBA texels for the `paths` texture, NODES wide and three rows per slot, or nothing if no operation has a curve. */
export function paths(p: Plan): Float32Array | undefined {
  const curved = all(p).filter((s) => OPS[s.op.id].path);
  if (!curved.length) return;
  const out = new Float32Array(NODES * MAX_SLOTS * 3 * 4);
  for (const { op, slot, before } of curved) {
    const c = path(OPS[op.id].path!(op.values, before));
    [c.position, c.tangent, c.up].forEach((row, r) => row.forEach((v, j) => out.set(v, ((slot * 3 + r) * NODES + j) * 4)));
    // With the tangent goes what makes it a plane across the path, so ahead() needs one read.
    c.tangent.forEach((v, j) => (out[((slot * 3 + 1) * NODES + j) * 4 + 3] = -v.reduce((s, x, a) => s + x * c.position[j][a], 0)));
  }
  return out;
}

export const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.), 0, 1); }`;

export const VIEW = `
uniform vec3 eye, center; uniform mat3 cam; uniform vec3 res; uniform float radius, slice, bed; uniform int axis; uniform bool distorted; uniform vec2 shift;
out vec4 frag;

vec3 grad(vec3 p, float e) {
  vec2 h = vec2(e, -e);
  return (h.xyy * map(p + h.xyy) + h.yyx * map(p + h.yyx) + h.yxy * map(p + h.yxy) + h.xxx * map(p + h.xxx)) / (4. * e * e);
}
// Slice plane: one contour per mm (or 2, 5, 10... on a larger model), pale inside the solid and dark outside, the surface in lime. w is the pixel size in mm.
vec3 contours(float d, float w) {
  vec3 c = d < 0. ? mix(vec3(.66, .74, .79), vec3(.36, .44, .5), clamp(-d / 5., 0., 1.)) : mix(vec3(.11, .17, .21), vec3(.05, .08, .1), clamp(d / 9., 0., 1.));
  float f = .5 - abs(fract(d) - .5);
  c = mix(c, d < 0. ? vec3(.1, .15, .19) : vec3(.5, .62, .7), (1. - smoothstep(w * .4, w * 1.4, f)) * .6 * clamp(.25 / w, 0., 1.));
  return mix(c, vec3(.78, .96, .33), 1. - smoothstep(w * .6, w * 1.6, abs(d)));
}
// The print bed at z = 0: a line per cm (more on a larger model), the two axes through the origin brighter. It fades out at bed mm.
float grid(vec2 p) {
  vec2 w = fwidth(p), cell = p / (10. * unit), near = (.5 - abs(fract(cell) - .5)) * 10. * unit;
  vec2 l = (1. - smoothstep(w * .3, w * 1.3, near)) * clamp(3. * unit / w - .5, 0., 1.), o = 1. - smoothstep(w * .5, w * 1.5, abs(p));
  return max(max(l.x, l.y) * .16, max(o.x, o.y) * .45) * (1. - smoothstep(bed * .7, bed * 1.5, length(p)));
}
void main() {
  vec2 uv = ((gl_FragCoord.xy + shift) * 2. - vec2(res.x, res.y + res.z)) / min(res.x, res.y - res.z); vec3 rd = normalize(cam * vec3(uv * ${LENS}, -1.));
  vec4 col = vec4(0);
  vec3 oc = eye - center; float b = dot(oc, rd), disc = b * b - dot(oc, oc) + radius * radius;
  float t0 = 0., t1 = -1.; if (disc > 0.) { t0 = max(0., -b - sqrt(disc)); t1 = -b + sqrt(disc); }
  float tp = -1.; bool seen = true;
  if (axis >= 0) { tp = (slice - eye[axis]) / rd[axis]; seen = tp > 0.; t0 = max(t0, tp); }
  float t = t0; bool hit = false;
  if (seen) for (int i = 0; i < 400 && t < t1; i++) {
    float d = map(eye + rd * t);
#ifdef SMOOTH
    if (rushed && d < .1 * size) { rushed = false; d = map(eye + rd * t); } else if (d > size) rushed = true;
#endif
    if (d < t * 2e-5 + 1e-4) { hit = true; break; } t += max(d * .8, t * 2e-5);
  }
  rushed = false;
  if (hit) {
    vec3 p = eye + rd * t, n = normalize(grad(p, max(.07 * size, t * .0003)));
    float ao = 0., s = 1.; for (int i = 1; i <= 4; i++) { float h = .6 * float(i) * unit; ao += (h - map(p + n * h)) / unit * s; s *= .6; } ao = clamp(1. - .35 * ao, .25, 1.);
    vec3 L = normalize(cam * vec3(-.5, .8, .7)); float dif = max(dot(n, L), 0.), sky = .5 + .5 * n.z;
    vec3 c = mix(vec3(.46, .55, .62), vec3(.86, .91, .93), smoothstep(-.6, .6, (p.z - center.z) / radius)) * (dif * .85 + sky * .28 * ao + .12 * ao) + pow(max(dot(n, normalize(L - rd)), 0.), 40.) * .12;
    col = vec4(pow(c, vec3(.85)), 1);
  }
  float tb = -eye.z / (abs(rd.z) < 1e-5 ? 1e-5 : rd.z), lines = grid((eye + rd * tb).xy);
  if (axis < 0 && tb > 0. && (!hit || tb < t - .02 * unit)) col = mix(col, vec4(.62, .74, .82, 1), lines);
  if (axis >= 0 && tp > 0.) {
    vec3 pp = eye + rd * tp; float raw = map(pp), d = raw;
    if (distorted && abs(raw) < 9. * unit) d /= clamp(length(grad(pp, .25 * unit)), .2, 1.);
    d /= unit;
    if (d < 9. && length(pp - center) < radius + 9. * unit) { float a = raw < 0. ? 1. : .6; col = mix(col, vec4(contours(d, tp * .7 / min(res.x, res.y - res.z) / unit), 1), a); }
  }
  frag = col;
}`;

/** Evaluates the field at points from a texture, or on one z layer of a grid. */
export const SAMPLE = `
uniform sampler2D points; uniform bool grid; uniform vec3 start; uniform float step_;
out vec4 frag;
void main() {
  vec3 p = grid ? start + vec3(gl_FragCoord.xy - .5, 0) * step_ : texelFetch(points, ivec2(gl_FragCoord.xy), 0).xyz;
  frag = vec4(map(p), 0, 0, 1);
}`;
