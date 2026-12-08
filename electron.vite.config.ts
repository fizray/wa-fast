import { resolve } from 'node:path';

import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      outDir: 'dist/main',
      sourcemap: false,
      minify: true,
      rollupOptions: {
        external: ['koffi'],
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
        },
        output: {
          entryFileNames: 'index.js',
        },
      },
    },
  },
  preload: {
    build: {
      outDir: 'dist/preload',
      sourcemap: false,
      minify: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: 'index.cjs',
        },
      },
    },
  },
});
