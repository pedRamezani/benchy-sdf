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
    const out = withoutFins(merged), bad = trouble(out);
    if (!bad.length) return out;
    for (const b of bad) for (let i = 0; i < n; i++) {
      const dx = positions[i * 3] - positions[b * 3], dy = positions[i * 3 + 1] - positions[b * 3 + 1], dz = positions[i * 3 + 2] - positions[b * 3 + 2];
      if (dx * dx + dy * dy + dz * dz < reach) lock[i] = 1;
    }
  }
  return triangles;
}

/** Volume in mm³ and centre of mass in the shape's own mm, as SDF.mass() gives them. */
