/**
 * Where the export button sends the shape: a download, or a slicer that fetches it from a link. Slicers open
 * `scheme://open?file=<https URL>` and download the file themselves; they cannot read the page's own `blob:` URLs, so
 * the file is uploaded first (worker/index.ts serves it for `KEEP_MINUTES`; R2 deletes it after about a day).
 *
 * Only slicers that fetch from any https host are offered, read from their source: OrcaSlicer, Cura (`_openUrl()` in
 * CuraApplication.py, which names the file from `Content-Disposition: attachment; filename=...` and reads it as STL
 * without one) and Creality Print (`import_model_id()` in Plater.cpp, which names it from the end of the URL path).
 * Bambu Studio and PrusaSlicer fetch only from their own lists of sites. Anycubic's `acnext://` has no documented
 * format.
 */
/**
 * How long a link to an upload works. A slicer fetches the file at once; this leaves time to install one. The file
 * itself stays in R2 until the bucket's lifecycle rule deletes it, about a day later.
 */
export const KEEP_MINUTES = 60;
/** A number of minutes in words: "15 minutes", "1 hour", "2 hours". */
export const minutes = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`);
/** `KEEP_MINUTES` in words, as the page says it. */
export const LASTING = minutes(KEEP_MINUTES);
/** The largest upload the site keeps, in bytes. A larger mesh is offered as a download instead. */
export const MAX_BYTES = 64 * 1024 * 1024;

export const SLICERS = {
  orca: { name: 'OrcaSlicer', short: 'Orca', scheme: 'orcaslicer' },
  cura: { name: 'Cura', short: 'Cura', scheme: 'cura' },
  creality: { name: 'Creality Print', short: 'Creality', scheme: 'crealityprintlink' }
} as const;
export type Slicer = keyof typeof SLICERS;
export type Target = 'stl' | '3mf' | Slicer;

export const isSlicer = (t: Target): t is Slicer => t in SLICERS;

/** What the page says before anything is sent to `slicer`, so that pressing the button never uploads unannounced. */
export const notice = (slicer: Slicer) =>
  `Open in ${SLICERS[slicer].name} uploads the mesh as a 3MF. The link works for ${LASTING} and the file is deleted after about a day. Nothing else leaves your device.`;

/** The link that opens `url` in the slicer. */
export const link = (slicer: Slicer, url: string) => `${SLICERS[slicer].scheme}://open?file=${encodeURIComponent(url)}`;

/** The page can upload only where worker/index.ts serves it: the site, its previews (`<id>.preview.benchysdf.fyi` and
 * `*.workers.dev`), and `wrangler dev`. */
export const uploads = ({ protocol, hostname }: { protocol: string; hostname: string }) =>
  (protocol === 'https:' && (hostname === 'benchysdf.fyi' || hostname.endsWith('.benchysdf.fyi') || hostname.endsWith('.workers.dev'))) || (protocol === 'http:' && hostname === 'localhost');

/** The choices of the export button, 3MF first (it is about a quarter of the STL), slicers only where the page can upload. */
export function targets(canUpload: boolean): { value: Target; label: string; icon: 'download' | 'layers' }[] {
  const slicers = canUpload ? Object.entries(SLICERS).map(([id, s]) => ({ value: id as Slicer, label: s.name, icon: 'layers' as const })) : [];
  return [{ value: '3mf', label: '3MF file', icon: 'download' }, { value: 'stl', label: 'STL file', icon: 'download' }, ...slicers];
}

/** Uploads a 3MF and gives the https URL it can be fetched from for the next `KEEP_MINUTES`. Throws the site's reason when it refuses. */
export async function upload(file: Blob, name: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`/api/files?name=${encodeURIComponent(name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'model/3mf' }, signal });
  const answer = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !answer.url) throw new Error(answer.error ?? `the upload failed (${response.status})`);
  return answer.url;
}
