import { inflateRawSync } from 'node:zlib';
import { expect, test, vi } from 'vitest';
import { measure, stl, threemf, zip } from '../src/lib/mesher';
import { link, minutes, NOTICE, targets, uploads } from '../src/lib/slicers';
import { NB } from '../src/lib/text';
import { onlyOurs } from '../worker/zip';
import worker, { client, type Env, filename, KEEP_MS, MAX_BYTES } from '../worker';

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

/**
 * The worker with R2 and the rate limit kept in memory. `allowed` uploads pass the limit; `calls` counts R2 operations,
 * so a test can see that a refused upload made none.
 */
function site(allowed = Infinity) {
  const stored = new Map<string, { body: ArrayBuffer; size: number; type: string; disposition: string; uploaded: Date }>();
  const calls = { put: 0, get: 0, head: 0 }, keys: string[] = [];
  const meta = (key: string) => {
    const f = stored.get(key);
    return f ? { size: f.size, uploaded: f.uploaded, writeHttpMetadata: (h: Headers) => { h.set('Content-Type', f.type); h.set('Content-Disposition', f.disposition); } } : null;
  };
  const env: Env = {
    FILES: {
      put: async (key, body, { httpMetadata }) => {
        calls.put++;
        const bytes = await new Response(body).arrayBuffer();
        stored.set(key, { body: bytes, size: bytes.byteLength, type: httpMetadata.contentType, disposition: httpMetadata.contentDisposition, uploaded: new Date() });
      },
      head: (key) => { calls.head++; return Promise.resolve(meta(key)); },
      get: (key) => {
        calls.get++;
        const m = meta(key), f = stored.get(key);
        return Promise.resolve(m && f ? { ...m, body: new Blob([f.body]).stream() } : null);
      },
      delete: (key) => { stored.delete(key); return Promise.resolve(); }
    },
    UPLOADS: { limit: ({ key }) => { keys.push(key); return Promise.resolve({ success: allowed-- > 0 }); } },
    ASSETS: { fetch: () => Promise.resolve(new Response('the app')) }
  };
  const call = (path: string, init?: RequestInit) => worker.fetch(new Request(`https://benchysdf.fyi${path}`, init), env);
  return { stored, calls, keys, call, env };
}

/** An upload as the page sends it, with any header replaced or (as null) left out. */
function upload(body: Uint8Array, headers: Record<string, string | null> = {}): RequestInit {
  const all: Record<string, string | null> = { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'model/3mf', 'Content-Length': String(body.length), 'CF-Connecting-IP': '203.0.113.7', ...headers };
  return { method: 'POST', body: body.slice().buffer, headers: Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== null)) };
}
const made = async () => new Uint8Array(await threemf(cube));

test('the worker keeps a 3MF behind a random link for an hour', async () => {
  const { stored, call } = site(), file = await made();
  const posted = await call('/api/files?name=my boat!', upload(file));
  expect(posted.status).toBe(201);
  const { url } = await posted.json() as { url: string };
  expect(url).toMatch(/^https:\/\/benchysdf\.fyi\/f\/[0-9a-f]{32}\/my-boat\.3mf$/);
  const path = new URL(url).pathname, got = await call(path);
  expect(got.status).toBe(200);
  expect(got.headers.get('Content-Type')).toBe('model/3mf');
  expect(got.headers.get('Content-Disposition')).toBe('attachment; filename="my-boat.3mf"');
  expect(new Uint8Array(await got.arrayBuffer())).toEqual(file);

  // After the hour the link stops working, and asking for it deletes the file.
  const [key] = stored.keys();
  stored.get(key)!.uploaded = new Date(Date.now() - KEEP_MS - 1);
  expect((await call(path)).status).toBe(404);
  expect(stored.size).toBe(0);
  expect((await call('/f/not-a-key/boat.3mf')).status).toBe(200); // not ours: the app's 404 page, from the assets
});

test('the worker takes uploads only from its own page', async () => {
  const { stored, calls, call } = site(), file = await made();
  expect((await call('/api/files', upload(file, { 'Sec-Fetch-Site': 'cross-site' }))).status).toBe(403);
  expect((await call('/api/files', upload(file, { 'Sec-Fetch-Site': 'same-site' }))).status).toBe(403);
  expect((await call('/api/files', upload(file, { 'Sec-Fetch-Site': null, Origin: 'https://example.com' }))).status).toBe(403);
  expect((await call('/api/files', upload(file, { 'Sec-Fetch-Site': null }))).status).toBe(403);
  expect(calls).toEqual({ put: 0, get: 0, head: 0 });
  expect((await call('/api/files', upload(file, { 'Sec-Fetch-Site': null, Origin: 'https://benchysdf.fyi' }))).status).toBe(201);
  expect(stored.size).toBe(1);
});

