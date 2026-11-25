import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { bridge: 'src/index.ts' },
  format: ['esm'],
  outExtension: () => ({ js: '.mjs' }),
  dts: false,
  clean: true,
  platform: 'browser',
  target: 'es2022',
  minify: true,
  bundle: true,
  noExternal: ['@pinsight/shared'],
});
