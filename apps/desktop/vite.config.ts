import path from 'node:path';
import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  plugins: [react()],
  root: path.join(rootDir, 'src/renderer'),
  base: './',
  build: { outDir: path.join(rootDir, 'dist/renderer'), emptyOutDir: true },
  resolve: { alias: { '@': path.join(rootDir, 'src/renderer') } },
  css: { postcss: path.join(rootDir, 'postcss.config.mjs') },
  appType: 'spa',
});
