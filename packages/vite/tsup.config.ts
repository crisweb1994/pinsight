import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  dts: true,
  clean: true,
  target: 'node20',
  sourcemap: true,
  noExternal: ['@pinsight/shared'],
  external: ['vite', '@pinsight/server'],
  onSuccess: async () => {
    const src = path.resolve(__dirname, '../bridge/dist/bridge.mjs');
    const dest = path.resolve(__dirname, 'dist/bridge.mjs');
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dest);
    }
  },
});
