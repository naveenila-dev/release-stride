import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  root: 'src/web',
  // Share static assets with the documentation site, which is served directly from docs/.
  publicDir: '../../docs/public',
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: { host: 'localhost', strictPort: true, proxy: { '/api': 'http://127.0.0.1:3001' } }
});
