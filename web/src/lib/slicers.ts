/**
 * Where the export button sends the shape: a download, or a slicer that fetches it from a link. Slicers open
 * `scheme://open?file=<https URL>` and download the file themselves; they cannot read the page's own `blob:` URLs, so
 * the file is uploaded first (worker/index.ts keeps it for `KEEP_MINUTES`).
 *
 * Only slicers that fetch from any https host are offered, read from their source: OrcaSlicer, Cura (`_openUrl()` in
 * CuraApplication.py, which names the file from `Content-Disposition: attachment; filename=...` and reads it as STL
 * without one) and Creality Print (`import_model_id()` in Plater.cpp, which names it from the end of the URL path).
 * Bambu Studio and PrusaSlicer fetch only from their own lists of sites. Anycubic's `acnext://` has no documented
 * format.
 */
/** How long an uploaded file can be fetched. A slicer fetches it at once; this leaves time to install one. */
export const KEEP_MINUTES = 15;

export const SLICERS = {
  orca: { name: 'OrcaSlicer', short: 'Orca', scheme: 'orcaslicer' },
  cura: { name: 'Cura', short: 'Cura', scheme: 'cura' },
  creality: { name: 'Creality Print', short: 'Creality', scheme: 'crealityprintlink' }
} as const;
export type Slicer = keyof typeof SLICERS;
export type Target = 'stl' | '3mf' | Slicer;

export const isSlicer = (t: Target): t is Slicer => t in SLICERS;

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

/** Uploads a 3MF and gives the https URL it can be fetched from for the next `KEEP_MINUTES`. */
export async function upload(file: Blob, name: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(`/api/files?name=${encodeURIComponent(name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'model/3mf' }, signal });
  const answer = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!response.ok || !answer.url) throw new Error(answer.error ?? `the upload failed (${response.status})`);
  return answer.url;
}
