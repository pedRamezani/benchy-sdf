/**
 * The Cloudflare Worker in front of the app. Pages and assets come straight from dist/ (wrangler.jsonc sends only
 * /api/* and /f/* here). It keeps a 3MF in R2 so a slicer can fetch it:
 *
 *   POST /api/files?name=boat  with the 3MF as body  →  { "url": "https://benchysdf.fyi/f/<key>/boat.3mf" }
 *   GET  /f/<key>/boat.3mf                            →  the file, for KEEP_MINUTES after the upload
 *
 * The key is 128 random bits, so a file can be fetched only by whoever has its link. The link stops working after
 * KEEP_MINUTES; the bucket's lifecycle rule deletes the file after about a day (a day is the shortest it allows).
 * Cura names the file from Content-Disposition and Creality Print from the end of the path, so both carry the name.
 *
 * An upload is taken only from this site's own page, and only as a zip of exactly the entries the page's 3MF holds
 * (zip.ts), so the site never hosts a slicer project with its own settings or G-code. It is never held in memory: it
 * streams to R2, and the entries are checked on the way. The other checks run before any R2 operation, so a request
 * they refuse costs none.
 *
 * The page's own headers (`Sec-Fetch-Site`, `Origin`) stop other sites' pages from uploading, not scripts, which can
 * send any header. What keeps scripts in bounds is the content check, the rate limit and the cap on what the bucket
 * holds.
 *
 * Errors are JSON `{ "error": "..." }`, a few words the page shows in its own sentence, with the status: 400 body
 * shorter or longer than it said, or no client address; 403 not from this site; 404 unknown or expired link; 405 wrong
 * method; 411 no length; 413 too big; 415 not a 3MF from the page; 429 too many uploads; 503 the bucket is full.
 */

import { KEEP_MINUTES, MAX_BYTES } from '../src/lib/slicers';
import { qty } from '../src/lib/text';
import { onlyOurs } from './zip';

export { MAX_BYTES };

/**
 * The bindings wrangler.jsonc gives the worker, typed only as far as this file uses them (`npx wrangler types` writes
 * the full Workers types). Keeping them small lets the tests run the worker in Node against a bucket in a `Map`.
 * Previews get their own `FILES` bucket and `UPLOADS` namespace from the `previews` block. Both buckets are in the
 * EU jurisdiction.
 */
