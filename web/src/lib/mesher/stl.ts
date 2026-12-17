import { type Mesh } from './grid';

export interface Stats { triangles: number; size: [number, number, number]; volume: number; center: [number, number, number] }

/** Binary STL in mm, centred with the lowest point on the bed. */
export function stl({ positions: p, triangles: t }: Mesh): { file: ArrayBuffer; stats: Stats } {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const i of t) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[i * 3 + a]); hi[a] = Math.max(hi[a], p[i * 3 + a]); }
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
