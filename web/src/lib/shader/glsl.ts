/** GLSL that every shape's source starts with: reading the distance field, and the helpers operations call. */
import { MAX_SLOTS } from '../ops';
import { NODES } from '../path';

/** Numbers per operation or source, kept in two vec4. */
export const SLOTS = 8;
/** Between these distances, in steps of the grid, measured distances take over from calculated ones. */
const NEAR = '.7', FAR = '1.7';

/** SMOOTH is only worth its cost where an operation can put the surface outside the bricks. */
export const HEAD = (smooth: boolean) => `#version 300 es
${smooth ? '#define SMOOTH\n' : ''}#define NODES ${NODES}
precision highp float; precision highp int; precision highp sampler3D; precision highp isampler3D; precision highp sampler2D;
uniform sampler3D atlas, coarse; uniform isampler3D index;
uniform vec3 origin; uniform ivec3 dim; uniform int perRow, B; uniform float size, unit; uniform vec4 u[${MAX_SLOTS * SLOTS / 4}]; uniform sampler2D paths;

// Singular value of a shear of the given strength: how much it can shorten a distance.
float shear(float h) { return 2. / (h + sqrt(h * h + 4.)); }
vec2 turn(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }

// How far a soft seam of width k moves the surface, see blend() in src/benchysdf/_util.py.
float soft(float a, float b, float k) { if (k <= 0.) return 0.; float h = max(k - abs(a - b), 0.) / k; return h * h * k * .25; }
// Rods of radius r along both diagonals of every face of a grid of cubes of side a, joints rounded by k; see _fcc() in src/benchysdf/ops/offsets.py.
float wrap(float x, float a) { return x - a * floor(x / a + .5); }
float fcc(vec3 p, float a, float r, float k) {
  float m = 1e9; bool first = true;
  for (int n = 0; n < 3; n++) {
    float x = p[(n + 1) % 3], y = p[(n + 2) % 3], z = wrap(p[n], a);
    for (int s = 0; s < 2; s++) {
      float d = length(vec2(z, wrap(s == 0 ? x + y : x - y, a) * .70710678)) - r;
      m = first ? d : min(m, d) - soft(m, d, k); first = false;
    }
  }
  return m;
}
// A triply periodic surface n in its own units, its value over its gradient; see _SHEETS in src/benchysdf/ops/offsets.py.
float sheet(vec3 u, float n) {
  vec3 s = sin(u), c = cos(u), s2 = sin(2. * u), c2 = cos(2. * u), g; float f;
  if (n < .5) { f = dot(s, c.yzx); g = c * c.yzx - s * s.zxy; }
  else if (n < 1.5) { f = c.x + c.y + c.z; g = -s; }
  else if (n < 2.5) { f = s.x * s.y * s.z + s.x * c.y * c.z + c.x * s.y * c.z + c.x * c.y * s.z; g = c * s.yzx * s.zxy + c * c.yzx * c.zxy - s * s.yzx * c.zxy - s * c.yzx * s.zxy; }
  else if (n < 3.5) { f = 3. * (c.x + c.y + c.z) + 4. * c.x * c.y * c.z; g = -3. * s - 4. * s * c.yzx * c.zxy; }
  else if (n < 4.5) { f = 2. * dot(c, c.yzx) - (c2.x + c2.y + c2.z); g = 2. * s2 - 2. * s * (c.yzx + c.zxy); }
  else if (n < 5.5) { f = dot(c2 * s.yzx, c.zxy); g = c * c.yzx * c2.zxy - 2. * s2 * s.yzx * c.zxy - s * c2.yzx * s.zxy; }
  else if (n < 6.5) { f = 4. * c.x * c.y * c.z - dot(c2, c2.yzx); g = 2. * s2 * (c2.yzx + c2.zxy) - 4. * s * c.yzx * c.zxy; }
  else { f = 1.1 * dot(s2 * c.yzx, s.zxy) - .2 * dot(c2, c2.yzx) - .4 * (c2.x + c2.y + c2.z); g = 1.1 * (2. * c2 * c.yzx * s.zxy + c * s2.yzx * c.zxy - s * s.yzx * s2.zxy) + .4 * s2 * (c2.yzx + c2.zxy + 2.); }
  return abs(f) / max(length(g), 1e-30);
}
// Distance to a corner from how far a point is beyond each of its two sides.
float corner(vec2 q) { return length(max(q, 0.)) + min(max(q.x, q.y), 0.); }
// The same for the eight corners of a box, see _outside() in src/benchysdf/shapes.py.
float beyond(vec3 q) { return length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.); }
float toSegment(vec3 p, vec3 a, vec3 b) { vec3 e = b - a, q = p - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0., 1.)); }
// Unsigned distance to the triangle abc: to its plane when inward of all three edges, else to the nearest edge.
float toTriangle(vec3 p, vec3 a, vec3 b, vec3 c) {
  vec3 n = cross(b - a, c - a);
  bool over = dot(p - a, cross(n, b - a)) >= 0. && dot(p - b, cross(n, c - b)) >= 0. && dot(p - c, cross(n, a - c)) >= 0.;
  return over ? abs(dot(p - a, n)) / length(n) : min(toSegment(p, a, b), min(toSegment(p, b, c), toSegment(p, c, a)));
}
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
// A shape whose own bounds cut its surface keeps here how far p is from such a cut face, for the view to paint as a section.
float cut = 1e9;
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
export const measured = (name: string, n: number, f: string) => `uniform sampler3D far${n}; uniform vec4 at${n};
float ${name}(vec3 p) {
  vec3 x = (p - at${n}.xyz) / at${n}.w, s = vec3(textureSize(far${n}, 0)), q = clamp(x, vec3(0), s - 1.); float o = length(x - q) * at${n}.w, g = wide(far${n}, q);
  if (o > 0.) return sqrt(g * g + o * o);
  float k = smoothstep(${NEAR}, ${FAR}, abs(g) / at${n}.w);
  return k == 1. ? g : mix(${f}(p) * texture(far${n}, (q + .5) / s).g, g, k);
}
`;
