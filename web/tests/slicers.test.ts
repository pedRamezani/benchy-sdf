import { inflateRawSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { measure, stl, threemf, zip } from '../src/lib/mesher';
import { link, targets, uploads } from '../src/lib/slicers';
import worker, { type Env, filename, KEEP_MS, MAX_BYTES } from '../worker';

/** The entries of a zip with their CRC-32 checked, read from the central directory the way slicers read it. */
function unzip(file: ArrayBuffer): Map<string, string> {
  const v = new DataView(file), bytes = new Uint8Array(file), end = file.byteLength - 22, out = new Map<string, string>();
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  for (let i = 0, at = v.getUint32(end + 16, true); i < v.getUint16(end + 10, true); i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const crc = v.getUint32(at + 16, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true), length = v.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length)), local = v.getUint32(at + 42, true);
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + v.getUint16(local + 26, true), data = inflateRawSync(bytes.subarray(start, start + packed));
    expect(data.length).toBe(size);
    expect(crc32(data)).toBe(crc);
    out.set(name, data.toString('utf8'));
    at += 46 + length;
  }
  return out;
}
function crc32(data: Uint8Array) {
  let c = ~0;
  for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return ~c >>> 0;
}

// A 2 mm cube from (10, 10, 0) to (12, 12, 2), after a vertex no triangle uses, as merging leaves them.
const cube = {
  positions: new Float32Array([99, 99, 99, ...Array.from({ length: 8 }, (_, i) => [10 + 2 * (i & 1), 10 + 2 * ((i >> 1) & 1), 2 * (i >> 2)]).flat()]),
  triangles: new Uint32Array([[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]].flat().map((i) => i + 1))
};

test('a 3MF holds the mesh on the bed in mm, each used vertex once', async () => {
  const files = unzip(await threemf(cube));
  expect([...files.keys()]).toEqual(['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
  const xml = files.get('3D/3dmodel.model')!;
  expect(xml).toContain('<model unit="millimeter"');
  const vertices = [...xml.matchAll(/<vertex x="([-\d.]+)" y="([-\d.]+)" z="([-\d.]+)"\/>/g)].map((m) => m.slice(1).map(Number));
  expect(vertices).toHaveLength(8);
  for (let a = 0; a < 3; a++) {
    const values = vertices.map((p) => p[a]);
    expect([Math.min(...values), Math.max(...values)]).toEqual(a < 2 ? [-1, 1] : [0, 2]);
  }
  const triangles = [...xml.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)];
  expect(triangles).toHaveLength(12);
  expect(Math.max(...triangles.flatMap((m) => m.slice(1).map(Number)))).toBe(7);
  expect(measure(cube)).toEqual(stl(cube).stats);
  expect(measure(cube).volume).toBeCloseTo(8, 5);
  expect(measure(cube).center.map((x) => Number(x.toFixed(5)))).toEqual([11, 11, 1]);
});

test('a zip of many pieces reads back whole', async () => {
  const pieces = Array.from({ length: 5000 }, (_, i) => `<line n="${i}"/>`);
  expect(unzip(await zip([['a.txt', pieces], ['empty', []]]))).toEqual(new Map([['a.txt', pieces.join('')], ['empty', '']]));
});

test('slicer links carry the https URL, encoded', () => {
  const url = 'https://benchysdf.fyi/f/0123456789abcdef0123456789abcdef/boat.3mf';
  expect(link('orca', url)).toBe('orcaslicer://open?file=https%3A%2F%2Fbenchysdf.fyi%2Ff%2F0123456789abcdef0123456789abcdef%2Fboat.3mf');
  expect(link('cura', url)).toMatch(/^cura:\/\/open\?file=https%3A%2F%2F/);
  expect(link('creality', url)).toMatch(/^crealityprintlink:\/\/open\?file=https%3A%2F%2F/);
});

test('slicers are offered only where the page can upload', () => {
  expect(uploads({ protocol: 'https:', hostname: 'benchysdf.fyi' })).toBe(true);
  expect(uploads({ protocol: 'https:', hostname: '989babcd.preview.benchysdf.fyi' })).toBe(true);
  expect(uploads({ protocol: 'https:', hostname: 'branch-benchy-sdf.someone.workers.dev' })).toBe(true);
  expect(uploads({ protocol: 'https:', hostname: 'notbenchysdf.fyi' })).toBe(false);
  expect(uploads({ protocol: 'http:', hostname: 'localhost' })).toBe(true);
  expect(uploads({ protocol: 'file:', hostname: '' })).toBe(false);
  expect(uploads({ protocol: 'https:', hostname: 'claude.ai' })).toBe(false);
  expect(targets(false).map((t) => t.value)).toEqual(['3mf', 'stl']);
  expect(targets(true).map((t) => t.value)).toEqual(['3mf', 'stl', 'orca', 'cura', 'creality']);
});

/** The worker with R2 and the rate limit kept in memory. `allowed` uploads pass the limit. */
function site(allowed = Infinity) {
  const stored = new Map<string, { body: ArrayBuffer; type: string; disposition: string; uploaded: Date }>();
  const env: Env = {
    FILES: {
      put: (key, body, { httpMetadata }) => { stored.set(key, { body, type: httpMetadata.contentType, disposition: httpMetadata.contentDisposition, uploaded: new Date() }); return Promise.resolve(); },
      get: (key) => {
        const f = stored.get(key);
        return Promise.resolve(f ? { body: new Blob([f.body]).stream(), size: f.body.byteLength, uploaded: f.uploaded, writeHttpMetadata: (h: Headers) => { h.set('Content-Type', f.type); h.set('Content-Disposition', f.disposition); } } : null);
      },
      delete: (key) => { stored.delete(key); return Promise.resolve(); }
    },
    UPLOADS: { limit: () => Promise.resolve({ success: allowed-- > 0 }) },
    ASSETS: { fetch: () => Promise.resolve(new Response('the app')) }
  };
  const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://benchysdf.fyi${path}`, init), env);
  return { stored, call };
}
const zipped = () => new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3]).buffer;

