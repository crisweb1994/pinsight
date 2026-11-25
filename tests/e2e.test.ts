import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  handleGetErrors,
  handleGetOverview,
  handleGetPins,
  handleMarkPinsFixed,
} from '../packages/cli/src/index.js';
import { readRuntimeInfo } from '../packages/shared/src/index.js';
import { pinsight } from '../packages/vite/src/index.js';

const tempDirs: string[] = [];
const servers: ViteDevServer[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-e2e-'));
  tempDirs.push(dir);
  const realDir = await fs.realpath(dir);

  await fs.writeFile(
    path.join(realDir, 'index.html'),
    '<!doctype html><html><head><title>App</title></head><body><div id="root"></div></body></html>',
    'utf8',
  );
  await fs.mkdir(path.join(realDir, 'src'), { recursive: true });
  await fs.writeFile(path.join(realDir, 'src', 'index.css'), 'body { margin: 0; }\n', 'utf8');

  const v1Dir = path.join(realDir, '.pinsight', 'order', 'v1');
  await fs.mkdir(v1Dir, { recursive: true });
  await fs.writeFile(
    path.join(v1Dir, 'index.tsx'),
    'export default function OrderV1() { return "Order V1"; }\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(v1Dir, 'meta.json'),
    JSON.stringify({
      schemaVersion: 1,
      title: 'Order V1 Split',
      summary: 'Split view with inline actions',
      entry: 'index.tsx',
      dimensions: { layout: 'split', interaction: 'inline', density: 'compact' },
    }),
    'utf8',
  );

  return realDir;
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('End-to-End: Vite Plugin + Forked Canvas Server + MCP Tools', () => {
  it('auto-forks canvas server on Vite listen, serves virtual route + bridge, and completes full pin workflow via MCP', async () => {
    const root = await makeWorkspace();
    const overrideHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-e2e-home-'));
    tempDirs.push(overrideHome);
    const prevHome = process.env.PINSIGHT_HOME;
    process.env.PINSIGHT_HOME = overrideHome;

    let canvasPid: number | undefined;

    try {
      const server = await createServer({
        root,
        logLevel: 'silent',
        server: { port: 0 },
        plugins: [pinsight({ port: 4410 })],
      });
      servers.push(server);
      await server.listen();

      // Wait for forked canvas server to write .runtime.json
      let runtime = await readRuntimeInfo(root);
      for (let i = 0; i < 40 && !runtime; i++) {
        await new Promise((r) => setTimeout(r, 100));
        runtime = await readRuntimeInfo(root);
      }
      expect(runtime).not.toBeNull();
      canvasPid = runtime!.pid;

      // 1. Canvas UI static index.html served cleanly with meta referrer no-referrer
      const uiRes = await fetch(runtime!.canvasUrl);
      expect(uiRes.status).toBe(200);
      const uiHtml = await uiRes.text();
      expect(uiHtml).toContain('no-referrer');

      // 2. MCP pinsight_get_overview discovers the live forked server automatically
      const overview = JSON.parse(
        await handleGetOverview({}, { cwd: root, overrideHome }),
      ) as {
        canvasUrl: string;
        nodes: Array<{ id: string; previewUrl: string }>;
      };
      expect(overview.canvasUrl).toBe(runtime!.canvasUrl);
      expect(overview.nodes.some((n) => n.id === 'file:order/v1')).toBe(true);

      // 3. Preview URL from overview returns virtual HTML + bridge with matching canvasOrigin
      const previewNode = overview.nodes.find((n) => n.id === 'file:order/v1')!;
      const previewRes = await fetch(previewNode.previewUrl);
      expect(previewRes.status).toBe(200);
      expect(await previewRes.text()).toContain('pinsight:entry:order/v1');

      // 4. Create a pin via Canvas API -> Agent fetches via MCP -> marks fixed -> Human resolves
      const createRes = await fetch(`${runtime!.canvasOrigin}/api/v1/pins`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime!.token}`,
        },
        body: JSON.stringify({
          nodeId: 'file:order/v1',
          url: previewNode.previewUrl,
          anchor: {
            cssSelector: 'button.pay-btn',
            relX: 0.5,
            relY: 0.5,
            viewport: { width: 1280, height: 800 },
            outerHtmlSnippet: '<button class="pay-btn">Pay</button>',
          },
          message: 'Make button larger',
        }),
      });
      expect(createRes.status).toBe(201);
      const { pin } = (await createRes.json()) as { pin: { id: string } };

      const mcpPins = JSON.parse(
        await handleGetPins({ nodeId: 'file:order/v1', status: 'open' }, { cwd: root, overrideHome }),
      ) as { count: number; pins: Array<{ id: string }> };
      expect(mcpPins.count).toBe(1);
      expect(mcpPins.pins[0].id).toBe(pin.id);

      const fixResult = JSON.parse(
        await handleMarkPinsFixed(
          { fixes: [{ pinId: pin.id, summary: 'Updated button padding' }] },
          { cwd: root, overrideHome },
        ),
      ) as { updated: string[]; skipped: unknown[] };
      expect(fixResult.updated).toEqual([pin.id]);

      // 5. MCP pinsight_get_errors runs live IPC compile-check on Vite!
      const errReport = JSON.parse(
        await handleGetErrors({ nodeId: 'file:order/v1' }, { cwd: root, overrideHome }),
      ) as { node: { compileErrors: unknown[] } };
      expect(errReport.node.compileErrors).toHaveLength(0);

      // Break file syntax -> IPC compile-check catches it live!
      await fs.writeFile(
        path.join(root, '.pinsight', 'order', 'v1', 'index.tsx'),
        'export default function OrderV1() { return {{{ BAD; }\n',
        'utf8',
      );
      const brokenReport = JSON.parse(
        await handleGetErrors({ nodeId: 'file:order/v1' }, { cwd: root, overrideHome }),
      ) as { node: { compileErrors: Array<{ message: string }> } };
      expect(brokenReport.node.compileErrors.length).toBeGreaterThan(0);
    } finally {
      if (canvasPid) {
        try {
          process.kill(canvasPid, 'SIGTERM');
        } catch {
          // already exited
        }
        // Wait briefly for clean exit
        await new Promise((r) => setTimeout(r, 200));
      }
      if (prevHome === undefined) {
        delete process.env.PINSIGHT_HOME;
      } else {
        process.env.PINSIGHT_HOME = prevHome;
      }
    }
  });
});
