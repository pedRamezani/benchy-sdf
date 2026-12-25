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
 * A link is meant only for the user who just pressed the button, on their own device; no other use is supported.
 * An upload is taken only from this site's own page, and only when it is laid out like the page's 3MF (zip.ts: a
 * cheap filter against arbitrary zips, which does not look inside the entries, so it says nothing about what a file
 * holds). It is never held in memory: it streams to R2, through that check. The other checks run before any R2
 * operation, so a request they refuse costs none.
 *
 * The page's own headers (`Sec-Fetch-Site`, `Origin`) stop other sites' pages from uploading, not scripts, which can
 * send any header. What bounds a script is `MAX_BYTES` and the rate limit, 4 uploads a minute per client. The bucket
 * has no cap of its own: adding it up would cost a list operation per 1000 files on every upload, and too many tiny
 * files could block uploads for a day. So a script can add storage, up to 256 MB a minute per client (an IPv4
 * address or an IPv6 /48), which costs cents a day and is gone a day later.
 *
 * Errors are JSON `{ "error": "..." }`, a few words the page shows in its own sentence, with the status: 400 body
 * shorter or longer than it said, or no client address; 403 not from this site; 404 unknown or expired link; 405 wrong
 * method; 411 no length; 413 too big; 415 not a 3MF from the page; 429 too many uploads; 503 R2 did not store it.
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
    head(key: string): Promise<{ size: number; uploaded: Date; writeHttpMetadata(headers: Headers): void } | null>;
    put(key: string, body: ReadableStream<Uint8Array>, options: { httpMetadata: { contentType: string; contentDisposition: string } }): Promise<unknown>;
    get(key: string): Promise<{ body: ReadableStream; size: number; uploaded: Date; writeHttpMetadata(headers: Headers): void } | null>;
    delete(key: string): Promise<void>;
  };
  /** Rate limit of 4 uploads a minute, counted per client (see `client()`). */
  UPLOADS: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** The static app in dist/, for any request this worker does not answer itself. */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** How long after its upload a file can be fetched, in ms. */
export const KEEP_MS = KEEP_MINUTES * 60 * 1000;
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
 * the request comes from, its type, its declared length, the client's address and the rate limit, and last the first
 * bytes of the body. An upload costs one R2 operation, the put. The body is never held whole: only its first `HEAD` bytes are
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
  const name = filename(url.searchParams.get('name')), key = random(), check = onlyOurs(), size = sized(length);
  try {
    await env.FILES.put(key, whole.pipeThrough(check.stream).pipeThrough(size.stream), { httpMetadata: { contentType: 'model/3mf', contentDisposition: `attachment; filename="${name}"` } });
  } catch (e) {
    if (check.refused()) return answer({ error: 'not a 3MF from the page' }, 415);
    if (size.wrong()) return answer({ error: 'wrong length' }, 400);
    // Anything else is R2 failing, or the upload breaking off; either way it is worth a line in the logs.
    console.error('upload not stored:', e);
    return answer({ error: 'storage unavailable' }, 503);
  }
  return answer({ url: `${url.origin}/f/${key}/${name}` }, 201);
}

/**
 * Serves a kept file while it is younger than `KEEP_MS`. An older one is deleted when it is asked for (deletes cost
 * nothing in R2); the lifecycle rule removes the rest after about a day. A HEAD request reads only the
 * file's metadata, never its body. The name at the end of the path is not checked: the key alone finds the file, and
 * the name is there for slicers that read it from the path.
 *
 * @param key - The random key from the link.
 * @param env - The bindings.
 * @param head - Whether this is a HEAD request, answered with the headers and no body.
 * @returns The file with the type and name stored at upload, never cached; or 404 with `{ error }`.
 */
async function get(key: string, env: Env, head: boolean): Promise<Response> {
  // A GET opens the body; a HEAD reads only the metadata.
  const got = head ? null : await env.FILES.get(key), file = head ? await env.FILES.head(key) : got;
  if (!file) return gone();
  if (Date.now() - file.uploaded.getTime() > KEEP_MS) {
    await got?.body.cancel();
    await env.FILES.delete(key);
    return gone();
  }
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Length': String(file.size), 'X-Content-Type-Options': 'nosniff' });
  file.writeHttpMetadata(headers);
  return new Response(got?.body ?? null, { headers });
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
 * The rate limit's key for an address. An IPv6 /48 counts as one client: one person can get a whole /48 for free
 * (from a tunnel broker, for example), which would otherwise give them 256 /56s or 65,536 /64s of keys. Customers of
 * an ISP that hands out /56s may therefore share a limit. An IPv4 address written as IPv6 (`::ffff:198.51.100.1`)
 * counts as the IPv4 address.
 *
 * @param ip - The client's address, as `CF-Connecting-IP` gives it.
 * @returns An IPv4 address as it is, or the /48 prefix of an IPv6 address, such as "2001:db8:0::/48".
 */
export function client(ip: string): string {
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1);
  if (!ip.includes(':')) return ip;
  const [left, right = []] = ip.toLowerCase().split('::').map((s) => (s ? s.split(':') : []));
  // "::" stands for as many zero groups as make eight.
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/48`;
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
 * A pass-through that fails unless exactly `length` bytes go through it. It counts them itself, so a mismatch can be
 * told apart from R2 failing, then hands them to Workers' `FixedLengthStream`, without which R2 does not take a
 * stream (Node, where the tests run, has none and needs none).
 *
 * @param length - The length the upload declared.
 * @returns The stream to pipe the body through, and `wrong()`, which says whether it failed for a wrong length.
 */
function sized(length: number): { stream: ReadableWritablePair<Uint8Array, Uint8Array>; wrong: () => boolean } {
  let seen = 0, wrong = false;
  const fail = (why: string): never => { wrong = true; throw new Error(why); };
  const count = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, c) => { seen += chunk.length; if (seen > length) fail('longer than declared'); c.enqueue(chunk); },
    flush: () => { if (seen !== length) fail('shorter than declared'); }
  });
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
  const readable = Fixed ? count.readable.pipeThrough(new Fixed(length)) : count.readable;
  return { stream: { writable: count.writable, readable }, wrong: () => wrong };
}

/**
 * A file name safe for a URL path and a `Content-Disposition` header.
 *
 * @param asked - The name the page sent, with or without `.3mf`; `null` when there was none.
 * @returns Letters, digits, `-` and `_` from it, at most 64, ending in `.3mf`; "benchy.3mf" when nothing is left.
 */
export function filename(asked: string | null): string {
  // Cut first: the trimming below is slow on a long run of dashes.
  const stem = (asked ?? '').slice(0, 200).replace(/\.3mf$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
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