test('the worker keeps a 3MF behind a random link for a while', async () => {
  const { stored, call } = site();
  const posted = await call('/api/files?name=my boat!', { method: 'POST', body: zipped() });
  expect(posted.status).toBe(201);
  const { url } = await posted.json() as { url: string };
  expect(url).toMatch(/^https:\/\/benchysdf\.fyi\/f\/[0-9a-f]{32}\/my-boat\.3mf$/);
  const path = new URL(url).pathname, got = await call(path);
  expect(got.status).toBe(200);
  expect(got.headers.get('Content-Type')).toBe('model/3mf');
  expect(got.headers.get('Content-Disposition')).toBe('attachment; filename="my-boat.3mf"');
  expect(new Uint8Array(await got.arrayBuffer())).toEqual(new Uint8Array(zipped()));

  const [key] = stored.keys();
  stored.get(key)!.uploaded = new Date(Date.now() - KEEP_MS - 1);
  expect((await call(path)).status).toBe(404);
  expect(stored.size).toBe(0);
  expect((await call('/f/not-a-key/boat.3mf')).status).toBe(200); // not ours: the app's 404 page, from the assets
});

test('the worker refuses what is not a 3MF, too big, or too often', async () => {
  const { stored, call } = site(2);
  expect((await call('/api/files', { method: 'POST', body: 'hello' })).status).toBe(415);
  expect((await call('/api/files', { method: 'POST', body: new Uint8Array(MAX_BYTES + 1) })).status).toBe(413);
  expect((await call('/api/files', { method: 'POST', body: zipped() })).status).toBe(429);
  expect((await call('/api/files')).status).toBe(405);
  expect(stored.size).toBe(0);
  expect(await (await call('/')).text()).toBe('the app');
});

test('file names are kept safe', () => {
  expect(filename(null)).toBe('benchy.3mf');
  expect(filename('../../etc"/x')).toBe('etc-x.3mf');
  expect(filename('part-sdf.3mf')).toBe('part-sdf.3mf');
  expect(filename('a'.repeat(200))).toBe(`${'a'.repeat(64)}.3mf`);
});
