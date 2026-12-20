import { fromHalf } from './solid';
import type { Box, Model, Vec3 } from './ops';

export interface Variant { bounds: Box; coarse: Uint16Array; index: Int32Array }
export interface FieldData {
  dim: Vec3; B: number; origin: Vec3; size: number; count: number;
  /** Distances as half floats, ready for the GPU. */
  bricks: Uint16Array;
  /** What 1 mm on the boat corresponds to on this model, see unitFor() in ops/util.ts. */
  unit: number;
  variants: Record<Model, Variant>;
}

interface Packing { band: number; far: number }
/** The JSON at the start of the file that tools/build_data.py writes. */
interface Header extends Packing {
  bytes: number[]; dim: Vec3; B: number; bricks: number; unit: number; size: number; origin: Vec3;
  variants: { name: Model; bounds: [Vec3, Vec3] }[];
}

/**
 * Reverses encode() in tools/pack.py: every second sample is the average of its neighbours plus a small stored
 * correction. Samples at multiples of `stride` are in `out` already, or come first in the data.
 */
export function unpack(small: Int8Array, large: Int16Array, out: Int16Array, [n, ...dim]: number[], stride: number, known: boolean, { band, far }: Packing, reference?: Int16Array) {
  const jump = [dim[1] * dim[2], dim[2], 1], each = dim[0] * jump[0];
  let at = 0, big = 0;
  const next = () => { const r = small[at++]; return r === -128 ? large[big++] : r; };
  const visit = (first: number[], by: number[], f: (i: number, place: number) => void) => {
    for (let b = 0; b < n; b++) for (let x = first[0]; x < dim[0]; x += by[0]) for (let y = first[1]; y < dim[1]; y += by[1]) for (let z = first[2], i = b * each + x * jump[0] + y * jump[1] + z; z < dim[2]; z += by[2], i += by[2]) f(i, first[0] ? x : first[1] ? y : z);
  };
  if (!known) visit([0, 0, 0], [stride, stride, stride], (i) => (out[i] = next()));
  for (let h = stride / 2; h >= 1; h /= 2) for (let axis = 0; axis < 3; axis++) {
    const by = [0, 1, 2].map((a) => (a < axis ? h : 2 * h)), first = [0, 0, 0], step = h * jump[axis], last = dim[axis] - h;
    first[axis] = h;
    visit(first, by, (i, place) => {
      const pred = (out[i - step] + out[place < last ? i + step : i - step]) >> 1, seen = reference ? pred + reference[i] : pred;
      out[i] = pred + next() * (seen < band && seen > -band ? 1 : far);
    });
  }
}

const word = new Float32Array(1), bits = new Uint32Array(word.buffer);
/** The half float closest to a number, as its 16 bits. */
export function half(x: number): number {
  word[0] = x;
  const sign = (bits[0] >>> 16) & 0x8000, size = bits[0] & 0x7fffffff, e = (size >>> 23) - 112;
  return sign | (e > 0 ? ((e << 23 | (size & 0x7fffff)) + 0x1000) >> 13 : Math.round(Math.abs(x) * 2 ** 24));
}
/** Turns whole numbers of `unit` mm into half floats, in place. */
function halves(values: Int16Array, unit: number): Uint16Array {
  const table = new Uint16Array(65536);
  for (let v = 1; v < 32768; v++) { table[v] = half(v * unit); table[65536 - v] = half(-v * unit); }
  const out = new Uint16Array(values.buffer, values.byteOffset, values.length);
  for (let i = 0; i < out.length; i++) out[i] = table[out[i]];
  return out;
}

/**
 * Weights for which a cubic spline passes through the given samples, see wide() in shader/glsl.ts. Without this it would
 * round off every bend. Per line this solves (c[i - 1] + 4 c[i] + c[i + 1]) / 6 = s[i] between two ends that stay as they are.
 * That also makes sharp folds ripple, so from `near` to twice that far from the surface it gives way to the samples,
 * which round a fold by a few hundredths of a mm instead.
 */
