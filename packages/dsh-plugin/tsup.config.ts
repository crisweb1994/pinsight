import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      index: 'src/index.ts',
    },
    format: ['esm'],
    target: 'node20',
    dts: true,
    sourcemap: true,
    clean: true,
    noExternal: ['@pinsight/shared'],
    external: [
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-tools',
      '@deepseek-ai/schemastery',
      'ws',
      'zod',
    ],
  },
  {
    entry: {
      client: 'src/client/index.ts',
    },
    format: ['cjs'],
    platform: 'browser',
    target: 'es2022',
    minify: true,
    dts: true,
    sourcemap: true,
    clean: false,
    external: ['react'],
    outExtension: () => ({ js: '.js' }),
    esbuildOptions(opts) {
      opts.jsx = 'transform';
    },
    banner: {
      js: 'window.__ModuleLoader__.load({id:"dsh-plugin-pinsight",factory:function(require){var module={exports:{}};var exports=module.exports;',
    },
    footer: {
      js: ';return module.exports;}});',
    },
  },
]);
