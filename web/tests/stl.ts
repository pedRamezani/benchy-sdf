/** Small STL files for the tests. */
export type Tri = number[][];
export const binary = (tris: Tri[]): Uint8Array => {
  const out = new Uint8Array(84 + 50 * tris.length), v = new DataView(out.buffer);
  v.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.flat().forEach((x, k) => v.setFloat32(84 + 50 * i + 12 + 4 * k, x, true)));
  return out;
};
export const cube = (s: number, at = [0, 0, 0]): Tri[] => {
  const p = (i: number) => [i & 1, (i >> 1) & 1, i >> 2].map((x, a) => at[a] + x * s);
  return [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]].map((t) => t.map(p));
};
export const ball = (r: number, n = 48): Tri[] => {
  const p = (i: number, j: number) => { const a = (2 * Math.PI * (i % n)) / n, b = (Math.PI * j) / n, s = j % n ? Math.sin(b) : 0; return [r * s * Math.cos(a), r * s * Math.sin(a), r * Math.cos(b)]; };
  const out: Tri[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push([p(i, j), p(i, j + 1), p(i + 1, j + 1)], [p(i, j), p(i + 1, j + 1), p(i + 1, j)]);
  return out;
};
