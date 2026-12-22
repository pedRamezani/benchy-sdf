import { FINE, type Stats } from './mesher';
import type { Ask, Format } from './mesher/worker';
import MeshWorker from './mesher/worker?worker&inline';
import type { Model, Pipe } from './ops';
import type { Renderer } from './renderer';
import { qty, together } from './text';

/** g/cm³, the density SDF.mass() assumes. */
const PLA = 1.24;

export type { Format };

/**
 * The shape as a binary STL or a 3MF, with `voxel` mm detail. A coarse grid finds where the surface is, finer blocks there find
 * its crossings, and the field's slope at each crossing makes sharp edges come out sharp. Last the worker merges
 * triangles where that changes the surface by less than a tenth of the detail, which flat and gently curved parts
 * allow most. `progress` goes from 0 to 1. Aborting `signal` stops it at the next batch of GPU work, or at once while
 * the worker has it, and rejects with the signal's reason.
 */
export async function meshed(renderer: Renderer, model: Model, shape: Pipe, voxel: number, format: Format, progress: (t: number) => void, signal?: AbortSignal): Promise<{ file: ArrayBuffer; stats: Stats }> {
  signal?.throwIfAborted();
  const w = new MeshWorker();
  const ask = <T,>(message: Ask, transfer: Transferable[]) => new Promise<T>((ok, no) => {
    w.onmessage = ({ data }: MessageEvent<T & { error?: string }>) => (data.error ? no(new Error(data.error)) : ok(data));
    w.onerror = (e) => no(new Error(e.message));
    signal?.addEventListener('abort', () => no(signal.reason instanceof Error ? signal.reason : new Error('cancelled')), { once: true });
    w.postMessage(message, transfer);
  });
  // The renderer reports progress between batches, when its GPU work is done, so stopping there leaves it whole.
  const part = (from: number, size: number) => (t: number) => { signal?.throwIfAborted(); progress(from + t * size); };
  try {
    renderer.use(model);
    const coarse = await renderer.grid(shape, voxel * FINE, part(0, 0.1));
    const { origins } = await ask<{ origins: Float32Array }>({ coarse }, [coarse.values.buffer]);
    renderer.use(model);
    const values = await renderer.blocks(shape, origins, voxel, part(0.1, 0.4));
    const { points } = await ask<{ points: Float32Array }>({ values }, [values.buffer]);
    renderer.use(model);
    const probes = await renderer.probe(shape, points, voxel * 0.02, part(0.55, 0.3));
    progress(0.9);
    return await ask({ probes, tolerance: voxel * 0.1, format }, [probes.buffer]);
  } finally { w.terminate(); }
}

/** What the app says after an export: size, volume, weight in PLA, centre of mass and triangles. */
export function summary(stats: Stats): string {
  const center = stats.center.map((x) => (x + 0).toFixed(1).replace(/^-0\.0$/, '0.0'));
  return [
    qty(together(stats.size.map((x) => x.toFixed(1)), ' × '), 'mm'), qty((stats.volume / 1000).toFixed(2), 'cm³'),
    `${qty(((stats.volume * PLA) / 1000).toFixed(1), 'g')} in PLA`, `centre of mass at ${qty(`(${together(center, ', ')})`, 'mm')}`,
    qty(stats.triangles.toLocaleString('en'), 'triangles')
  ].join(', ');
}

