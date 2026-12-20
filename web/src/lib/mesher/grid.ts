/** Grids of field values: known everywhere, or only in blocks near the surface, and where the surface crosses them. */

export type Vec3 = [number, number, number];
export interface Grid { values: Float32Array; dim: Vec3; start: Vec3; voxel: number }
export interface Mesh { positions: Float32Array; triangles: Uint32Array }

/**
 * Field values on the nodes of a grid, known everywhere or only near the surface. Values are never exactly 0,
 * so every node is either in or out.
 */
export interface Lattice {
  dim: Vec3; start: Vec3; voxel: number;
  at: (x: number, y: number, z: number) => number;
  /** Calls back with every node whose value is known, its value and those of the next nodes along x, y and z (NaN past the end). */
  each: (visit: (x: number, y: number, z: number, v: number, vx: number, vy: number, vz: number) => void) => void;
}

export const away = (v: number, eps: number) => (Math.abs(v) < eps ? (v < 0 || Object.is(v, -0) ? -eps : eps) : v);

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