export interface Env {
  /** R2 bucket holding the uploaded 3MFs, keyed by the random key alone. */
  FILES: {
    put(key: string, body: ReadableStream<Uint8Array>, options: { httpMetadata: { contentType: string; contentDisposition: string } }): Promise<unknown>;
    get(key: string): Promise<{ body: ReadableStream; size: number; uploaded: Date; writeHttpMetadata(headers: Headers): void } | null>;
    delete(key: string): Promise<void>;
    list(options?: { cursor?: string }): Promise<{ objects: { size: number; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
  };
  /** Rate limit of 10 uploads a minute, counted per client (see `client()`). */
  UPLOADS: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** The static app in dist/, for any request this worker does not answer itself. */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** How long after its upload a file can be fetched, in ms. */
export const KEEP_MS = KEEP_MINUTES * 60 * 1000;
/**
 * The most the files whose links still work may add up to, in bytes. Expired files wait for the lifecycle rule but
 * no longer count, so a full bucket frees itself within `KEEP_MINUTES`. Uploads that arrive at the same moment are
 * each checked against the same total, so together they can pass it, each by at most `MAX_BYTES`; the rate limit
 * keeps that small, and a counter that reserves space (a Durable Object) is not worth it here.
 */
export const MAX_STORED = 1024 ** 3;
/** The most pages of 1000 files read to add up the bucket. Past them it counts as full. */
const PAGES = 20;
/** A key as `random()` makes it: 32 lowercase hex digits. Anything else under /f/ goes to the assets. */
const KEY = /^[0-9a-f]{32}$/;
/**
 * The first entry of every 3MF the page writes (threemf.ts), and how many bytes reach the end of its name. A quick
 * look before anything else, not a security check: zip.ts checks the whole file.
 */
const FIRST = '[Content_Types].xml', HEAD = 30 + FIRST.length;

export default {
  /**
   * Sends a request to the upload, to a kept file, or on to the static app.
   *
   * @param request - Any request wrangler.jsonc lets through (`/api/*` and `/f/*`).
   * @param env - The bindings.
   * @returns The upload's answer, the file, or what the assets give for the path (their 404 page for unknown ones).
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/files') return request.method === 'POST' ? put(request, url, env) : answer({ error: 'use POST' }, 405, { Allow: 'POST' });
    const [, f, key] = url.pathname.split('/');
    if (f === 'f' && KEY.test(key) && (request.method === 'GET' || request.method === 'HEAD')) return get(key, env, request.method === 'HEAD');
    return env.ASSETS.fetch(request);
  }
};

/**
 * Keeps an uploaded 3MF under a new random key. The checks run cheapest first and all before R2 is touched: where
 * the request comes from, its type, its declared length, the client's address and the rate limit, then the first
 * bytes of the body, and last how full the bucket is. The body is never held whole: only its first `HEAD` bytes are
 * read here, and the rest streams to R2 through the entry check and the length check, either of which fails the put.
 *
 * @param request - The POST from the page, with the 3MF as its body and its length in `Content-Length`.
 * @param url - Its URL: `?name=` names the file, and its origin starts the link, so a preview links to itself.
 * @param env - The bindings.
 * @returns 201 with `{ url }`, the link a slicer can fetch; or 400, 403, 411, 413, 415, 429 or 503 with `{ error }`.
 */
async function put(request: Request, url: URL, env: Env): Promise<Response> {
  if (!sameSite(request, url)) return answer({ error: 'not from this site' }, 403);
  if (!request.headers.get('Content-Type')?.startsWith('model/3mf')) return answer({ error: 'not a 3MF' }, 415);
  const declared = request.headers.get('Content-Length') ?? '';
  if (!/^\d+$/.test(declared)) return answer({ error: 'no length given' }, 411);
  const length = Number(declared);
  if (length > MAX_BYTES) return tooBig();
  // Cloudflare always sends the address; only `wrangler dev` on localhost may lack it.
  const ip = request.headers.get('CF-Connecting-IP') ?? (url.hostname === 'localhost' ? 'localhost' : null);
  if (ip === null) return answer({ error: 'no client address' }, 400);
  if (!(await env.UPLOADS.limit({ key: client(ip) })).success) return answer({ error: 'too many uploads, wait a minute' }, 429, { 'Retry-After': '60' });
  if (!request.body) return answer({ error: 'not a 3MF' }, 415);
  const { head, whole } = await peek(request.body, HEAD);
  if (!madeHere(head)) { await whole.cancel(); return answer({ error: 'not a 3MF' }, 415); }
  if ((await kept(env)) + length > MAX_STORED) {
    await whole.cancel();
    return answer({ error: 'storage is full' }, 503);
  }
  const name = filename(url.searchParams.get('name')), key = random(), check = onlyOurs();
  try {
    await env.FILES.put(key, whole.pipeThrough(check.stream).pipeThrough(sized(length)), { httpMetadata: { contentType: 'model/3mf', contentDisposition: `attachment; filename="${name}"` } });
  } catch {
    return check.refused() ? answer({ error: 'not a 3MF from the page' }, 415) : answer({ error: 'wrong length' }, 400);
  }
  return answer({ url: `${url.origin}/f/${key}/${name}` }, 201);
}

/**
 * How many bytes the files whose links still work add up to. Lists the bucket a page of 1000 at a time.
 *
 * @param env - The bindings.
 * @returns The total, or `Infinity` when the bucket holds more than `PAGES` pages.
 */
async function kept(env: Env): Promise<number> {
  let total = 0, cursor: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const list = await env.FILES.list({ cursor });
    for (const o of list.objects) if (Date.now() - o.uploaded.getTime() <= KEEP_MS) total += o.size;
    if (!list.truncated) return total;
    cursor = list.cursor;
  }
  return Infinity;
}

/**
 * Serves a kept file while it is younger than `KEEP_MS`. An older one is deleted when it is asked for (deletes cost
 * nothing in R2); the lifecycle rule removes the rest after about a day. The name at the end of the path is not checked: the key alone finds the
 * file, and the name is there for slicers that read it from the path.
 *
 * @param key - The random key from the link.
 * @param env - The bindings.
 * @param head - Whether this is a HEAD request, answered with the headers and no body.
 * @returns The file with the type and name stored at upload, never cached; or 404 with `{ error }`.
 */
async function get(key: string, env: Env, head: boolean): Promise<Response> {
  const file = await env.FILES.get(key);
  if (!file) return gone();
  if (Date.now() - file.uploaded.getTime() > KEEP_MS) { await file.body.cancel(); await env.FILES.delete(key); return gone(); }
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Length': String(file.size), 'X-Content-Type-Options': 'nosniff' });
  file.writeHttpMetadata(headers);
  return new Response(head ? null : file.body, { headers });
}

/**
 * Whether a request comes from this site's own page. Browsers send `Sec-Fetch-Site`; without it, `Origin` must be
 * this site's. A request with neither, such as from a script outside a browser, is refused.
 *
 * @param request - The upload.
 * @param url - Its URL, whose origin is this site's.
 * @returns True for a same-origin request.
 */
function sameSite(request: Request, url: URL): boolean {
  const site = request.headers.get('Sec-Fetch-Site');
  return site === null ? request.headers.get('Origin') === url.origin : site === 'same-origin';
}

/**
 * The rate limit's key for an address. One IPv6 user usually holds a whole /56 (256 /64s), so that counts as one
 * client. An IPv4 address written as IPv6 (`::ffff:198.51.100.1`) counts as the IPv4 address.
 *
 * @param ip - The client's address, as `CF-Connecting-IP` gives it.
 * @returns An IPv4 address as it is, or the /56 prefix of an IPv6 address, such as "2001:db8:0:ab00::/56".
 */
export function client(ip: string): string {
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1);
  if (!ip.includes(':')) return ip;
  const [left, right = []] = ip.toLowerCase().split('::').map((s) => (s ? s.split(':') : []));
  // "::" stands for as many zero groups as make eight.
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  // The /56 ends halfway through the fourth group.
  const fourth = `${groups[3].padStart(4, '0').slice(0, 2)}00`;
  return `${[...groups.slice(0, 3), fourth].map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/56`;
}

/**
 * Reads the start of a stream without losing it.
 *
 * @param body - The stream.
 * @param n - How many bytes to look at.
 * @returns The first `n` bytes (fewer if the stream is shorter), and a stream of all of it that reads the rest only
 *   as it is pulled, so memory holds no more than a chunk or two.
 */
async function peek(body: ReadableStream<Uint8Array>, n: number): Promise<{ head: Uint8Array; whole: ReadableStream<Uint8Array> }> {
  const reader = body.getReader(), chunks: Uint8Array[] = [];
  let have = 0;
  while (have < n) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    have += value.length;
  }
  const head = new Uint8Array(Math.min(have, n));
  for (let at = 0, i = 0; at < head.length; i++) { const part = chunks[i].subarray(0, head.length - at); head.set(part, at); at += part.length; }
  const whole = new ReadableStream<Uint8Array>({
    start: (c) => { for (const chunk of chunks) c.enqueue(chunk); },
    pull: async (c) => { const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value); },
    cancel: (reason) => reader.cancel(reason)
  });
  return { head, whole };
}

