import { MeshoptSimplifier } from 'meshoptimizer';
import { type Mesh } from './grid';

/**
 * Without pairs of triangles on the same three corners. Merging triangles can squeeze a part thinner than the
 * tolerance flat into such a fin, which encloses nothing; the rest of the surface is closed without it.
 */
export function withoutFins(t: Uint32Array): Uint32Array {
  const seen = new Map<string, number>(), drop = new Uint8Array(t.length / 3);
  for (let i = 0; i < t.length / 3; i++) {
    const key = [t[i * 3], t[i * 3 + 1], t[i * 3 + 2]].sort((x, y) => x - y).join();
    const other = seen.get(key);
    if (other === undefined) seen.set(key, i);
    else { drop[i] = drop[other] = 1; seen.delete(key); }
  }
  return t.filter((_, k) => !drop[Math.floor(k / 3)]);
}

/**
 * Without triangles whose three corners lie on one line. Merging leaves a few on flat faces, where the error it
 * measures stays 0; they enclose no area, and slicers count them as broken facets. The corner in the middle of such a
 * sliver lies on its long side, so turning that side to end at the middle corner instead splits the triangle beyond it
 * there: two triangles in place of two, on the same surface, and the mesh stays closed.
 */
export function withoutSlivers(positions: Float32Array, t: Uint32Array): Uint32Array {
  const out = t.slice(), n = out.length / 3, key = (a: number, b: number) => a * 2 ** 26 + b, side = new Map<number, number>();
  const P = (v: number) => [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
  const normal = (a: number, b: number, c: number) => {
    const [p, q, r] = [P(a), P(b), P(c)], e = q.map((x, k) => x - p[k]), f = r.map((x, k) => x - p[k]);
    return [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
  };
  const length = (a: number, b: number) => Math.hypot(...P(a).map((x, k) => x - P(b)[k]));
  // A sliver: no higher than a ten-thousandth of its long side. Lower ones can come out flat once the STL moves the
  // corners and rounds them to float32, and turning one moves the surface by no more than that height.
  const thin = (i: number) => {
    const [a, b, c] = [out[i * 3], out[i * 3 + 1], out[i * 3 + 2]], long = Math.max(length(a, b), length(b, c), length(c, a));
    return Math.hypot(...normal(a, b, c)) <= 1e-4 * long * long;
  };
  const enter = (i: number) => { for (let k = 0; k < 3; k++) side.set(key(out[i * 3 + k], out[i * 3 + ((k + 1) % 3)]), i); };
  for (let i = 0; i < n; i++) enter(i);
  for (let pass = 0; pass < 8; pass++) {
    let turned = 0;
    for (let i = 0; i < n; i++) {
      if (!thin(i)) continue;
      // p q is the long side, r the corner between them; o the triangle beyond, with s its far corner.
      const v = [out[i * 3], out[i * 3 + 1], out[i * 3 + 2]], k = [0, 1, 2].reduce((m, j) => (length(v[j], v[(j + 1) % 3]) > length(v[m], v[(m + 1) % 3]) ? j : m), 0);
      const p = v[k], q = v[(k + 1) % 3], r = v[(k + 2) % 3], o = side.get(key(q, p));
      if (o === undefined) continue;
      const s = [out[o * 3], out[o * 3 + 1], out[o * 3 + 2]].find((x) => x !== p && x !== q);
      if (s === undefined || side.has(key(r, s)) || side.has(key(s, r))) continue;
      const before = normal(q, p, s), [m, w] = [normal(p, s, r), normal(s, q, r)];
      if (m.reduce((x, y, j) => x + y * before[j], 0) <= 0 || w.reduce((x, y, j) => x + y * before[j], 0) <= 0) continue;
      for (const [a, b] of [[p, q], [q, r], [r, p], [q, p], [p, s], [s, q]]) side.delete(key(a, b));
      out.set([p, s, r], i * 3); out.set([s, q, r], o * 3);
      enter(i); enter(o);
      turned++;
    }
    if (!turned) break;
  }
  return out;
}

/** The corners of edges not used exactly once each way; none when the surface is closed and manifold. */
export function trouble(t: Uint32Array): number[] {
  const count = new Map<number, number>(), key = (a: number, b: number) => a * 2 ** 26 + b, out = new Set<number>();
  for (let i = 0; i < t.length; i += 3) for (let k = 0; k < 3; k++) {
    const s = key(t[i + k], t[i + ((k + 1) % 3)]);
    count.set(s, (count.get(s) ?? 0) + 1);
  }
  for (const [s, n] of count) {
    const a = Math.floor(s / 2 ** 26), b = s % 2 ** 26;
    if (n !== 1 || count.get(key(b, a)) !== 1) { out.add(a); out.add(b); }
  }
  return [...out];
}

/**
 * Fewer triangles where that moves the surface less than `tolerance` mm, which flat and gently curved parts allow
 * most. Where merging would press two sheets of surface into one edge, the vertices around it stay where they are.
 * If that does not help, the mesh comes back as it was.
 */
export async function merge({ positions, triangles }: Mesh, tolerance: number): Promise<Uint32Array> {
  await MeshoptSimplifier.ready;
  const n = positions.length / 3, lock = new Uint8Array(n), reach = (100 * tolerance) ** 2;
  for (let round = 0; round < 4; round++) {
    const [merged] = MeshoptSimplifier.simplifyWithAttributes(triangles, positions, 3, new Float32Array(0), 0, [], lock, 0, tolerance, ['ErrorAbsolute']);
    const out = withoutSlivers(positions, withoutFins(merged)), bad = trouble(out);
    if (!bad.length) return out;
    for (const b of bad) for (let i = 0; i < n; i++) {
      const dx = positions[i * 3] - positions[b * 3], dy = positions[i * 3 + 1] - positions[b * 3 + 1], dz = positions[i * 3 + 2] - positions[b * 3 + 2];
      if (dx * dx + dy * dy + dz * dz < reach) lock[i] = 1;
    }
  }
  return triangles;
}

/** Volume in mm³ and centre of mass in the shape's own mm, as SDF.mass() gives them. */
