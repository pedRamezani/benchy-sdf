import type { Box, Model, Vec3 } from './ops';

export interface Variant { bounds: Box; coarse: Uint16Array; index: Int32Array }
export interface FieldData {
  dim: Vec3; B: number; origin: Vec3; size: number; count: number;
  /** Distances as half floats, ready for the GPU. */
  bricks: Uint16Array;
  /** What 1 mm on the boat corresponds to on this model, see unitFor() in ops.ts. */
  unit: number;
  variants: Record<Model, Variant>;
}

interface Packing { band: number; far: number }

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

/** Turns whole numbers of `unit` mm into half floats, in place. */
function halves(values: Int16Array, unit: number): Uint16Array {
  const table = new Uint16Array(65536), f = new Float32Array(1), bits = new Uint32Array(f.buffer);
  for (let v = 1; v < 32768; v++) {
    f[0] = v * unit;
    const e = (bits[0] >> 23) - 112;
    const h = e > 0 ? ((e << 23 | (bits[0] & 0x7fffff)) + 0x1000) >> 13 : Math.round(f[0] * 2 ** 24);
    table[v] = h; table[65536 - v] = h | 0x8000;
  }
  const out = new Uint16Array(values.buffer, values.byteOffset, values.length);
  for (let i = 0; i < out.length; i++) out[i] = table[out[i]];
  return out;
}

/** Layout written by write_web() in tools/build_data.py. */
export function parse(buf: ArrayBuffer): FieldData {
  const n = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  let at = 4 + n;
  const parts = (head.bytes as number[]).map((size) => buf.slice(at, (at += size)));
  const { dim, B, bricks: count, unit, size, origin } = head, M = B + 1, half = B / 2, fine = dim.map((d: number) => 2 * d + 1);
  const cells = dim[0] * dim[1] * dim[2], nodes = fine[0] * fine[1] * fine[2];
  const bricks = new Int16Array(count * M ** 3);
  let first: Int16Array | undefined, original!: Int32Array, used = 0;
  const variants = Object.fromEntries(head.variants.map(({ name, bounds: [lo, hi] }: any, v: number) => {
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
    return [name, { bounds: { lo, hi }, coarse, index }];
  }));
  unpack(new Int8Array(parts[0]), new Int16Array(parts[1]), bricks, [count, M, M, M], half, true, head);
  for (const v of Object.values<any>(variants)) v.coarse = halves(v.coarse, unit);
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
