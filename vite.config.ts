import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  root: 'src/web',
  // Separate dependency caches and process locks for independently running APIs.
  cacheDir: process.env.API_PORT
    ? `../../node_modules/.vite/dev-api-${process.env.API_PORT}`
    : undefined,
  // Share static assets with the documentation site, which is served directly from docs/.
  publicDir: '../../docs/public',
  build: { outDir: '../../dist/web', emptyOutDir: true },
  server: {
    host: 'localhost',
    strictPort: true,
    proxy: { '/api': `http://127.0.0.1:${process.env.API_PORT || 3001}` },
  },
});
