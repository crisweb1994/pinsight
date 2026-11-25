import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    bin: 'src/bin.ts',
  },
  format: ['esm'],
  dts: { entry: { index: 'src/index.ts' } },
  clean: true,
  target: 'node20',
  sourcemap: true,
  noExternal: ['@pinsight/shared'],
  external: ['@pinsight/server', '@modelcontextprotocol/sdk', 'cac', 'zod'],
  onSuccess: async () => {
    const srcSkill = path.resolve(__dirname, '../../skills/ui-explore/SKILL.md');
    const destDir = path.resolve(__dirname, 'skills/ui-explore');
    if (fs.existsSync(srcSkill)) {
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(srcSkill, path.join(destDir, 'SKILL.md'));
    }
  },
});
