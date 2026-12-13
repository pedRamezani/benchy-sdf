import type { Box, Model, Vec3 } from './ops';

export interface FieldData {
  dim: Vec3; B: number; origin: Vec3; size: number; count: number;
  bricks: Uint16Array; variants: Record<Model, Variant>;
}
export interface Variant { bounds: Box; coarse: Uint16Array; index: Int32Array }

/** Layout written by write_web() in tools/build_data.py. */
export function parse(buf: ArrayBuffer): FieldData {
  const n = new Uint32Array(buf, 0, 1)[0];
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n)));
  let at = 4 + n;
  const parts = (head.bytes as number[]).map((size) => buf.slice(at, (at += size)));
  const bricks = new Uint16Array(parts[0]), first = new Uint16Array(parts[1]);
  const variants = Object.fromEntries(head.variants.map(({ name, bounds: [lo, hi] }: any, i: number) => {
    // Every coarse grid after the first is stored as the difference to it.
    const coarse = new Uint16Array(parts[1 + 2 * i]);
    if (i) for (let k = 0; k < coarse.length; k++) coarse[k] += first[k];
    return [name, { bounds: { lo, hi }, coarse, index: new Int32Array(parts[2 + 2 * i]) }];
  })) as FieldData['variants'];
  return { dim: head.dim, B: head.B, origin: head.origin, size: head.size, count: head.bricks, bricks, variants };
}

export async function load(): Promise<FieldData> {
  // Base64 text inside the page (viewer.html), or in a file next to it where a host only serves text.
  const tag = document.getElementById('field-data');
  const inline = tag?.dataset.src ? await (await fetch(tag.dataset.src)).text() : tag?.textContent;
  let packed: Blob;
  if (inline) packed = new Blob([Uint8Array.from(atob(inline), (c) => c.charCodeAt(0))]);
  else {
    const r = await fetch('benchy.bin');
    if (!r.ok) throw new Error(`benchy.bin could not be loaded (${r.status})`);
    packed = await r.blob();
  }
  return parse(await new Response(packed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
