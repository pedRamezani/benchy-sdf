export interface Grid { values: Float32Array; dim: [number, number, number]; start: [number, number, number]; voxel: number }
export interface Mesh { positions: Float32Array; triangles: Uint32Array }

/** The six tetrahedra around a cube's main diagonal, as corner codes (bit 0 = x, 1 = y, 2 = z). */
const TETS = ([[1, 2, 4], [2, 4, 1], [4, 1, 2], [2, 1, 4], [1, 4, 2], [4, 2, 1]] as const).map(([a, b], i) => {
  const t = [0, a, a | b, 7];
  return i < 3 ? t : [t[1], t[0], t[2], t[3]]; // the odd permutations are mirrored; swap to keep one orientation
});
/** For one vertex i, the other three in the order that keeps the permutation even. */
const REST = [[1, 2, 3], [0, 3, 2], [0, 1, 3], [0, 2, 1]];
/** For two vertices inside: the pair, then the two outside, again even. */
const PAIRS: Record<number, number[]> = { 3: [0, 1, 2, 3], 5: [0, 2, 3, 1], 9: [0, 3, 1, 2], 6: [1, 2, 0, 3], 10: [1, 3, 2, 0], 12: [2, 3, 0, 1] };

/**
 * Marching tetrahedra. Unlike marching cubes it has no ambiguous cases, so the result is always closed.
 * Vertices are shared by keying each on the grid edge it sits on.
 */
export function mesh({ values, dim: [nx, ny, nz], start, voxel }: Grid): Mesh {
  const at = new Map<number, number>(), pos: number[] = [], tri: number[] = [], eps = voxel * 1e-3;
  const value = (n: number) => { const v = values[n]; return Math.abs(v) < eps ? (v < 0 || Object.is(v, -0) ? -eps : eps) : v; };
  const step = [0, 1, nx, nx + 1, nx * ny, nx * ny + 1, nx * ny + nx, nx * ny + nx + 1];
  const vertex = (cube: number, a: number, b: number) => {
    const lo = Math.min(a, b), hi = Math.max(a, b), n = cube + step[lo], key = n * 8 + (hi ^ lo);
    let id = at.get(key);
    if (id === undefined) {
      const v0 = value(n), v1 = value(cube + step[hi]), t = v0 / (v0 - v1), d = hi ^ lo;
      const x = n % nx, y = Math.floor(n / nx) % ny, z = Math.floor(n / (nx * ny));
      at.set(key, (id = pos.length / 3));
      pos.push(start[0] + (x + (d & 1 ? t : 0)) * voxel, start[1] + (y + (d & 2 ? t : 0)) * voxel, start[2] + (z + (d & 4 ? t : 0)) * voxel);
    }
    return id;
  };
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0, c = (z * ny + y) * nx; x < nx - 1; x++, c++) {
    let mask = 0;
    for (let i = 0; i < 8; i++) if (value(c + step[i]) < 0) mask |= 1 << i;
    if (mask === 0 || mask === 255) continue;
    for (const t of TETS) {
      let m = 0;
      for (let i = 0; i < 4; i++) if (mask & (1 << t[i])) m |= 1 << i;
      if (m === 0 || m === 15) continue;
      const pair = PAIRS[m];
      if (pair) {
        const [i, j, k, l] = pair.map((q) => t[q]);
        const a = vertex(c, i, k), b = vertex(c, i, l), d = vertex(c, j, l), e = vertex(c, j, k);
        tri.push(a, b, d, a, d, e);
      } else {
        const solo = m === 1 || m === 14 ? 0 : m === 2 || m === 13 ? 1 : m === 4 || m === 11 ? 2 : 3;
        const [a, b, d] = REST[solo].map((q) => vertex(c, t[solo], t[q]));
        if (m === 1 << solo) tri.push(a, b, d); else tri.push(a, d, b);
      }
    }
  }
  return { positions: new Float32Array(pos), triangles: new Uint32Array(tri) };
}

/** Volume in mm³ and centre of mass in the shape's own mm, as SDF.mass() gives them. */
export interface Stats { triangles: number; size: [number, number, number]; volume: number; center: [number, number, number] }

/** Binary STL in mm, centred with the lowest point on the bed. */
export function stl({ positions: p, triangles: t }: Mesh): { file: ArrayBuffer; stats: Stats } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) { lo[i % 3] = Math.min(lo[i % 3], p[i]); hi[i % 3] = Math.max(hi[i % 3], p[i]); }
  const shift = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]], n = t.length / 3;
  const file = new ArrayBuffer(84 + 50 * n), view = new DataView(file);
  new Uint8Array(file).set(new TextEncoder().encode('benchysdf, units mm'));
  view.setUint32(80, n, true);
  let volume = 0;
  const moment = [0, 0, 0];
  for (let i = 0, o = 84; i < n; i++, o += 50) {
    const v = [0, 1, 2].map((k) => [0, 1, 2].map((a) => p[t[i * 3 + k] * 3 + a] - shift[a])), [a, b, c] = v;
    const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]);
    const q = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...q) || 1;
    const v6 = (a[0] * q[0] + a[1] * q[1] + a[2] * q[2]) / 6;
    volume += v6;
    for (let k = 0; k < 3; k++) moment[k] += (v6 * (a[k] + b[k] + c[k])) / 4;
    [...q.map((x) => x / l), ...a, ...b, ...c].forEach((x, k) => view.setFloat32(o + k * 4, x, true));
  }
  return { file, stats: { triangles: n, size: hi.map((x, i) => x - lo[i]) as Stats['size'], volume, center: moment.map((m, k) => m / (volume || 1) + shift[k]) as Stats['center'] } };
}
