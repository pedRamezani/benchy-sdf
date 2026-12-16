import { MeshoptSimplifier } from 'meshoptimizer';

type Vec3 = [number, number, number];
export interface Grid { values: Float32Array; dim: Vec3; start: Vec3; voxel: number }
export interface Mesh { positions: Float32Array; triangles: Uint32Array }

/** The six tetrahedra around a cube's main diagonal, as corner codes (bit 0 = x, 1 = y, 2 = z). */
const TETS = [[1, 2], [2, 4], [4, 1], [2, 1], [1, 4], [4, 2]].map(([a, b]) => [0, a, a | b, 7]);
/** The two other axes, in the order that makes (a, b, c) right-handed. */
const OTHER = [[1, 2], [2, 0], [0, 1]];

/**
 * Field values on the nodes of a grid, known everywhere or only near the surface. Values are never exactly 0,
 * so every node is either in or out.
 */
export interface Lattice {
  dim: Vec3; start: Vec3; voxel: number;
  at(x: number, y: number, z: number): number;
  /** Calls back with every node whose value is known, its value and those of the next nodes along x, y and z (NaN past the end). */
  each(visit: (x: number, y: number, z: number, v: number, vx: number, vy: number, vz: number) => void): void;
}

const away = (v: number, eps: number) => (Math.abs(v) < eps ? (v < 0 || Object.is(v, -0) ? -eps : eps) : v);

/** A grid known everywhere. */
export function dense({ values, dim, start, voxel }: Grid): Lattice {
  const [nx, ny, nz] = dim, eps = voxel * 1e-3;
  return {
    dim, start, voxel,
    at: (x, y, z) => away(values[x + nx * (y + ny * z)], eps),
    each(visit) {
      for (let z = 0, n = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, n++) {
        visit(x, y, z, away(values[n], eps), x < nx - 1 ? away(values[n + 1], eps) : NaN, y < ny - 1 ? away(values[n + nx], eps) : NaN, z < nz - 1 ? away(values[n + nx * ny], eps) : NaN);
      }
    }
  };
}

/** How many fine cells a coarse cell holds along each axis; `sparse` counts on it being 4. */
export const FINE = 4;

/**
 * The cells of a coarse grid that the surface may pass, as coarse node numbers: those with a corner closer to the
 * surface than the cell is long diagonally, and the ones after them, which hold the nodes on their far faces.
 */
export function blocks({ values, dim: [nx, ny, nz], voxel }: Grid): Uint32Array {
  const near = new Uint8Array(nx * ny * nz), reach = voxel * Math.sqrt(3) * 1.1, list: number[] = [];
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    const n = x + nx * (y + ny * z);
    let close = false;
    for (let i = 0; i < 8 && !close; i++) close = Math.abs(values[n + (i & 1) + (i & 2 ? nx : 0) + (i & 4 ? nx * ny : 0)]) < reach;
    if (close) for (let i = 0; i < 8; i++) near[n + (i & 1) + (i & 2 ? nx : 0) + (i & 4 ? nx * ny : 0)] = 1;
  }
  for (let n = 0; n < near.length; n++) if (near[n]) list.push(n);
  return new Uint32Array(list);
}