test('the worker refuses what the page did not make, before any R2 operation', async () => {
  const { calls, call } = site(), file = await made();
  const other = new Uint8Array(await zip([['3D/3dmodel.model', ['<model/>']]]));
  expect((await call('/api/files', upload(file, { 'Content-Type': 'application/zip' }))).status).toBe(415);
  expect((await call('/api/files', upload(other))).status).toBe(415); // a zip, but not starting like a 3MF from the page
  expect((await call('/api/files', upload(new TextEncoder().encode('hello')))).status).toBe(415);
  expect((await call('/api/files', upload(file, { 'Content-Length': null }))).status).toBe(411);
  expect((await call('/api/files', upload(file, { 'Content-Length': 'lots' }))).status).toBe(411);
  expect((await call('/api/files', upload(file, { 'Content-Length': String(MAX_BYTES + 1) }))).status).toBe(413);
  expect((await call('/api/files')).status).toBe(405);
  expect(calls).toEqual({ put: 0, get: 0, head: 0 });
});

test('the worker counts uploads per address, and an IPv6 /48 as one', async () => {
  const { calls, keys, call } = site(2), file = await made();
  expect((await call('/api/files', upload(file, { 'CF-Connecting-IP': '2001:db8:a:1:1::1' }))).status).toBe(201);
  expect((await call('/api/files', upload(file, { 'CF-Connecting-IP': '2001:db8:a:ffff:ffff::2' }))).status).toBe(201);
  expect((await call('/api/files', upload(file, { 'CF-Connecting-IP': '2001:db8:a::3' }))).status).toBe(429);
  expect(new Set(keys)).toEqual(new Set(['2001:db8:a::/48']));
  expect(calls.put).toBe(2);
  expect(client('203.0.113.7')).toBe('203.0.113.7');
  expect(client('2003:CB:7722:AE00:CC88:FBDE:739A:B6A0')).toBe('2003:cb:7722::/48');
  expect(client('2001:db8::1')).toBe('2001:db8:0::/48');
  expect(client('2001:db8:1::1')).toBe('2001:db8:1::/48');
  expect(client('::1')).toBe('0:0:0::/48');
  // IPv4 written as IPv6 counts as itself, not as one shared ::ffff prefix.
  expect(client('::ffff:198.51.100.1')).toBe('198.51.100.1');
  expect(client('::ffff:203.0.113.9')).toBe('203.0.113.9');
});

test('the worker wants the client address, except on localhost', async () => {
  const { calls, keys, call } = site(), file = await made();
  expect((await call('/api/files', upload(file, { 'CF-Connecting-IP': null }))).status).toBe(400);
  expect(calls).toEqual({ put: 0, get: 0, head: 0 });
  const local = await worker.fetch(new Request('http://localhost/api/files', upload(file, { 'CF-Connecting-IP': null, 'Sec-Fetch-Site': null, Origin: 'http://localhost' })), {
    ...site().env, UPLOADS: { limit: ({ key }) => { keys.push(key); return Promise.resolve({ success: true }); } }
  });
  expect(local.status).toBe(201);
  expect(keys).toEqual(['localhost']);
});

test('the worker keeps only zips of the entries the page writes', async () => {
  const { stored, call } = site(), file = await made();
  const refused = async (body: Uint8Array) => { const r = await call('/api/files', upload(body)); return [r.status, ((await r.json()) as { error: string }).error]; };
  const ours = (more: [string, string[]][] = []) => zip([['[Content_Types].xml', ['<Types/>']], ['_rels/.rels', ['<Relationships/>']], ['3D/3dmodel.model', ['<model/>']], ...more]);
  expect((await call('/api/files', upload(new Uint8Array(await ours())))).status).toBe(201);
  // A slicer project's settings and G-code.
  expect(await refused(new Uint8Array(await ours([['Metadata/project_settings.config', ['{"machine_start_gcode": "G28"}']]])))).toEqual([415, 'not a 3MF from the page']);
  // The same entry twice.
  expect((await refused(new Uint8Array(await ours([['3D/3dmodel.model', ['<model/>']]]))))[0]).toBe(415);
  // A directory naming something else than the entries (slicers read the directory).
  const renamed = file.slice(), at = renamed.length - 22 - (46 + 11) - (46 + 16) + 46;
  expect(new TextDecoder().decode(renamed.subarray(at, at + 11))).toBe('_rels/.rels');
  renamed[at] = 0x58;
  expect((await refused(renamed))[0]).toBe(415);
  // Anything after the end.
  const longer = new Uint8Array(file.length + 4); longer.set(file);
  expect((await refused(longer))[0]).toBe(415);
  expect(stored.size).toBe(1);
});

