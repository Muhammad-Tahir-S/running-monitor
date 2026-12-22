import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import type { Plugin } from 'vite';

// Preload the Latin Geist files so they arrive alongside the CSS instead of after it: otherwise the first screen is
// drawn in the system font and re-flows when Geist lands (the "flash" on first load). The single-file build inlines them.
function preloadFonts(): Plugin {
  return {
    name: 'preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {}).filter((f) => /geist(-mono)?-latin-wght-normal-[^/]*\.woff2$/.test(f));
        return files.map((f) => ({ tag: 'link', attrs: { rel: 'preload', href: '/' + f, as: 'font', type: 'font/woff2', crossorigin: '' }, injectTo: 'head' as const }));
      },
    },
  };
}

// `vite build` → normal multi-file site (dist/). `vite build --mode single` → one self-contained index.html.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'single' ? [viteSingleFile()] : [preloadFonts()])],
  // classic (not module) workers: module workers from blob: URLs fail in opaque-origin pages such as a sandboxed preview
  worker: { format: 'iife' },
  // source maps: the code is public anyway, and they make errors in the live app readable
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', target: 'es2020', sourcemap: mode !== 'single' },
}));
