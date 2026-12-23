/**
 * Checks, while an upload streams through, that it is a zip of exactly the entries the page's 3MF holds (threemf.ts):
 * `[Content_Types].xml`, `_rels/.rels` and `3D/3dmodel.model`. A slicer project can carry its own settings and start
 * G-code in further entries, such as `Metadata/project_settings.config`; this is what keeps such a file off the site.
 *
 * Slicers read a zip from its central directory at the end, so that is checked too: each of its entries must name one
 * of the local entries walked before it, at the same offset, and the file must end right after its end record. Entry
 * data itself is not read, only skipped, so nothing hidden inside it can be reached from the directory.
 */

/** The entries of every 3MF the page writes, each exactly once. */
export const ENTRIES = ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model'];
const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50;

/**
 * A pass-through that errors unless the bytes are one of the page's 3MFs, as described above.
 *
 * @returns The stream to pipe the upload through, and `refused()`, which says whether it errored for that reason
 *   (and not because the upload broke off), with the reason.
 */
export function onlyOurs(): { stream: TransformStream<Uint8Array, Uint8Array>; refused: () => string } {
  let pending = new Uint8Array(0), skip = 0, at = 0, central = -1, centrals = 0, done = false, why = '';
  // Offset of each local entry, by its name.
  const locals = new Map<string, number>();
  const refuse = (reason: string): never => { why = reason; throw new Error(reason); };

  /** Reads one record from the front of `pending`; false when more bytes are needed first. */
  function record(): boolean {
    if (!pending.length) return false;
    if (done) refuse('bytes after the end');
    if (pending.length < 4) return false;
    const view = new DataView(pending.buffer, pending.byteOffset, pending.byteLength), sig = view.getUint32(0, true);
    const name = (from: number, n: number) => new TextDecoder().decode(pending.subarray(from, from + n));
    if (sig === LOCAL && central < 0) {
      if (pending.length < 30) return false;
      const n = view.getUint16(26, true);
      if (view.getUint16(6, true) !== 0 || view.getUint16(8, true) !== 8 || view.getUint16(28, true) !== 0 || n > 64) refuse('an entry the page does not write');
      if (pending.length < 30 + n) return false;
      const entry = name(30, n);
      if (!ENTRIES.includes(entry) || locals.has(entry)) refuse(`an entry the page does not write: ${entry}`);
      locals.set(entry, at);
      consume(30 + n);
      skip = view.getUint32(18, true);
    } else if (sig === CENTRAL && locals.size === ENTRIES.length) {
      if (pending.length < 46) return false;
      const n = view.getUint16(28, true);
      if (view.getUint16(30, true) !== 0 || view.getUint16(32, true) !== 0 || n > 64) refuse('a directory the page does not write');
      if (pending.length < 46 + n) return false;
      if (locals.get(name(46, n)) !== view.getUint32(42, true)) refuse('a directory that does not match the entries');
      if (central < 0) central = at;
      centrals++;
      consume(46 + n);
    } else if (sig === END && centrals === ENTRIES.length) {
      if (pending.length < 22) return false;
      const ok = view.getUint16(8, true) === centrals && view.getUint16(10, true) === centrals && view.getUint32(12, true) === at - central &&
        view.getUint32(16, true) === central && view.getUint16(20, true) === 0;
      if (!ok) refuse('an end record that does not match');
      consume(22);
      done = true;
    } else refuse('not a 3MF from the page');
    return true;
  }
  function consume(n: number) { pending = pending.subarray(n); at += n; }

  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      c.enqueue(chunk);
      let rest = chunk;
      while (rest.length) {
        if (skip) { const n = Math.min(skip, rest.length); skip -= n; at += n; rest = rest.subarray(n); continue; }
        // Only headers wait here, so this holds at most a header and a short name.
        const joined = new Uint8Array(pending.length + rest.length);
        joined.set(pending); joined.set(rest, pending.length);
        pending = joined; rest = new Uint8Array(0);
        while (!skip && record()) { /* next record */ }
        if (skip && pending.length) { rest = pending; pending = new Uint8Array(0); }
      }
    },
    flush() { if (!done) refuse('cut short'); }
  });
  return { stream, refused: () => why };
}
