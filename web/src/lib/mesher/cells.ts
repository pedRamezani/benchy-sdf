/** Tables for the 256 ways the corners of a grid cell can be in or out. */

/** The six tetrahedra around a cube's main diagonal, as corner codes (bit 0 = x, 1 = y, 2 = z). */
export const TETS = [[1, 2], [2, 4], [4, 1], [2, 1], [1, 4], [4, 2]].map(([a, b]) => [0, a, a | b, 7]);
/** The two other axes, in the order that makes (a, b, c) right-handed. */
export const OTHER = [[1, 2], [2, 0], [0, 1]];
/**
 * For each of the 256 ways the corners of a cell can be in or out: which piece of surface each crossed cell edge
 * (corner * 3 + axis) belongs to, -1 where none crosses. Pieces join inside six tetrahedra around the cell's main diagonal, so two
 * cells that share a face always agree on how the surface runs through it, and a cell holding two separate bits of
 * surface gets a vertex for each: the result stays manifold.
 */
export const PIECES = Array.from({ length: 256 }, (_, mask) => {
  const parent = Array.from({ length: 64 }, (_, i) => i), find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const inside = (c: number) => (mask >> c) & 1;
  for (const t of TETS) {
    const crossed = [];
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (inside(t[i]) !== inside(t[j])) crossed.push(Math.min(t[i], t[j]) * 8 + Math.max(t[i], t[j]));
    for (const e of crossed) parent[find(e)] = find(crossed[0]);
  }
  const out = new Int8Array(24).fill(-1), names: number[] = [];
  for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) {
    const d = c | (1 << a);
    if (d === c || inside(c) === inside(d)) continue;
    const root = find(c * 8 + d);
    out[c * 3 + a] = names.includes(root) ? names.indexOf(root) : names.push(root) - 1;
  }
  return out;
});

/** Grid edges where the sign changes: node * 3 + axis, and where a straight line between the two values crosses 0. */
/**
 * For each of the 256 ways the corners of a cell can be in or out: a bit for each face (axis * 2 + far side) whose
 * corners are in and out by turns. Through such a face the surface passes twice.
 */
export const TWICE = Array.from({ length: 256 }, (_, mask) => {
  let bits = 0;
  for (let k = 0; k < 3; k++) for (let side = 0; side < 2; side++) {
    // The face's corners in order: the first and last are the ends of the diagonal the tetrahedra use.
    const [c0, c1, c2, c3] = [0, 1, 2, 3, 4, 5, 6, 7].filter((c) => ((c >> k) & 1) === side).map((c) => (mask >> c) & 1);
    if (c0 === c3 && c1 === c2 && c0 !== c1) bits |= 1 << (k * 2 + side);
  }
  return bits;
});