/** A grid FINE times finer than `coarse`, known in the given blocks: `values` has FINE³ per block, x fastest. */
export function sparse(coarse: Grid, list: Uint32Array, values: Float32Array): Lattice {
  const [nx, ny, nz] = coarse.dim, voxel = coarse.voxel / FINE, eps = voxel * 1e-3, slot = new Int32Array(nx * ny * nz).fill(-1);
  list.forEach((n, i) => (slot[n] = i));
  const dim = coarse.dim.map((n) => (n - 1) * FINE + 1) as Vec3, [dx, dy, dz] = dim;
  // FINE is 4: block and place in it are bits of the fine node number.
  const at = (x: number, y: number, z: number) => {
    const s = slot[(x >> 2) + nx * ((y >> 2) + ny * (z >> 2))];
    if (s >= 0) return away(values[(s << 6) | (x & 3) | ((y & 3) << 2) | ((z & 3) << 4)], eps);
    // Far from the surface: the nearest coarse node has the right sign.
    const cx = Math.min(nx - 1, (x + 2) >> 2), cy = Math.min(ny - 1, (y + 2) >> 2), cz = Math.min(nz - 1, (z + 2) >> 2);
    return away(coarse.values[cx + nx * (cy + ny * cz)], eps);
  };
  return {
    dim, start: coarse.start, voxel, at,
    each(visit) {
      for (let b = 0; b < list.length; b++) {
        const n = list[b], bx = (n % nx) * FINE, by = (Math.floor(n / nx) % ny) * FINE, bz = Math.floor(n / (nx * ny)) * FINE, o = b << 6;
        for (let k = 0; k < FINE; k++) for (let j = 0; j < FINE; j++) for (let i = 0; i < FINE; i++) {
          const x = bx + i, y = by + j, z = bz + k, q = o | i | (j << 2) | (k << 4);
          if (x >= dx || y >= dy || z >= dz) continue;
          visit(x, y, z, away(values[q], eps),
            x === dx - 1 ? NaN : i < 3 ? away(values[q + 1], eps) : at(x + 1, y, z),
            y === dy - 1 ? NaN : j < 3 ? away(values[q + 4], eps) : at(x, y + 1, z),
            z === dz - 1 ? NaN : k < 3 ? away(values[q + 16], eps) : at(x, y, z + 1));
        }
      }
    }
  };
}

/** Where the first corner of each block is, in mm, for sampling them. */
export function corners(coarse: Grid, list: Uint32Array): Float32Array {
  const [nx, ny] = coarse.dim, out = new Float32Array(list.length * 3);
  list.forEach((n, i) => out.set([n % nx, Math.floor(n / nx) % ny, Math.floor(n / (nx * ny))].map((q, k) => coarse.start[k] + q * coarse.voxel), i * 3));
  return out;
}

/**
 * For each of the 256 ways the corners of a cell can be in or out: which piece of surface each crossed cell edge
 * (corner * 3 + axis) belongs to, -1 where none crosses. Pieces join inside six tetrahedra around the cell's main diagonal, so two
 * cells that share a face always agree on how the surface runs through it, and a cell holding two separate bits of
 * surface gets a vertex for each: the result stays manifold.
 */
