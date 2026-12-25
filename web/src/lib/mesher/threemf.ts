import { type Mesh } from './grid';
import { bed } from './stl';

// The same package as `threemf_bytes()` in the Python package's export.py.
const TYPES = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
const RELS = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';

/**
 * A 3MF in mm, centred with the lowest point on the bed like the STL. It stores each vertex once and says the unit,
 * so a slicer need not guess the scale or weld the mesh.
 */
export async function threemf(mesh: Mesh): Promise<ArrayBuffer> {
  return zip([['[Content_Types].xml', [TYPES]], ['_rels/.rels', [RELS]], ['3D/3dmodel.model', model(mesh)]]);
}

/** The model's XML in pieces of about a thousand lines, so a big mesh is never one huge string. */
function* model(mesh: Mesh): Generator<string> {
  const { positions: p, triangles: t } = mesh, { shift } = bed(mesh);
  // Merging leaves vertices no triangle uses: number only the used ones.
  const index = new Int32Array(p.length / 3).fill(-1), used: number[] = [];
  for (const i of t) if (index[i] < 0) { index[i] = used.length; used.push(i); }
  yield '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">' +
    '<resources><object id="1" type="model"><mesh><vertices>';
  for (let s = 0; s < used.length; s += 1000) {
    yield used.slice(s, s + 1000).map((i) => `<vertex x="${(p[i * 3] - shift[0]).toFixed(5)}" y="${(p[i * 3 + 1] - shift[1]).toFixed(5)}" z="${(p[i * 3 + 2] - shift[2]).toFixed(5)}"/>`).join('');
  }
  yield '</vertices><triangles>';
  for (let s = 0, chunk = ''; s < t.length; s += 3) {
    chunk += `<triangle v1="${index[t[s]]}" v2="${index[t[s + 1]]}" v3="${index[t[s + 2]]}"/>`;
    if (s % 3000 === 2997 || s + 3 >= t.length) { yield chunk; chunk = ''; }
  }
  yield '</triangles></mesh></object></resources><build><item objectid="1"/></build></model>';
}

/** A zip of deflated entries, each given as pieces of text. */
export async function zip(entries: [name: string, text: Iterable<string>][]): Promise<ArrayBuffer> {
  const out: Uint8Array<ArrayBuffer>[] = [], central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const { crc, size, data } = await deflate(text), path = new TextEncoder().encode(name);
    // Version 2.0, no flags, deflated, 1980-01-01 00:00.
    const fields = (h: DataView, at: number) => { h.setUint16(at, 20, true); h.setUint16(at + 4, 8, true); h.setUint16(at + 8, 0x21, true); h.setUint32(at + 10, crc, true); h.setUint32(at + 14, data.length, true); h.setUint32(at + 18, size, true); h.setUint16(at + 22, path.length, true); };
    const local = header(30, 0x04034b50, path, (h) => fields(h, 4));
    central.push(header(46, 0x02014b50, path, (h) => { h.setUint16(4, 20, true); fields(h, 6); h.setUint32(42, offset, true); }));
    out.push(local, data);
    offset += local.length + data.length;
  }
  const size = central.reduce((n, c) => n + c.length, 0);
  const end = header(22, 0x06054b50, new Uint8Array(), (h) => { h.setUint16(8, entries.length, true); h.setUint16(10, entries.length, true); h.setUint32(12, size, true); h.setUint32(16, offset, true); });
  return new Blob([...out, ...central, end]).arrayBuffer();
}

function header(length: number, signature: number, path: Uint8Array, write: (h: DataView) => void): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length + path.length), h = new DataView(bytes.buffer);
  h.setUint32(0, signature, true);
  write(h);
  bytes.set(path, length);
  return bytes;
}

/** Deflates the text as it is encoded, with the CRC-32 and length of the bytes before deflating. */
async function deflate(text: Iterable<string>): Promise<{ crc: number; size: number; data: Uint8Array<ArrayBuffer> }> {
  const stream = new CompressionStream('deflate-raw'), writer = stream.writable.getWriter(), encoder = new TextEncoder();
  const result = new Response(stream.readable).arrayBuffer();
  let crc = ~0, size = 0;
  for (const piece of text) {
    const bytes = encoder.encode(piece);
    for (const b of bytes) crc = CRC[(crc ^ b) & 0xff] ^ (crc >>> 8);
    size += bytes.length;
    await writer.write(bytes);
  }
  await writer.close();
  return { crc: ~crc >>> 0, size, data: new Uint8Array(await result) };
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
