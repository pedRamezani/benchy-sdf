import { copyFileSync, readFileSync } from 'node:fs';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { defineConfig } from 'vitest/config';

/** Embeds the distance field and writes ../viewer.html, which opens by double click without a server. */
function standalone(): Plugin {
  return {
    name: 'standalone',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html) => {
        const data = readFileSync('public/benchy.bin').toString('base64');
        return html.replace('</body>', () => `<script type="text/plain" id="field-data">${data}</script></body>`);
      }
    },
    closeBundle: () => copyFileSync('dist/index.html', '../viewer.html')
  };
}

export default defineConfig({
  assetsInclude: ['**/*.wasm'],
  plugins: [svelte(), viteSingleFile(), standalone()],
  build: { copyPublicDir: false, chunkSizeWarningLimit: 1e6 },
  test: { include: ['tests/*.test.ts'] }
});
