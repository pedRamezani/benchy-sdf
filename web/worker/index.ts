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
 */

import { KEEP_MINUTES } from '../src/lib/slicers';

/** The parts of the Workers types this uses; `npx wrangler types` writes all of them. */
export interface Env {
  FILES: {
    put(key: string, body: ArrayBuffer, options: { httpMetadata: { contentType: string; contentDisposition: string } }): Promise<unknown>;
    get(key: string): Promise<{ body: ReadableStream; size: number; uploaded: Date; writeHttpMetadata(headers: Headers): void } | null>;
    delete(key: string): Promise<void>;
  };
  UPLOADS: { limit(options: { key: string }): Promise<{ success: boolean }> };
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export const MAX_BYTES = 64 * 1024 * 1024;
export const KEEP_MS = KEEP_MINUTES * 60 * 1000;
const KEY = /^[0-9a-f]{32}$/;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/files') return request.method === 'POST' ? put(request, url, env) : answer({ error: 'use POST' }, 405, { Allow: 'POST' });
    const [, f, key] = url.pathname.split('/');
    if (f === 'f' && KEY.test(key) && (request.method === 'GET' || request.method === 'HEAD')) return get(key, env, request.method === 'HEAD');
    return env.ASSETS.fetch(request);
  }
};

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

async function get(key: string, env: Env, head: boolean): Promise<Response> {
  const file = await env.FILES.get(key);
  if (!file) return gone();
  if (Date.now() - file.uploaded.getTime() > KEEP_MS) { await env.FILES.delete(key); return gone(); }
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Length': String(file.size), 'X-Content-Type-Options': 'nosniff' });
  file.writeHttpMetadata(headers);
  return new Response(head ? null : file.body, { headers });
}

/** A safe file name ending in .3mf: letters, digits, `-` and `_` from what the page sent, or "benchy". */
export function filename(asked: string | null): string {
  const stem = (asked ?? '').replace(/\.3mf$/i, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return `${stem || 'benchy'}.3mf`;
}

function random(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const answer = (json: object, status: number, headers: Record<string, string> = {}) =>
  Response.json(json, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const tooBig = () => answer({ error: `the file is larger than ${MAX_BYTES / 1024 / 1024} MB; choose a coarser Detail` }, 413);
const gone = () => answer({ error: 'this link has expired; open the shape in the slicer again from the app' }, 404);
