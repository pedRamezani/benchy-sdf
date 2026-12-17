import { OTHER, PIECES, TWICE } from './cells';
import { type Lattice, type Mesh } from './grid';
import { eigen, Ids, Sums } from './numbers';

/**
 * Dual contouring: one vertex for every piece of surface in a cell, where the planes through its crossings meet best,
 * so sharp edges and corners stay sharp. `probes` holds value and gradient of the field at each crossing guess.
 */
export function contour({ dim: [nx, ny], start, voxel, at }: Lattice, edges: Uint32Array, points: Float32Array, probes: Float32Array): Mesh {
  const m = edges.length, cell = new Ids(), sums = new Sums(), known = new Ids(), unit = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  // Which corners of a cell are inside, worked out once per cell and kept as that plus 1, so 0 means not yet.
  let masks = new Uint16Array(1 << 16);
  const maskOf = (x: number, y: number, z: number) => {
    const id = known.get(x + nx * (y + ny * z), true);
    if (id >= masks.length) { const grown = new Uint16Array(masks.length * 2); grown.set(masks); masks = grown; }
    if (!masks[id]) {
      let k = 0;
      for (let i = 0; i < 8; i++) if (at(x + (i & 1), y + ((i >> 1) & 1), z + ((i >> 2) & 1)) < 0) k |= 1 << i;
      masks[id] = k + 1;
    }
    return masks[id] - 1;
  };
  // For every crossed edge, the four cells around it in turn about its axis: their vertices and in-out corners.
  const ids = new Int32Array(m * 4), sides = new Uint8Array(m), surface = new Float64Array(m * 3);
  for (let i = 0; i < m; i++) {
    const e = edges[i], n = Math.floor(e / 3), a = e % 3, [b, c] = OTHER[a];
    const p = [n % nx, Math.floor(n / nx) % ny, Math.floor(n / (nx * ny))];
    const around = [p, p.map((x, k) => x - unit[b][k]), p.map((x, k) => x - unit[b][k] - unit[c][k]), p.map((x, k) => x - unit[c][k])];
    const corner = [0, 1 << b, (1 << b) | (1 << c), 1 << c];
    const cellMasks = around.map((q) => maskOf(q[0], q[1], q[2]));
    // Side j goes through the face between cells j and j + 1: the near b face of cell 0, the near c face of cell 1,
    // the far b face of cell 2 and the far c face of cell 3.
    const faces = [b * 2, c * 2, b * 2 + 1, c * 2 + 1];
    for (let j = 0; j < 4; j++) if (TWICE[cellMasks[j]] & (1 << faces[j])) sides[i] |= 1 << j;
    // The guess is only on the surface where the field is straight between the nodes: step onto it along the gradient.
    const q = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]];
    const f = probes[i * 4], g = [probes[i * 4 + 1], probes[i * 4 + 2], probes[i * 4 + 3]], len = Math.hypot(...g);
    if (len > 0) for (let k = 0; k < 3; k++) q[k] -= (Math.max(-voxel, Math.min(voxel, f / len)) * g[k]) / len;
    const normal = len > 0 ? g.map((x) => x / len) : unit[a].map((x) => (cellMasks[0] & 1 ? x : -x));
    surface.set(q, i * 3);
    const [x, y, z] = normal;
    for (let j = 0; j < 4; j++) {
      const r = around[j], id = cell.get((r[0] + nx * (r[1] + ny * r[2])) * 4 + PIECES[cellMasks[j]][corner[j] * 3 + a], true), o = id * 13;
      ids[i * 4 + j] = id;
      sums.ensure(o + 13);
      const s = sums.data, u = q[0] - (start[0] + r[0] * voxel), v = q[1] - (start[1] + r[1] * voxel), w = q[2] - (start[2] + r[2] * voxel), d = x * u + y * v + z * w;
      s[o] += x * x; s[o + 1] += x * y; s[o + 2] += x * z; s[o + 3] += y * y; s[o + 4] += y * z; s[o + 5] += z * z;
      s[o + 6] += x * d; s[o + 7] += y * d; s[o + 8] += z * d;
      s[o + 9] += u; s[o + 10] += v; s[o + 11] += w; s[o + 12]++;
    }
    if (!(cellMasks[0] & 1)) sides[i] |= 16; // the edge starts outside: the quad faces the other way
  }
  const pos: number[] = new Array(cell.size * 3);
  for (const [c, id] of cell.entries()) {
    const o = id * 13, s = sums.data.subarray(o, o + 13), k = s[12], mass = [s[9] / k, s[10] / k, s[11] / k];
    const A = [s[0], s[1], s[2], s[1], s[3], s[4], s[2], s[4], s[5]];
    const r = [0, 1, 2].map((i) => s[6 + i] - (A[i * 3] * mass[0] + A[i * 3 + 1] * mass[1] + A[i * 3 + 2] * mass[2]));
    const { w, q } = eigen(A), top = Math.max(...w.map(Math.abs)), x = mass.slice();
    for (let j = 0; j < 3; j++) {
      if (Math.abs(w[j]) < 0.1 * top) continue; // a direction the planes do not pin down: stay at the middle of the crossings
      const u = [q[j], q[3 + j], q[6 + j]], t = (u[0] * r[0] + u[1] * r[1] + u[2] * r[2]) / w[j];
      for (let i = 0; i < 3; i++) x[i] += u[i] * t;
    }
    const n = Math.floor(c / 4), base = [n % nx, Math.floor(n / nx) % ny, Math.floor(n / (nx * ny))];
    // Just inside its own cell, so vertices of neighbouring cells never fall on the same spot of a file.
    for (let i = 0; i < 3; i++) pos[id * 3 + i] = start[i] + (base[i] + Math.min(0.999, Math.max(0.001, x[i] / voxel))) * voxel;
  }
  // One quad around every crossed edge, facing away from the inside. Where the surface goes through a cell face twice
  // as a tube, the two cells there may see one piece each, whose vertices would be joined twice. Then each pass gets a
  // vertex of its own on the face, between its two crossings. Passes are told apart by the corner off the diagonal
  // that they cut off: for sides 0 and 3 that is the far end of the edge, for sides 1 and 2 the near end.
  const pair = (x: number, y: number) => Math.min(x, y) * 2 ** 26 + Math.max(x, y), twice = new Map<number, number>();
  for (let i = 0; i < m; i++) for (let j = 0; j < 4; j++) if (sides[i] & (1 << j)) {
    const k = pair(ids[i * 4 + j], ids[i * 4 + ((j + 1) % 4)]);
    twice.set(k, (twice.get(k) ?? 0) + 1);
  }
  const extra = new Map<string, number>(), more: number[] = [], tri = new Uint32Array(m * 6 + 64), P = (i: number) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  let t = 0;
  const spare: number[] = [];
  const normal = (a: number[], b: number[], c: number[]) => {
    const e = b.map((x, k) => x - a[k]), f = c.map((x, k) => x - a[k]);
    return [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
  };
  const bend = (a: number[], b: number[]) => (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b) || 1);
  for (let i = 0; i < m; i++) {
    const q = [ids[i * 4], ids[i * 4 + 1], ids[i * 4 + 2], ids[i * 4 + 3]], n = Math.floor(edges[i] / 3);
    let ring = q;
    if (sides[i] & 15) {
      ring = [];
      for (let j = 0; j < 4; j++) {
        ring.push(q[j]);
        if (!(sides[i] & (1 << j)) || (twice.get(pair(q[j], q[(j + 1) % 4])) ?? 0) < 3) continue;
        const name = `${pair(q[j], q[(j + 1) % 4])}:${j === 0 || j === 3 ? n + [1, nx, nx * ny][edges[i] % 3] : n}`;
        let id = extra.get(name);
        if (id === undefined) { extra.set(name, (id = cell.size + more.length / 4)); more.push(0, 0, 0, 0); }
        const o = (id - cell.size) * 4;
        for (let k = 0; k < 3; k++) more[o + k] += surface[i * 3 + k];
        more[o + 3]++;
        ring.push(id);
      }
    }
    if (sides[i] & 16) ring = ring.slice().reverse();
    if (ring.length === 4) { // a plain quad: split along the diagonal that bends least
      const [p0, p1, p2, p3] = ring.map(P);
      tri.set(bend(normal(p0, p1, p2), normal(p0, p2, p3)) >= bend(normal(p0, p1, p3), normal(p1, p2, p3)) ? [ring[0], ring[1], ring[2], ring[0], ring[2], ring[3]] : [ring[0], ring[1], ring[3], ring[1], ring[2], ring[3]], t);
      t += 6;
    } else {
      const first = ring.findIndex((id) => id >= cell.size);
      for (let k = 1; k < ring.length - 1; k++) spare.push(ring[first], ring[(first + k) % ring.length], ring[(first + k + 1) % ring.length]);
    }
  }
  for (let o = 0; o < more.length; o += 4) pos.push(more[o] / more[o + 3], more[o + 1] / more[o + 3], more[o + 2] / more[o + 3]);
  const all = new Uint32Array(t + spare.length);
  all.set(tri.subarray(0, t)); all.set(spare, t);
  return { positions: new Float32Array(pos), triangles: all };
}