let numbers: Float32Array | undefined;
export function spline(samples: Uint16Array, dim: number[], near = Infinity): Uint16Array {
  numbers ??= Float32Array.from({ length: 65536 }, (_, h) => fromHalf(h));
  const c = new Float32Array(samples.length), jump = [dim[1] * dim[2], dim[2], 1], most = Math.max(...dim), k = new Float32Array(most);
  for (let i = 0; i < c.length; i++) c[i] = numbers[samples[i]];
  for (let i = 1; i < most; i++) k[i] = 1 / (4 - k[i - 1]);
  for (let a = 0; a < 3; a++) {
    const step = jump[a], n = dim[a];
    if (n < 3) continue;
    for (let from = 0; from < c.length; from++) {
      if (Math.floor(from / step) % n) { from += step * (n - 1) - 1; continue; }
      let i = from;
      for (let j = 1; j < n - 1; j++) { i += step; c[i] = (6 * c[i] - (j === n - 2 ? c[i + step] : 0) - c[i - step]) * k[j]; }
      for (let j = n - 3; j > 0; j--) { i -= step; c[i] -= k[j] * c[i + step]; }
    }
  }
  const out = new Uint16Array(c.length);
  for (let i = 0; i < out.length; i++) {
    const s = numbers[samples[i]], k = near === Infinity ? 1 : Math.min(1, Math.max(0, 2 - Math.abs(s) / near));
    out[i] = half(s + (c[i] - s) * k);
  }
  return out;
}

/** Layout written by write_web() in tools/build_data.py. */
export function parse(buf: ArrayBuffer): FieldData {
  const n = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))) as Header;
  let at = 4 + n;
  const parts = head.bytes.map((size) => buf.slice(at, (at += size)));
  const { dim, B, bricks: count, unit, size, origin } = head, M = B + 1, half = B / 2, fine = dim.map((d) => 2 * d + 1);
  const cells = dim[0] * dim[1] * dim[2], nodes = fine[0] * fine[1] * fine[2];
  const bricks = new Int16Array(count * M ** 3);
  let first: Int16Array | undefined, original!: Int32Array, used = 0;
  const packed = head.variants.map(({ name, bounds: [lo, hi] }, v) => {
    const coarse = new Int16Array(nodes), index = new Int32Array(cells).fill(-1), kind = new Uint8Array(parts[4 + 3 * v]);
    unpack(new Int8Array(parts[2 + 3 * v]), new Int16Array(parts[3 + 3 * v]), coarse, [1, ...fine], 16, false, head, first);
    if (first) for (let i = 0; i < nodes; i++) coarse[i] += first[i];
    for (let x = 0, c = 0; x < dim[0]; x++) for (let y = 0; y < dim[1]; y++) for (let z = 0; z < dim[2]; z++, c++) {
      if (!kind[c]) continue;
      if (first && kind[c] === 1) { index[c] = original[c]; continue; }
      // A new brick takes its corners and centres from the coarse grid.
      const id = (index[c] = used++);
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++)
        bricks[((id * M + i * half) * M + j * half) * M + k * half] = coarse[((2 * x + i) * fine[1] + 2 * y + j) * fine[2] + 2 * z + k];
    }
    if (!first) { first = coarse; original = index; }
    return { name, bounds: { lo, hi }, coarse, index };
  });
  unpack(new Int8Array(parts[0]), new Int16Array(parts[1]), bricks, [count, M, M, M], half, true, head);
  const variants = Object.fromEntries(packed.map(({ name, bounds, coarse, index }) => [name, { bounds, coarse: halves(coarse, unit), index }]));
  return { dim, B, origin, size, count, bricks: halves(bricks, unit), unit: 1, variants: variants as FieldData['variants'] };
}

export async function load(): Promise<FieldData> {
  const inline = document.getElementById('field-data')?.textContent;
  let packed: Blob;
  if (inline) {
    const text = atob(inline), bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    packed = new Blob([bytes]);
  } else {
    const r = await fetch('benchy.bin');
    if (!r.ok) throw new Error(`benchy.bin could not be loaded (${r.status})`);
    packed = await r.blob();
  }
  return parse(await new Response(packed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
