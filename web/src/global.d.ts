/** What the page finds on window: claude.ai's API when it is hosted there, and in development a handle for the tests. */
import type { Renderer } from './lib/renderer';

declare global {
  interface Window {
    claude?: { use?(what: 'downloads'): Promise<{ save(file: { filename: string; data: Blob }): Promise<void> } | undefined> };
    benchy?: { renderer: Renderer };
  }
}
