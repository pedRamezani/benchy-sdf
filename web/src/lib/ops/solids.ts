/** The regular solids for their shapes' GLSL. Each face is found from its corners as in _solid() in src/benchysdf/shapes.py. */
import { type Vec3 } from './types';

const GOLD = (1 + Math.sqrt(5)) / 2;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

/** Each point with every sign of its nonzero coordinates, in its three cyclic orders. */
function cycled(...points: Vec3[]): Vec3[] {
  const out = new Map<string, Vec3>();
  for (const p of points)
    for (let s = 0; s < 8; s++) {
      const q = p.map((x, i) => (s >> i & 1 ? -x : x)) as Vec3;
      for (let r = 0; r < 3; r++) {
        const v: Vec3 = [q[(3 - r) % 3], q[(4 - r) % 3], q[(5 - r) % 3]];
        out.set(v.map((x) => x.toFixed(9)).join(), v);
      }
    }
  return [...out.values()];
}

const TETRA: Vec3[] = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
/** Corners, and the directions of the faces: the corners of the solid that pairs with it, mirrored. */
const CORNERS: Record<string, [Vec3[], Vec3[]]> = {
  tetrahedron: [TETRA, TETRA.map((v) => v.map((x) => -x) as Vec3)],
  icosahedron: [cycled([0, 1, GOLD]), cycled([1, 1, 1], [0, GOLD, 1 / GOLD])],
  dodecahedron: [cycled([1, 1, 1], [0, 1 / GOLD, GOLD]), cycled([0, GOLD, 1])]
};

export interface Face { normal: Vec3; offset: number; triangles: [Vec3, Vec3, Vec3][] }
/** The faces of a solid whose corners are 1 from its centre, and how far its corners reach along x, y and z. */
export function solid(name: string): { faces: Face[]; reach: Vec3 } {
  const [raw, normals] = CORNERS[name], corners = raw.map(unit);
  const faces = normals.map((n): Face => {
    const normal = unit(n), top = Math.max(...corners.map((c) => dot(c, normal)));
    const on = corners.filter((c) => dot(c, normal) > top - 1e-9);
    const mid = on.reduce<Vec3>((m, c) => [m[0] + c[0] / on.length, m[1] + c[1] / on.length, m[2] + c[2] / on.length], [0, 0, 0]);
    const u = minus(on[0], mid), v = cross(normal, u), angle = (c: Vec3) => Math.atan2(dot(minus(c, mid), v), dot(minus(c, mid), u));
    const ring = [...on].sort((a, b) => angle(a) - angle(b));
    return { normal, offset: top, triangles: ring.slice(1, -1).map((c, i): [Vec3, Vec3, Vec3] => [ring[0], c, ring[i + 2]]) };
  });
  return { faces, reach: [0, 1, 2].map((i) => Math.max(...corners.map((c) => Math.abs(c[i])))) as Vec3 };
}

const v = (a: Vec3) => `vec3(${a.map((x) => x.toFixed(9)).join(', ')})`;
/**
 * GLSL for a solid of corner radius r: inside, the nearest face plane; outside, the nearest triangle of the faces
 * the point is in front of (the nearest point of the surface is always on one of those).
 */
export const solidGlsl = (name: string, r: string) => {
  const lines = solid(name).faces.map(({ normal, offset, triangles }) => `e = dot(p, ${v(normal)}) - r * ${offset.toFixed(9)}; k = max(k, e);
      if (e > 0.) d = min(d, ${triangles.map(([a, b, c]) => `toTriangle(p, r * ${v(a)}, r * ${v(b)}, r * ${v(c)})`).reduce((x, y) => `min(${x}, ${y})`)});`);
  return `float r = ${r}, k = -1e9, d = 1e9, e;\n      ${lines.join('\n      ')}\n      return k > 0. ? d : k;`;
};
