/** Hands a file to the person: a normal download, or claude.ai's own dialog when the page is hosted there as an artifact. */
export async function save(filename: string, data: Blob) {
  const claude = (window as any).claude;
  if (claude?.use) {
    const downloads = await claude.use('downloads');
    if (!downloads) throw new Error('downloads are not available in this view');
    try { await downloads.save({ filename, data }); }
    catch (e: any) { throw new Error(e?.code === 'declined' ? 'the download was declined' : (e?.message ?? String(e))); }
    return;
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(data), download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
