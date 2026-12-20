import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

// `vite build` → normal multi-file site (dist/). `vite build --mode single` → one self-contained index.html.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'single' ? [viteSingleFile()] : [])],
  worker: { format: 'es' },
  build: { outDir: mode === 'single' ? 'dist-single' : 'dist', target: 'es2020' },
}));
