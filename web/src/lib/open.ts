import type { FieldData } from './data';
import { unitFor, type Vec3 } from './ops';
import wasm from './core.wasm?inline';
import { fromHalf, type Info } from './solid';
import SolidWorker from './solid.worker?worker&inline';

const B = 8, M = B + 1;
export interface Opened { name: string; data: FieldData; info: Info; seconds: number }
/** Answers like Solid.blocks(), but somewhere else and later. */
export type Measure = (origin: number[], step: number, at: Int32Array, dim: number[]) => Promise<Uint16Array>;

/** Lays bricks around the surface, as fine as `most` of them allow, and measures them. */
export async function bake({ lo, hi, area }: Info, most: number, measure: Measure, progress: (t: number) => void): Promise<FieldData> {
  const span = hi.map((x, a) => x - lo[a]), pad = Math.hypot(...span) * 0.12;
  const room = (size: number) => span.map((x) => Math.max(1, Math.ceil((x + 2 * pad) / size)));
  // Two bricks per patch of surface is typical. Curled-up surfaces need fewer, thin gaps more.
  let size = Math.sqrt((2.1 * area) / most);
  size = Math.max(size, Math.cbrt(span.reduce((v, x) => v * (x + 2 * pad), 1) / 2e5));
  for (let round = 0; ; round++) {
    const dim = room(size), origin = lo.map((x, a) => (x + hi[a] - dim[a] * size) / 2), fine = dim.map((d) => 2 * d + 1);
    const coarse = new Uint16Array(fine[0] * fine[1] * fine[2]), sheet = fine[1] * fine[2];
    let done = 0;
    await Promise.all(Array.from({ length: fine[0] }, async (_, x) => {
      coarse.set(await measure(origin, size / 2, Int32Array.of(x, 0, 0), [1, fine[1], fine[2]]), x * sheet);
      progress((++done / fine[0]) * 0.3);
    }));
    const index = new Int32Array(dim[0] * dim[1] * dim[2]).fill(-1), at: number[] = [], reach = size * (Math.sqrt(3) / 2 + 2 / B) * 1.02;
    for (let x = 0, c = 0; x < dim[0]; x++) for (let y = 0; y < dim[1]; y++) for (let z = 0; z < dim[2]; z++, c++)
      if (Math.abs(fromHalf(coarse[((2 * x + 1) * fine[1] + 2 * y + 1) * fine[2] + 2 * z + 1])) <= reach) { index[c] = at.length / 3; at.push(x * B, y * B, z * B); }
    const count = at.length / 3;
    if (count > most * 1.2 && round < 4) { size *= Math.sqrt(count / most) * 1.02; continue; }
    const bricks = new Uint16Array(count * M ** 3), lot = 128;
    done = 0;
    await Promise.all(Array.from({ length: Math.ceil(count / lot) }, async (_, i) => {
      const part = Int32Array.from(at.slice(i * lot * 3, (i + 1) * lot * 3));
      bricks.set(await measure(origin, size / B, part, [M, M, M]), i * lot * M ** 3);
      progress(0.3 + (0.7 * (done += part.length / 3)) / count);
    }));
    const only = { bounds: { lo: lo as Vec3, hi: hi as Vec3 }, coarse, index };
    return { dim: dim as Vec3, B, origin: origin as Vec3, size, count, bricks, unit: unitFor(only.bounds), variants: { original: only, no_text: only, filled: only, filled_no_text: only } };
  }
}

/** What a worker is asked: to read a file (and wrap it with `skin`), or to measure blocks of it. */
export type Job = { module: WebAssembly.Module; file: Uint8Array; skin?: number } | { origin: number[]; step: number; at: Int32Array; dim: number[] };
/** What it answers, by job. */
interface Answer { info: Info; closed?: Uint8Array; values: Uint16Array; error?: string }

/** A few workers that each hold the whole model, and a queue in front of them. */
class Pool {
  private idle: Worker[] = [];
  private queue: { job: Job; ok: (v: Answer) => void; no: (e: Error) => void }[] = [];
  constructor(private all: Worker[]) { this.idle = [...all]; }
  static ask(w: Worker, job: Job): Promise<Answer> {
    return new Promise((ok, no) => {
      w.onmessage = ({ data }: MessageEvent<Answer>) => (data.error ? no(new Error(data.error)) : ok(data));
      w.onerror = (e) => no(new Error(e.message || 'a background task stopped'));
      w.postMessage(job);
    });
  }
  run(job: Job): Promise<Answer> {
    return new Promise((ok, no) => { this.queue.push({ job, ok, no }); this.next(); });
  }
  private next() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop()!, { job, ok, no } = this.queue.shift()!;
      Pool.ask(w, job).then((v) => { this.idle.push(w); ok(v); this.next(); }, no);
    }
  }
  get first() { return this.all[0]; }
  each(job: Job) { return Promise.all(this.all.map((w) => Pool.ask(w, job))); }
  end() { this.all.forEach((w) => w.terminate()); }
}

/** Reads an STL on this device and measures its distance field. */
/** With `wrap` any file is closed with a thin skin, see load() in Python. */
export async function open(file: File, small: boolean, progress: (t: number) => void, wrap = false): Promise<Opened> {
  const from = performance.now();
  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  const module = await WebAssembly.compile(Uint8Array.from(atob(wasm.slice(wasm.indexOf(',') + 1)), (c) => c.charCodeAt(0)));
  // Every worker has its own copy of the model, about 700 bytes per triangle at its peak.
  const most = small ? 1.5e5 : 3e5, size = Math.max(bytes.length, wrap ? 50 * most : 0);
  const room = Math.floor((small ? 7e8 : 2e9) / (size * 14)), cores = (navigator.hardwareConcurrency || 4) - 1;
  const workers = Math.max(1, Math.min(small ? 4 : 8, cores, room));
  const pool = new Pool(Array.from({ length: workers }, () => new SolidWorker()));
  try {
    // One worker wraps and the others read what it made. An open surface gets skin on both sides, twice the triangles
    // asked for: about ten seconds on a laptop.
    let wrapped = 0;
    if (wrap) {
      const answer = await Pool.ask(pool.first, { module, file: bytes, skin: -most });
      wrapped = answer.info.wrapped;
      if (answer.closed) bytes = answer.closed;
    }
    const info: Info = { ...(await pool.each({ module, file: bytes }))[0].info, wrapped };
    const data = await bake(info, small ? 7000 : 14000, async (origin, step, at, dim) => (await pool.run({ origin, step, at, dim })).values, progress);
    return { name: file.name, data, info, seconds: (performance.now() - from) / 1000 };
  } finally { pool.end(); }
}
