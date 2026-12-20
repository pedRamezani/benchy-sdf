import { LENS } from './camera';
import { MAX_SLOTS, measures, type Op, OPS, type Plan, SHAPES, type Stage } from './ops';
import { NODES, path } from './path';

/** Deformed shapes whose distances are measured, at most. Further ones are used as they are. */
export const MAX_GRIDS = 4;
/** Numbers per operation or source, kept in two vec4. */
const SLOTS = 8;
/** Between these distances, in steps of the grid, measured distances take over from calculated ones. */
const NEAR = '.7', FAR = '1.7';

/** SMOOTH is only worth its cost where an operation can put the surface outside the bricks. */
const HEAD = (smooth: boolean) => `#version 300 es
${smooth ? '#define SMOOTH\n' : ''}#define NODES ${NODES}
precision highp float; precision highp int; precision highp sampler3D; precision highp isampler3D; precision highp sampler2D;
uniform sampler3D atlas, coarse; uniform isampler3D index;
uniform vec3 origin; uniform ivec3 dim; uniform int perRow, B; uniform float size, unit; uniform vec4 u[${MAX_SLOTS * SLOTS / 4}]; uniform sampler2D paths;

// Singular value of a shear of the given strength: how much it can shorten a distance.
float shear(float h) { return 2. / (h + sqrt(h * h + 4.)); }
vec2 turn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }

// How far a soft seam of width k moves the surface, see blend() in src/benchysdf/_util.py.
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

// While a ray is still away from the surface a rougher distance will do.
bool rushed = false;
float plain(sampler3D grid, vec3 x) { return texture(grid, (x + .5) / vec3(textureSize(grid, 0))).r; }
#ifdef SMOOTH
// A grid of distances as a cubic spline, in eight reads. Straight lines between its points would show as stairs wherever
// a wide seam or an offset puts the surface out here.
float wide(sampler3D grid, vec3 x) {
  if (rushed) return plain(grid, x);
  vec3 n = vec3(textureSize(grid, 0)), i = floor(x), f = x - i, g = 1. - f;
  vec3 a = g * g * g / 6., b = 2. / 3. - .5 * f * f * (2. - f), d = f * f * f / 6., c = 1. - a - b - d, l = a + b, h = c + d;
  vec3 p = (i - .5 + b / l) / n, q = (i + 1.5 + d / h) / n;
  vec4 v = vec4(texture(grid, p).r, texture(grid, vec3(p.xy, q.z)).r, texture(grid, vec3(p.x, q.y, p.z)).r, texture(grid, vec3(p.x, q.yz)).r);
  vec4 w = vec4(texture(grid, vec3(q.x, p.yz)).r, texture(grid, vec3(q.x, p.y, q.z)).r, texture(grid, vec3(q.xy, p.z)).r, texture(grid, q).r);
  v = v * l.x + w * h.x; v.xy = v.xy * l.y + v.zw * h.y;
  return v.x * l.z + v.y * h.z;
}

// Whether there is no brick here.
bool bare(ivec3 c) { return any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, dim)) || texelFetch(index, c.zyx, 0).r < 0; }
#else
float wide(sampler3D grid, vec3 x) { return plain(grid, x); }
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
    if (k > 0.) d = mix(d, wide(coarse, q.zyx * 2.), k * k * (3. - 2. * k));
#endif
  } else d = wide(coarse, q.zyx * 2.);
  return o > 0. ? sqrt(d * d + o * o) : d;
}
`;

// Distances to a deformed shape, whose own values are too small. Away from the surface they come from a grid the renderer
// measures for it, see MEASURE. Close to it the points of that grid are too far apart, so there its second number,
// how much too small the values are at the closest spot, corrects the value itself.
const measured = (name: string, n: number, f: string) => `uniform sampler3D far${n}; uniform vec4 at${n};
float ${name}(vec3 p) {
  vec3 x = (p - at${n}.xyz) / at${n}.w, s = vec3(textureSize(far${n}, 0)), q = clamp(x, vec3(0), s - 1.); float o = length(x - q) * at${n}.w, g = wide(far${n}, q);
  if (o > 0.) return sqrt(g * g + o * o);
  float k = smoothstep(${NEAR}, ${FAR}, abs(g) / at${n}.w);
  return k == 1. ? g : mix(${f}(p) * texture(far${n}, (q + .5) / s).g, g, k);
}
`;

