import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

const nodeExternals = [
  'electron',
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
];

export default defineConfig({
  build: {
    target: 'node22',
    outDir: path.join(rootDir, 'dist/main'),
    emptyOutDir: true,
    minify: false,
    lib: {
      entry: path.join(rootDir, 'src/main/main.ts'),
      formats: ['es'],
      fileName: () => 'main.js',
    },
    rollupOptions: { external: nodeExternals },
  },
});
