/**
 * The Cloudflare Worker in front of the app. Pages and assets come straight from dist/ (wrangler.jsonc sends only
 * /api/* and /f/* here). It keeps a 3MF in R2 for a quarter of an hour so a slicer can fetch it:
 *
 *   POST /api/files?name=boat  with the 3MF as body  →  { "url": "https://benchysdf.fyi/f/<key>/boat.3mf" }
 *   GET  /f/<key>/boat.3mf                            →  the file, for KEEP_MINUTES after the upload
 *
 * The key is 128 random bits, so a file can be fetched only by whoever has its link. An R2 lifecycle rule deletes
 * files a day old (a day is the shortest it allows); this worker refuses them sooner. Cura names the file from
 * Content-Disposition and Creality Print from the end of the path, so both carry the name.
 *
 * Errors are JSON `{ "error": "..." }` with a status the page shows as it is: 405 wrong method, 413 too big,
 * 415 not a 3MF, 429 too many uploads, 404 unknown or expired link.
 */

import { KEEP_MINUTES } from '../src/lib/slicers';

/**
 * The bindings wrangler.jsonc gives the worker, typed only as far as this file uses them (`npx wrangler types` writes
 * the full Workers types). Keeping them small lets the tests run the worker in Node against a bucket in a `Map`.
 * Previews get their own `FILES` bucket and `UPLOADS` namespace from the `previews` block.
 */
export interface Env {
  /** R2 bucket holding the uploaded 3MFs, keyed by the random key alone. */
  FILES: {
    put(key: string, body: ArrayBuffer, options: { httpMetadata: { contentType: string; contentDisposition: string } }): Promise<unknown>;
    get(key: string): Promise<{ body: ReadableStream; size: number; uploaded: Date; writeHttpMetadata(headers: Headers): void } | null>;
    delete(key: string): Promise<void>;
  };
  /** Rate limit of 10 uploads a minute, counted per client address. */
  UPLOADS: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** The static app in dist/, for any request this worker does not answer itself. */
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** The largest upload kept, in bytes. The boat at the finest detail is under 2 MB as a 3MF. */
export const MAX_BYTES = 64 * 1024 * 1024;
/** How long after its upload a file can be fetched, in ms. */
export const KEEP_MS = KEEP_MINUTES * 60 * 1000;
/** A key as `random()` makes it: 32 lowercase hex digits. Anything else under /f/ goes to the assets. */
const KEY = /^[0-9a-f]{32}$/;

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
 * Keeps an uploaded 3MF under a new random key. Checks run cheapest first: the rate limit, the declared size, then
 * the body itself, which must be a zip no larger than `MAX_BYTES`.
 *
 * @param request - The POST, with the 3MF as its body.
 * @param url - Its URL: `?name=` names the file, and its origin starts the link, so a preview links to itself.
 * @param env - The bindings.
 * @returns 201 with `{ url }`, the link a slicer can fetch; or 429, 413 or 415 with `{ error }`.
 */
async function put(request: Request, url: URL, env: Env): Promise<Response> {
  const who = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.UPLOADS.limit({ key: who })).success) return answer({ error: 'too many uploads, try again in a minute' }, 429, { 'Retry-After': '60' });
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BYTES) return tooBig();
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return tooBig();
  // A 3MF is a zip, which starts with "PK\3\4". Nothing else is kept.
  const head = new Uint8Array(body, 0, Math.min(4, body.byteLength));
  if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 3 || head[3] !== 4) return answer({ error: 'only 3MF files are kept' }, 415);
  const name = filename(url.searchParams.get('name')), key = random();
  await env.FILES.put(key, body, { httpMetadata: { contentType: 'model/3mf', contentDisposition: `attachment; filename="${name}"` } });
  return answer({ url: `${url.origin}/f/${key}/${name}` }, 201);
}

/**
 * Serves a kept file while it is younger than `KEEP_MS`, and deletes it once it is older. The name at the end of the
 * path is not checked: the key alone finds the file, and the name is there for slicers that read it from the path.
 *
 * @param key - The random key from the link.
 * @param env - The bindings.
 * @param head - Whether this is a HEAD request, answered with the headers and no body.
 * @returns The file with the type and name stored at upload, never cached; or 404 with `{ error }`.
 */
async function get(key: string, env: Env, head: boolean): Promise<Response> {
  const file = await env.FILES.get(key);
  if (!file) return gone();
  if (Date.now() - file.uploaded.getTime() > KEEP_MS) { await env.FILES.delete(key); return gone(); }
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Length': String(file.size), 'X-Content-Type-Options': 'nosniff' });
  file.writeHttpMetadata(headers);
  return new Response(head ? null : file.body, { headers });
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

/** @returns 413, telling the person to choose a coarser Detail, which makes a smaller file. */
const tooBig = () => answer({ error: `the file is larger than ${MAX_BYTES / 1024 / 1024} MB; choose a coarser Detail` }, 413);

/** @returns 404 for a link that never existed or has expired; the two are not told apart. */
const gone = () => answer({ error: 'this link has expired; open the shape in the slicer again from the app' }, 404);