/** A part of a shape whose distances have to be measured before the rest can be drawn. */
export interface Grid { /** Ends in `float map(vec3 p)`. */ source: string; part: Plan; /** Width of the seam that needs them. */ seam: number }

/**
 * GLSL for a pipe and everything nested in it, ending in `float map(vec3 p)`, and the grids it reads. Equal text means nothing to recompile.
 * With `skip`, also `float ghost(vec3 p)`: the same shape without that operation, which the preview shows see-through where it has more.
 */
export function field(p: Plan, skip?: Op): { source: string; grids: Grid[] } {
  let src = HEAD(all(p).some((s) => measures(s.op)));
  const grids: Grid[] = [], end = (f: string) => `${src}float map(vec3 p) { return ${f}(p); }\n`;
  const u = (slot: number) => (i: number) => `u[${slot * 2 + (i >> 2)}].${'xyzw'[i & 3]}`;
  const correct = (f: string, wanted: boolean, part: Plan, seam: number) => {
    if (!wanted || grids.length >= MAX_GRIDS) return f;
    const name = `n${grids.length}`;
    grids.push({ source: end(f), part, seam });
    src += measured(name, grids.length - 1, f);
    return name;
  };
  // Functions come before the ones that call them, so a nested pipe is written out first. The ghost's names start
  // with k; it reads no measured grids, as those belong to the shape with every operation.
  const pipe = (p: Plan, k = ''): string => {
    let f = 'f0';
    if (p.source.id !== 'model') src += `float ${(f = `${k}s${p.slot}`)}(vec3 p) { ${SHAPES[p.source.id].glsl(u(p.slot))} }\n`;
    for (const [i, { op, slot, before, other, rough }] of p.stages.entries()) {
      if (!op.on) continue;
      const seam = other ? (op.values.smooth as number) : 0;
      const g = !other ? '' : k ? pipe(other, k) : correct(pipe(other), rough[1], other, seam);
      if (!k) f = correct(f, rough[0], { ...p, stages: p.stages.slice(0, i), box: before }, seam);
      src += `float ${k}f${slot}(vec3 p) { ${k && op === skip ? `return ${f}(p);` : OPS[op.id].glsl(f, u(slot), slot, g)} }\n`;
      f = `${k}f${slot}`;
    }
    return f;
  };
  const last = pipe(p);
  if (!skip || !all(p).some((s) => s.op === skip)) return { source: end(last), grids };
  const ghost = pipe(p, 'k');
  return { source: `${end(last)}float ghost(vec3 p) { return ${ghost}(p); }\n#define GHOST\n`, grids };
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
uniform float ghosted;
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
#ifdef GHOST
  // What the open operation throws away: the shape without it, where that is in front of what is kept. Pale lime, brighter
  // at its rim; ghosted fades it in and out.
  if (ghosted > 0. && seen) {
    float tg = t0, near = hit ? t : t1; bool found = false;
    for (int i = 0; i < 200 && tg < near; i++) { float d = ghost(eye + rd * tg); if (d < tg * 2e-5 + 1e-4) { found = true; break; } tg += max(d * .8, tg * 2e-5); }
    vec3 pg = eye + rd * tg;
    if (found && tg < near && map(pg) > .05 * unit) {
      float e = max(.07 * size, tg * .0003); vec2 h = vec2(e, -e);
      vec3 n = normalize(h.xyy * ghost(pg + h.xyy) + h.yyx * ghost(pg + h.yyx) + h.yxy * ghost(pg + h.yxy) + h.xxx * ghost(pg + h.xxx));
      float rim = 1. - abs(dot(n, rd));
      col = mix(col, vec4(.78, .96, .33, 1), (.1 + .35 * rim * rim) * ghosted);
    }
  }
#endif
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

/**
 * Evaluates the field at points from a texture, on one z layer of a grid, or, with block > 0, on blocks of 4 x 4 x 4
 * points that far apart whose first corners the texture holds, 16 blocks to a row of 1024. With slope > 0 also its
 * gradient, from four more points that far away.
 */
export const SAMPLE = `
uniform sampler2D points; uniform bool grid; uniform vec3 start; uniform float step_; uniform float slope; uniform float block;
out vec4 frag;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec3 p;
  if (grid) p = start + vec3(gl_FragCoord.xy - .5, 0) * step_;
  else if (block > 0.) {
    int i = at.y * 1024 + at.x, b = i / 64, l = i % 64, w = textureSize(points, 0).x;
    p = texelFetch(points, ivec2(b % w, b / w), 0).xyz + vec3(l % 4, l / 4 % 4, l / 16) * block;
  } else p = texelFetch(points, at, 0).xyz;
  vec3 g = vec3(0);
  if (slope > 0.) {
    vec2 k = vec2(1, -1);
    g = (k.xyy * map(p + k.xyy * slope) + k.yyx * map(p + k.yyx * slope) + k.yxy * map(p + k.yxy * slope) + k.xxx * map(p + k.xxx * slope)) / (4. * slope);
  }
  frag = vec4(map(p), g);
}`;

/**
 * Measures how far every point of a grid is from the surface of `map`, in mm. The grid is laid out in layers side by side
 * in a flat texture, `tiles` per row. First each point next to the surface looks for the closest spot on it (`stage` 0).
 * Then the points tell each other, in ever smaller jumps, whose spot is closer (1), and the result is the distance to it (2).
 * How much too small the values are there goes along with the spot, its sign tells inside from outside.
 */
export const MEASURE = `
uniform highp sampler2D spots; uniform ivec3 count; uniform int tiles, stage, jump, layer; uniform vec4 at;
out vec4 frag;
vec4 spotOf(ivec3 c) { return texelFetch(spots, ivec2(c.z % tiles, c.z / tiles) * count.xy + c.xy, 0); }
vec3 slope(vec3 p) {
  vec2 h = vec2(1, -1) * .08 * size;
  return (h.xyy * map(p + h.xyy) + h.yyx * map(p + h.yyx) + h.yxy * map(p + h.yxy) + h.xxx * map(p + h.xxx)) / (4. * h.x * h.x);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy); ivec3 c = stage == 2 ? ivec3(px, layer) : ivec3(px % count.xy, px.x / count.x + px.y / count.y * tiles);
  vec3 p = at.xyz + vec3(c) * at.w;
  if (stage == 0) {
    float d = map(p), side = d < 0. ? -1. : 1., by = 1.; frag = vec4(vec3(1e6), side);
    if (c.z >= count.z || abs(d) > 1.2 * at.w) return;
    vec3 s = p; float v = d;
    for (int i = 0; i < 4 && abs(v) > 1e-3 * at.w; i++) { vec3 g = slope(s); float l = max(dot(g, g), .04); s -= g * v / l; v = map(s); by = max(1., 1. / sqrt(l)); }
    if (abs(v) < .02 * at.w && distance(s, p) < 3. * at.w) frag = vec4(s, side * by);
    return;
  }
  vec4 own = spotOf(c); vec4 best = own; float least = distance(best.xyz, p);
  if (stage == 1) {
    for (int i = 0; i < 27; i++) {
      ivec3 n = c + (ivec3(i % 3, i / 3 % 3, i / 9) - 1) * jump;
      if (any(lessThan(n, ivec3(0))) || any(greaterThanEqual(n, count))) continue;
      vec4 s = spotOf(n); float d = distance(s.xyz, p); if (d < least) { least = d; best = s; }
    }
    frag = vec4(best.xyz, sign(own.w) * abs(best.w));
  } else frag = vec4(least * sign(own.w), abs(best.w), 0, 1);
}`;