test('an upload costs one R2 operation, however many files the bucket holds', async () => {
  const { stored, calls, call } = site(), file = await made();
  for (let i = 0; i < 2000; i++) stored.set(i.toString(16).padStart(32, '0'), { body: new ArrayBuffer(0), size: 1, type: '', disposition: '', uploaded: new Date() });
  expect((await call('/api/files', upload(file))).status).toBe(201);
  expect(calls).toEqual({ put: 1, get: 0, head: 0 });
});

test('the worker keeps nothing whose body is not the length it said', async () => {
  const { stored, call } = site(), file = await made();
  expect((await call('/api/files', upload(file, { 'Content-Length': String(file.length + 10) }))).status).toBe(400);
  expect((await call('/api/files', upload(file, { 'Content-Length': String(file.length - 10) }))).status).toBe(400);
  expect([...stored.values()].filter((o) => o.size)).toEqual([]);
});

test('the page says what an upload keeps, and for how long', () => {
  // A number never ends a line apart from its unit.
  expect(minutes(15)).toBe(`15${NB}minutes`);
  expect(minutes(60)).toBe(`1${NB}hour`);
  expect(minutes(120)).toBe(`2${NB}hours`);
  expect(NOTICE).toBe(`Uploads only the 3MF: the link works for 1${NB}hour, the file is deleted after about a day.`);
});

test('a storage failure is told apart from a wrong length, and logged', async () => {
  const { env, calls } = site(), file = await made();
  const failing: Env = { ...env, FILES: { ...env.FILES, put: async (_key, body) => { calls.put++; await body.cancel(); throw new Error('R2 is down'); } } };
  const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const got = await worker.fetch(new Request('https://benchysdf.fyi/api/files', upload(file)), failing);
  expect(got.status).toBe(503);
  expect(await got.json()).toEqual({ error: 'storage unavailable' });
  expect(logged).toHaveBeenCalledOnce();
  logged.mockRestore();
});

test('file names are kept safe', () => {
  expect(filename('-'.repeat(100_000))).toBe('benchy.3mf'); // cut before the trimming, which is slow on long runs
  expect(filename(null)).toBe('benchy.3mf');
  expect(filename('../../etc"/x')).toBe('etc-x.3mf');
  expect(filename('part-sdf.3mf')).toBe('part-sdf.3mf');
  expect(filename('a'.repeat(200))).toBe(`${'a'.repeat(64)}.3mf`);
});

test('the entry check reads a zip that arrives a few bytes at a time, and lets out only what passed', async () => {
  const through = async (bytes: Uint8Array, size: number) => {
    const check = onlyOurs();
    const chunks = new ReadableStream<Uint8Array>({ start: (c) => { for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size)); c.close(); } });
    // What comes out, chunk by chunk, until the stream fails.
    let out = 0;
    const failed = await chunks.pipeThrough(check.stream).pipeTo(new WritableStream({ write: (c) => { out += c.length; } })).then(() => false, () => true);
    return { why: failed ? check.refused() : '', out };
  };
  const file = await made(), project = new Uint8Array(await zip([['[Content_Types].xml', ['<Types/>']], ['Metadata/project_settings.config', ['{}']]]));
  for (const size of [1, 7, 4096]) {
    expect(await through(file, size)).toEqual({ why: '', out: file.length });
    const refused = await through(project, size);
    expect(refused.why).toMatch(/entry the page does not write/);
    expect(refused.out).toBeLessThan(project.length);
    // Cut short before its end record: all but the last chunk, which may be shorter than the others, comes out.
    const n = file.length - 1, short = await through(file.subarray(0, n), size);
    expect(short.why).toBe('cut short');
    expect(short.out).toBe(n - ((n - 1) % size + 1));
  }
});

test('a HEAD request reads only the metadata, never the body', async () => {
  const { stored, calls, call } = site(), file = await made();
  const { url } = await (await call('/api/files', upload(file))).json() as { url: string };
  const path = new URL(url).pathname, head = await call(path, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(head.headers.get('Content-Length')).toBe(String(file.length));
  expect(head.headers.get('Content-Disposition')).toBe('attachment; filename="benchy.3mf"');
  expect(calls).toMatchObject({ head: 1, get: 0 });
  // Expired, a HEAD deletes it too, still without the body.
  stored.get([...stored.keys()][0])!.uploaded = new Date(Date.now() - KEEP_MS - 1);
  expect((await call(path, { method: 'HEAD' })).status).toBe(404);
  expect(stored.size).toBe(0);
  expect(calls).toMatchObject({ head: 2, get: 0 });
});
