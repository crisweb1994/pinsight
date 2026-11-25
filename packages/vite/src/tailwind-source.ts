import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

export interface TailwindDetectionResult {
  majorVersion: number | null;
  v3Warning: string | null;
  v4OrderWarning: string | null;
}

const TAILWIND_IMPORT_RE = /(@import\s+['"]tailwindcss(?:\/[^'"]*)?['"][^;]*;)/;

export function detectTailwindMajor(workspaceRoot: string): number | null {
  try {
    const req = createRequire(path.join(workspaceRoot, 'package.json'));
    const pkgPath = req.resolve('tailwindcss/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
    const major = Number((pkg.version ?? '').split('.')[0]);
    return Number.isFinite(major) && major > 0 ? major : null;
  } catch {
    return null;
  }
}

export function checkTailwindV3Config(workspaceRoot: string): string | null {
  const candidates = [
    'tailwind.config.ts',
    'tailwind.config.js',
    'tailwind.config.mjs',
    'tailwind.config.cjs',
  ];
  for (const name of candidates) {
    const full = path.join(workspaceRoot, name);
    if (!fs.existsSync(full)) continue;
    try {
      const content = fs.readFileSync(full, 'utf8');
      if (content.includes('.pinsight')) return null;
      return `检测到 Tailwind CSS v3（${name}）未包含 .pinsight 扫描路径，探索方案原子类可能缺失。请在 content 中补充 './.pinsight/**/*.{ts,tsx}'。`;
    } catch {
      return null;
    }
  }
  return null;
}

export function injectTailwindV4Source(
  cssCode: string,
  cssFilePath: string,
  workspaceRoot: string,
): string | null {
  if (!TAILWIND_IMPORT_RE.test(cssCode)) return null;
  if (cssCode.includes('@source') && cssCode.includes('.pinsight')) return null;

  const artifactsDir = path.join(workspaceRoot, '.pinsight');
  const cssDir = path.dirname(cssFilePath);
  let rel = path.relative(cssDir, artifactsDir).split(path.sep).join('/');
  if (!rel.startsWith('.')) rel = `./${rel}`;

  return cssCode.replace(TAILWIND_IMPORT_RE, `$1\n@source "${rel}";`);
}

export function createTailwindPrePlugin(
  onDetected: (result: TailwindDetectionResult) => void,
): Plugin {
  let workspaceRoot = process.cwd();
  let majorVersion: number | null = null;

  return {
    name: 'pinsight:tailwind-source',
    apply: 'serve',
    enforce: 'pre',

    configResolved(config: ResolvedConfig) {
      workspaceRoot = config.root;
      majorVersion = detectTailwindMajor(workspaceRoot);

      let v4OrderWarning: string | null = null;
      let v3Warning: string | null = null;

      if (majorVersion !== null && majorVersion >= 4) {
        const pluginNames = config.plugins.map((p) => p.name);
        const myIdx = pluginNames.indexOf('pinsight:tailwind-source');
        const twIdx = pluginNames.findIndex((n) => n.startsWith('@tailwindcss/vite'));
        if (twIdx !== -1 && myIdx !== -1 && twIdx < myIdx) {
          v4OrderWarning =
            '[pinsight] 警告：检测到 @tailwindcss/vite 排在 pinsight() 之前，可能导致 .pinsight/ 的 @source 注入不生效。请将 vite.config.ts 调整为 plugins: [react(), pinsight(), tailwindcss()]。';
          config.logger.warn(v4OrderWarning);
        }
      } else if (majorVersion !== null && majorVersion < 4) {
        v3Warning = checkTailwindV3Config(workspaceRoot);
        if (v3Warning) {
          config.logger.warn(`[pinsight] ${v3Warning}`);
        }
      }

      onDetected({ majorVersion, v3Warning, v4OrderWarning });
    },

    transform(code: string, id: string) {
      if (majorVersion === null || majorVersion < 4) return null;
      const cleanId = id.split('?')[0];
      if (!cleanId.endsWith('.css') || cleanId.includes('node_modules')) return null;
      const next = injectTailwindV4Source(code, cleanId, workspaceRoot);
      if (!next) return null;
      return { code: next, map: null };
    },
  };
}
