import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build, createServer, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkTailwindV3Config,
  getDefaultDevFrameAncestors,
  pinsight,
  injectTailwindV4Source,
  relaxFrameAncestorsCsp,
  runViteCompileCheck,
} from './index.js';

const tempDirs: string[] = [];
const viteServers: ViteDevServer[] = [];

async function makeTempProject(prefix = 'dsh-vite-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  const realDir = await fs.realpath(dir);

  await fs.writeFile(
    path.join(realDir, 'index.html'),
    `<!doctype html><html><head><title>Host</title></head><body><div id="root"></div><script type="module" src="/src/main.ts"></script></body></html>`,
    'utf8',
  );
  await fs.mkdir(path.join(realDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(realDir, 'src', 'main.ts'), `console.log('host app');\n`, 'utf8');

  const v1Dir = path.join(realDir, '.pinsight', 'checkout', 'v1');
  await fs.mkdir(v1Dir, { recursive: true });
  await fs.writeFile(
    path.join(v1Dir, 'helper.ts'),
    `export const label = 'Checkout v1';\n`,
    'utf8',
  );
  await fs.writeFile(
    path.join(v1Dir, 'index.tsx'),
    `import { label } from './helper';\nexport default function Variant() { return label; }\n`,
    'utf8',
  );
  await fs.writeFile(
    path.join(v1Dir, 'meta.json'),
    JSON.stringify({
      schemaVersion: 1,
      title: 'Checkout Split',
      summary: 'Two column checkout',
      entry: 'index.tsx',
      dimensions: { layout: 'split', interaction: 'inline', density: 'compact' },
    }),
    'utf8',
  );

  return realDir;
}

afterEach(async () => {
  while (viteServers.length > 0) {
    await viteServers.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('@pinsight/vite', () => {
  it('rewrites CSP frame-ancestors cleanly and injects Tailwind v4 @source + warns for v3', async () => {
    expect(
      relaxFrameAncestorsCsp(
        "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
        'http://localhost:4310',
      ),
    ).toBe("default-src 'self'; frame-ancestors 'self' http://localhost:4310; script-src 'self'");

    expect(
      relaxFrameAncestorsCsp(
        "frame-ancestors 'none'",
        'http://localhost:4310',
        getDefaultDevFrameAncestors('http://localhost:4310'),
      ),
    ).toBe(
      "frame-ancestors 'self' http://localhost:4310 http://localhost:* http://127.0.0.1:* http://[::1]:*",
    );
    expect(getDefaultDevFrameAncestors('https://localhost:4310')).toContain('https://127.0.0.1:*');

    const root = await makeTempProject();
    const cssPath = path.join(root, 'src', 'index.css');
    const injected1 = injectTailwindV4Source('@import "tailwindcss";\nbody {}', cssPath, root);
    expect(injected1).toContain('@source "../.pinsight";');

    const injected2 = injectTailwindV4Source(
      '@import "tailwindcss" source("../src");\n',
      cssPath,
      root,
    );
    expect(injected2).toContain('@source "../.pinsight";');

    await fs.writeFile(
      path.join(root, 'tailwind.config.js'),
      `export default { content: ['./src/**/*.{ts,tsx}'] };`,
      'utf8',
    );
    expect(checkTailwindV3Config(root)).toContain('.pinsight');

    await fs.writeFile(
      path.join(root, 'tailwind.config.js'),
      `export default { content: ['./src/**/*.{ts,tsx}', './.pinsight/**/*.{ts,tsx}'] };`,
      'utf8',
    );
    expect(checkTailwindV3Config(root)).toBeNull();
  });

  it('serves virtual preview routes (including non-root base), injects CSP-safe bridge, strips X-Frame-Options, and runs BFS compile-check', async () => {
    const root = await makeTempProject();
    const server = await createServer({
      root,
      base: '/admin/',
      logLevel: 'silent',
      server: {
        port: 0,
        headers: {
          'X-Frame-Options': 'DENY',
          'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
        },
      },
      plugins: [
        pinsight({
          autoStartServer: false,
          canvasOrigin: 'http://localhost:4310',
          frameAncestors: ['http://127.0.0.1:3080'],
        }),
      ],
    });
    viteServers.push(server);
    await server.listen();
    const addr = server.httpServer!.address() as { port: number };
    const baseUrl = `http://localhost:${addr.port}`;

    // 1. Virtual route works under non-root base '/admin/' and has zero inline bridge config script
    const htmlRes = await fetch(`${baseUrl}/admin/__pinsight/checkout/v1`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('/admin/@id/__x00__pinsight:entry:checkout/v1');
    expect(html).toContain('/admin/@id/__x00__pinsight:bridge');
    expect(html).not.toContain('window.__PINSIGHT_BRIDGE_CONFIG__');

    // 2. Host route: X-Frame-Options removed and CSP frame-ancestors relaxed by frame-headers middleware
    const hostRes = await fetch(`${baseUrl}/admin/`);
    expect(hostRes.status).toBe(200);
    expect(hostRes.headers.get('x-frame-options')).toBeNull();
    const hostCsp = hostRes.headers.get('content-security-policy') ?? '';
    expect(hostCsp).toContain("frame-ancestors 'self' http://localhost:4310");
    expect(hostCsp).toContain('http://localhost:*');
    expect(hostCsp).toContain('http://127.0.0.1:*');
    expect(hostCsp).toContain('http://[::1]:*');
    expect(hostCsp).toContain('http://127.0.0.1:3080');
    expect(htmlRes.headers.get('x-frame-options')).toBeNull();

    // 3. Bridge virtual module carries canvasOrigin constant with zero Token
    const bridgeRes = await fetch(`${baseUrl}/admin/@id/__x00__pinsight:bridge`);
    expect(bridgeRes.status).toBe(200);
    const bridgeJs = await bridgeRes.text();
    expect(bridgeJs).toContain('"canvasOrigin":"http://localhost:4310"');
    expect(bridgeJs).not.toContain('Authorization');

    // 4. BFS compile-check passes on clean variant
    const okCheck = await runViteCompileCheck(server, root, 'file:checkout/v1');
    expect(okCheck.ok).toBe(true);
    expect(okCheck.errors).toHaveLength(0);

    // 5. Introduce syntax error in transitive helper.ts -> BFS compile-check catches it without opening browser!
    const helperPath = path.join(root, '.pinsight', 'checkout', 'v1', 'helper.ts');
    await fs.writeFile(helperPath, 'export const label = {{{ BROKEN_SYNTAX;\n', 'utf8');
    const badCheck = await runViteCompileCheck(server, root, 'file:checkout/v1');
    expect(badCheck.ok).toBe(false);
    expect(badCheck.errors.length).toBeGreaterThan(0);

    // 6. Fix syntax error -> compile-check immediately clears
    await fs.writeFile(helperPath, "export const label = 'Fixed v1';\n", 'utf8');
    const fixedCheck = await runViteCompileCheck(server, root, 'file:checkout/v1');
    expect(fixedCheck.ok).toBe(true);
    expect(fixedCheck.errors).toHaveLength(0);
  });

  it('produces zero pollution during vite build (apply: serve)', async () => {
    const root = await makeTempProject();
    await build({
      root,
      logLevel: 'silent',
      plugins: [pinsight({ autoStartServer: false })],
    });

    const distHtml = await fs.readFile(path.join(root, 'dist', 'index.html'), 'utf8');
    expect(distHtml).not.toContain('pinsight');
    expect(distHtml).not.toContain('bridge');
  });
});
