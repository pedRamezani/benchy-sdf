/** The programs that run a shape's GLSL: drawing the view, reading values back, and measuring distances. */
import { LENS } from '../camera';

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
    // A face where a shape's bounds cut it is a section through the solid, hatched as in a drawing: darker than the
    // surface, like the inside on the slice plane, with lime lines every 1.5 units, about three pixels wide, fading out where
    // they would crowd closer than a few pixels.
    cut = 1e9; float m = map(p);
    if (cut < abs(m) + .02 * unit) {
      c = mix(vec3(.2, .26, .3), vec3(.4, .48, .54), .3 + .7 * dif);
      float gap = 1.5 * unit, w = t * .7 / min(res.x, res.y - res.z), f = abs(fract((p.x + p.y + p.z) / gap) - .5) * gap;
      c = mix(c, vec3(.78, .96, .33) * (.55 + .45 * dif), (1. - smoothstep(w * 1.3, w * 2.3, f)) * clamp(gap / (5. * w) - .5, 0., 1.));
    }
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
    return;
  }
  // wide() reads this grid as a cubic B-spline, which rounds every bend by about a tenth of a step unless the samples are
  // weights for a spline through them (spline() in data.ts). Per axis that is the inverse of (1, 4, 1) / 6, here its
  // first terms 1 - D / 6 + D² / 36, with D the second difference: five taps per axis.
  const vec3 TAP = vec3(54, -10, 1) / 36.;
  float sum = 0.;
  for (int i = 0; i < 125; i++) {
    ivec3 o = ivec3(i % 5, i / 5 % 5, i / 25) - 2, n = clamp(c + o, ivec3(0), count - 1);
    vec4 s = spotOf(n);
    sum += TAP[abs(o.x)] * TAP[abs(o.y)] * TAP[abs(o.z)] * distance(s.xyz, at.xyz + vec3(n) * at.w) * sign(s.w);
  }
  frag = vec4(sum, abs(best.w), 0, 1);
}`;
