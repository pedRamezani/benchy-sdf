import type { Vec3 } from './ops';

/** Samples per path handed to the shader. */
export const NODES = 128;
/** `knots`: how far along the path each of the points it was made from is. */
export interface Path { length: number; knots: number[]; position: Vec3[]; tangent: Vec3[]; up: Vec3[] }

const add = (a: Vec3, b: Vec3, k = 1) => a.map((x, i) => x + k * b[i]) as Vec3;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l) as Vec3; };

/** The same curve and frame as Path in src/benchysdf/path.py: a natural cubic spline, measured by length, turning as little as possible. */
export function path(P: Vec3[], nodes = NODES): Path {
  P = P.filter((p, i) => !i || Math.hypot(...add(p, P[i - 1], -1)) > 1e-9);
  const n = P.length - 1, h = P.slice(1).map((p, i) => Math.hypot(...add(p, P[i], -1)));
  // Second derivatives, zero at both ends, from the usual tridiagonal system.
  const M: Vec3[] = P.map(() => [0, 0, 0]), c = P.map(() => 0);
  const slope = (j: number) => add(P[j + 1], P[j], -1).map((x) => x / h[j]) as Vec3;
  for (let j = 1; j < n; j++) {
    const k = 2 * (h[j - 1] + h[j]) - h[j - 1] * c[j - 1], rhs = add(slope(j), slope(j - 1), -1);
    c[j] = h[j] / k;
    M[j] = rhs.map((x, a) => (6 * x - h[j - 1] * M[j - 1][a]) / k) as Vec3;
  }
  for (let j = n - 1; j > 0; j--) M[j] = add(M[j], M[j + 1], -c[j]);
  const pos: Vec3[] = [], vel: Vec3[] = [], s = [0];
  for (let j = 0; j <= 256 * n; j++) {
    const i = Math.min(Math.floor(j / 256), n - 1), v = j / 256 - i, u = 1 - v, w = h[i], m = slope(i);
    pos.push(P[i].map((x, a) => u * x + v * P[i + 1][a] + ((w * w) / 6) * ((u ** 3 - u) * M[i][a] + (v ** 3 - v) * M[i + 1][a])) as Vec3);
    vel.push(m.map((x, a) => x + (w / 6) * ((1 - 3 * u * u) * M[i][a] + (3 * v * v - 1) * M[i + 1][a])) as Vec3);
    if (j) s.push(s[j - 1] + Math.hypot(...add(pos[j], pos[j - 1], -1)));
  }
  const knots = s.filter((_, j) => j % 256 === 0), length = s.at(-1)!, position: Vec3[] = [], tangent: Vec3[] = [], up: Vec3[] = [];
  for (let i = 0, j = 0; i < nodes; i++) {
    const want = (i / (nodes - 1)) * length;
    while (j < s.length - 2 && s[j + 1] < want) j++;
    const t = (want - s[j]) / (s[j + 1] - s[j] || 1);
    position.push(add(pos[j], add(pos[j + 1], pos[j], -1), t));
    tangent.push(unit(add(vel[j], add(vel[j + 1], vel[j], -1), t)));
  }
  const flat = (r: Vec3, t: Vec3) => unit(add(r, t, -dot(r, t)));
  up.push(flat(Math.abs(tangent[0][2]) < 0.99 ? [0, 0, 1] : [-1, 0, 0], tangent[0]));
  for (let i = 1; i < nodes; i++) {
    let r = up[i - 1], t = tangent[i - 1];
    for (const first of [true, false]) {
      const w = add(first ? position[i] : tangent[i], first ? position[i - 1] : t, -1), k = dot(w, w);
      if (k > 1e-18) { r = add(r, w, (-2 * dot(w, r)) / k); t = add(t, w, (-2 * dot(w, t)) / k); }
    }
    up.push(flat(r, tangent[i]));
  }
  return { length, knots, position, tangent, up };
}

/** Whether a solid of this cross-section (sideways and up from the path) runs into itself in a tight bend. */
export function folds(c: Path, side: [number, number], up: [number, number]): boolean {
  const ds = c.length / (c.position.length - 1);
  return c.tangent.slice(1).some((t, i) => {
    const turn = add(t, c.tangent[i], -1), y = dot(turn, cross(c.up[i], c.tangent[i])), z = dot(turn, c.up[i]);
    return Math.max(...side.map((v) => v * y)) + Math.max(...up.map((v) => v * z)) > ds;
  });
}

/**
 * How far along the path the part `u` of the way from start to end of the span goes, as in SDF.follow(pin=True): the
 * points of the path are spread evenly over the span. Straight on beyond the ends, at the pace of the end pieces.
 */
export function pinned({ knots: k }: Path, u: number): number {
  const n = k.length - 1, f = Math.min(n, Math.max(0, u * n)), i = Math.min(Math.floor(f), n - 1);
  if (u < 0) return u * n * (k[1] - k[0]);
  if (u > 1) return k[n] + (u - 1) * n * (k[n] - k[n - 1]);
  return k[i] + (f - i) * (k[i + 1] - k[i]);
}

/** A point given as (distance along x from lo, sideways, up) carried onto the path, as in SDF.follow(). */
export function carry(c: Path, s: number, y: number, z: number): Vec3 {
  const t = Math.min(c.length, Math.max(0, s)), f = (t / c.length) * (c.position.length - 1), i = Math.min(Math.floor(f), c.position.length - 2);
  const at = (v: Vec3[]) => add(v[i], add(v[i + 1], v[i], -1), f - i), T = unit(at(c.tangent)), U = unit(at(c.up));
  return add(add(add(at(c.position), T, s - t), cross(U, T), y), U, z);
}