/**
 * Whether bytes start the way threemf.ts starts every file: a zip whose first entry is `[Content_Types].xml`. Only
 * the first local header is read, without unzipping. A crafted file can still pass; an arbitrary zip cannot.
 *
 * @param head - The first `HEAD` bytes of the upload.
 * @returns True when the signature, the name's length and the name all match.
 */
function madeHere(head: Uint8Array): boolean {
  if (head.length < HEAD) return false;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  return view.getUint32(0, true) === 0x04034b50 && view.getUint16(26, true) === FIRST.length && new TextDecoder().decode(head.subarray(30, HEAD)) === FIRST;
}

/**
 * A pass-through that fails unless exactly `length` bytes go through it. R2 takes a stream only when its length is
 * known, which Workers' `FixedLengthStream` gives it; Node, where the tests run, has none, so there the same check is
 * made by hand.
 *
 * @param length - The length the upload declared.
 * @returns The stream to pipe the body through.
 */
function sized(length: number): TransformStream<Uint8Array, Uint8Array> {
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  if (Fixed) return new Fixed(length);
  let seen = 0;
  return new TransformStream({
    transform: (chunk, c) => { seen += chunk.length; if (seen > length) throw new Error('longer than declared'); c.enqueue(chunk); },
    flush: () => { if (seen !== length) throw new Error('shorter than declared'); }
  });
}

/**
 * A file name safe for a URL path and a `Content-Disposition` header.
 *
 * @param asked - The name the page sent, with or without `.3mf`; `null` when there was none.
 * @returns Letters, digits, `-` and `_` from it, at most 64, ending in `.3mf`; "benchy.3mf" when nothing is left.
 */
export function filename(asked: string | null): string {
  const stem = (asked ?? '').replace(/\.3mf$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return `${stem || 'benchy'}.3mf`;
}

/**
 * A new key for a file, from the platform's cryptographic random source.
 *
 * @returns 128 random bits as 32 lowercase hex digits, matching `KEY`.
 */
function random(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A JSON answer that no cache keeps.
 *
 * @param json - The body: `{ url }` or `{ error }`.
 * @param status - The HTTP status.
 * @param headers - Extra headers, such as `Retry-After`.
 * @returns The response.
 */
const answer = (json: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(json, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

/** @returns 413 for an upload over `MAX_BYTES`. */
const tooBig = () => answer({ error: `over ${qty(MAX_BYTES / 1024 ** 2, 'MB')}` }, 413);

/** @returns 404 for a link that never existed or has expired; the two are not told apart. */
const gone = () => answer({ error: 'link expired' }, 404);
