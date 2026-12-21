import { type Mesh } from './grid';

export interface Stats { triangles: number; size: [number, number, number]; volume: number; center: [number, number, number] }

/** The mesh's bounds, and what to take from every point so it is centred with the lowest point on the bed. */
export function bed({ positions: p, triangles: t }: Mesh) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of t) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[i * 3 + a]); hi[a] = Math.max(hi[a], p[i * 3 + a]); }
  return { lo, hi, shift: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]] };
}

/** Size, volume and centre of mass in mm. The centre is where it was in the shape, as `SDF.mass()` gives it. */
export function measure(mesh: Mesh): Stats {
  const { lo, hi, shift } = bed(mesh), n = mesh.triangles.length / 3;
  let volume = 0;
  const moment = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const [a, b, c] = corners(mesh, i, shift);
    const v6 = (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    volume += v6;
    for (let k = 0; k < 3; k++) moment[k] += (v6 * (a[k] + b[k] + c[k])) / 4;
  }
  return { triangles: n, size: hi.map((x, i) => x - lo[i]) as Stats['size'], volume, center: moment.map((m, k) => m / (volume || 1) + shift[k]) as Stats['center'] };
}

/** Binary STL in mm, centred with the lowest point on the bed. */
export function stl(mesh: Mesh): { file: ArrayBuffer; stats: Stats } {
  const { shift } = bed(mesh), n = mesh.triangles.length / 3;
  const file = new ArrayBuffer(84 + 50 * n), view = new DataView(file);
  new Uint8Array(file).set(new TextEncoder().encode('benchysdf, units mm'));
  view.setUint32(80, n, true);
  for (let i = 0, o = 84; i < n; i++, o += 50) {
    const [a, b, c] = corners(mesh, i, shift);
    const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]);
    const q = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...q) || 1;
    [...q.map((x) => x / l), ...a, ...b, ...c].forEach((x, k) => view.setFloat32(o + k * 4, x, true));
  }
  return { file, stats: measure(mesh) };
}

/** The three corners of triangle `i`, less `shift`. */
const corners = ({ positions: p, triangles: t }: Mesh, i: number, shift: number[]) => [0, 1, 2].map((k) => [0, 1, 2].map((a) => p[t[i * 3 + k] * 3 + a] - shift[a]));
