import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isStaticMode = process.env.VITE_STATIC_MODE === 'true';

function normalizeBase(raw: string | undefined): string {
  if (!raw || raw.trim() === '') return '/';
  let b = raw.trim();
  if (!b.startsWith('/')) b = `/${b}`;
  if (!b.endsWith('/')) b = `${b}/`;
  return b;
}

export default defineConfig({
  root: __dirname,
  base: isStaticMode ? normalizeBase(process.env.VITE_BASE_PATH) : '/',
  publicDir: isStaticMode ? path.resolve(__dirname, '../build-static-public') : false,
  plugins: [react()],
  worker: {
    format: 'es',
  },
  build: {
    outDir: path.resolve(__dirname, isStaticMode ? '../dist/static' : '../dist/client'),
    emptyOutDir: true,
    sourcemap: false,
  },
  preview: {
    port: 4173,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/health': 'http://localhost:3000',
    },
  },
});