const PIECES = Array.from({ length: 256 }, (_, mask) => {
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
export function crossings({ dim, start, voxel, each }: Lattice): { edges: Uint32Array; points: Float32Array } {
  const [nx, ny] = dim, edges: number[] = [], points: number[] = [];
  if (dim[0] * dim[1] * dim[2] * 3 >= 2 ** 32) throw new Error('the shape is too large for this detail; choose a coarser one');
  const cross = (x: number, y: number, z: number, a: number, v0: number, v1: number) => {
    if (!(v0 < 0 !== v1 < 0) || Number.isNaN(v1)) return;
    const t = v0 / (v0 - v1);
    edges.push((x + nx * (y + ny * z)) * 3 + a);
    points.push(start[0] + (x + (a === 0 ? t : 0)) * voxel, start[1] + (y + (a === 1 ? t : 0)) * voxel, start[2] + (z + (a === 2 ? t : 0)) * voxel);
  };
  each((x, y, z, v, vx, vy, vz) => { cross(x, y, z, 0, v, vx); cross(x, y, z, 1, v, vy); cross(x, y, z, 2, v, vz); });
  return { edges: new Uint32Array(edges), points: new Float32Array(points) };
}

/** Numbers for keys, in a table that stays small and fast with millions of them. */
class Ids {
  private keys = new Float64Array(1 << 16).fill(-1);
  private ids = new Int32Array(1 << 16);
  size = 0;
  get(key: number, make: boolean): number {
    const mask = this.keys.length - 1;
    let i = (Math.imul(key | 0, 0x9e3779b1) ^ Math.imul(Math.floor(key / 4294967296), 0x85ebca6b)) & mask;
    while (this.keys[i] !== -1) { if (this.keys[i] === key) return this.ids[i]; i = (i + 1) & mask; }
    if (!make) return -1;
    this.keys[i] = key; this.ids[i] = this.size++;
    if (this.size * 2 > this.keys.length) this.grow();
    return this.size - 1;
  }
  private grow() {
    const keys = this.keys, ids = this.ids;
    this.keys = new Float64Array(keys.length * 2).fill(-1); this.ids = new Int32Array(keys.length * 2);
    const mask = this.keys.length - 1;
    for (let j = 0; j < keys.length; j++) if (keys[j] !== -1) {
      let i = (Math.imul(keys[j] | 0, 0x9e3779b1) ^ Math.imul(Math.floor(keys[j] / 4294967296), 0x85ebca6b)) & mask;
      while (this.keys[i] !== -1) i = (i + 1) & mask;
      this.keys[i] = keys[j]; this.ids[i] = ids[j];
    }
  }
  /** Every key with its number. */
  *entries(): Generator<[number, number]> { for (let i = 0; i < this.keys.length; i++) if (this.keys[i] !== -1) yield [this.keys[i], this.ids[i]]; }
}

/** A Float64Array that grows. */
class Sums {
  data = new Float64Array(1 << 16);
  ensure(n: number) { if (n > this.data.length) { const d = new Float64Array(Math.max(n, this.data.length * 2)); d.set(this.data); this.data = d; } }
}

/** Eigenvalues and eigenvectors (columns of q) of a symmetric 3x3 matrix, by Jacobi rotations. */
function eigen(m: number[]): { w: number[]; q: number[] } {
  const a = m.slice(), q = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 12; sweep++) {
    const off = a[1] ** 2 + a[2] ** 2 + a[5] ** 2;
    if (off < 1e-20 * (a[0] ** 2 + a[4] ** 2 + a[8] ** 2 + 1e-30)) break;
    for (const [p, r] of [[0, 1], [0, 2], [1, 2]]) {
      const apr = a[p * 3 + r];
      if (Math.abs(apr) < 1e-30) continue;
      const theta = (a[r * 3 + r] - a[p * 3 + p]) / (2 * apr);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { // a = J^T a J
        const akp = a[k * 3 + p], akr = a[k * 3 + r];
        a[k * 3 + p] = c * akp - s * akr; a[k * 3 + r] = s * akp + c * akr;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p * 3 + k], ark = a[r * 3 + k];
        a[p * 3 + k] = c * apk - s * ark; a[r * 3 + k] = s * apk + c * ark;
      }
      for (let k = 0; k < 3; k++) {
        const qkp = q[k * 3 + p], qkr = q[k * 3 + r];
        q[k * 3 + p] = c * qkp - s * qkr; q[k * 3 + r] = s * qkp + c * qkr;
      }
    }
  }
  return { w: [a[0], a[4], a[8]], q };
}

/**
 * For each of the 256 ways the corners of a cell can be in or out: a bit for each face (axis * 2 + far side) whose
 * corners are in and out by turns. Through such a face the surface passes twice.
 */
const TWICE = Array.from({ length: 256 }, (_, mask) => {
  let bits = 0;
  for (let k = 0; k < 3; k++) for (let side = 0; side < 2; side++) {
    // The face's corners in order: the first and last are the ends of the diagonal the tetrahedra use.
    const [c0, c1, c2, c3] = [0, 1, 2, 3, 4, 5, 6, 7].filter((c) => ((c >> k) & 1) === side).map((c) => (mask >> c) & 1);
    if (c0 === c3 && c1 === c2 && c0 !== c1) bits |= 1 << (k * 2 + side);
  }
  return bits;
});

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
