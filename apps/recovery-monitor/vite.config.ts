import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build` → normal multi-file site (dist/). `vite build --mode single` → one self-contained index.html.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'single' ? [viteSingleFile()] : [])],
  // classic (not module) workers: module workers from blob: URLs fail in opaque-origin pages such as a sandboxed preview
  worker: { format: 'iife' },
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', target: 'es2020' },
}));
