import { blocks, contour, corners, crossings, type Grid, type Lattice, measure, merge, sparse, stl, threemf } from '.';

export type Format = 'stl' | '3mf';

/**
 * Three steps, each answered with what the GPU has to work out next:
 * a coarse grid gives the blocks near the surface, their fine values give the crossings to probe, and the values and
 * gradients there give the mesh. Last, triangles are merged where that moves the surface less than `tolerance` mm,
 * and the mesh is written as `format`.
 */
export type Ask = { coarse: Grid } | { values: Float32Array } | { probes: Float32Array; tolerance: number; format: Format };

let coarse: Grid, list: Uint32Array, fine: Lattice, found: ReturnType<typeof crossings>;
self.onmessage = async (e: MessageEvent<Ask>) => {
  try {
    if ('coarse' in e.data) {
      coarse = e.data.coarse;
      list = blocks(coarse);
      const origins = corners(coarse, list);
      self.postMessage({ origins }, { transfer: [origins.buffer] });
    } else if ('values' in e.data) {
      fine = sparse(coarse, list, e.data.values);
      found = crossings(fine);
      const points = found.points.slice();
      self.postMessage({ points }, { transfer: [points.buffer] });
    } else {
      const mesh = contour(fine, found.edges, found.points, e.data.probes);
      const triangles = await merge(mesh, e.data.tolerance);
      const merged = { positions: mesh.positions, triangles };
      const out = e.data.format === 'stl' ? stl(merged) : { file: await threemf(merged), stats: measure(merged) };
      self.postMessage(out, { transfer: [out.file] });
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
