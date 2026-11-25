import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { readRuntimeInfo } from '@pinsight/shared';
import { type CanvasServerHandle, startCanvasServer } from './index.js';

const tempDirs: string[] = [];
const handles: CanvasServerHandle[] = [];

async function makeTempDir(prefix = 'dsh-srv-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return await fs.realpath(dir);
}

function rawHttpRequest(options: {
  port: number;
  host?: string;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: options.host ?? '127.0.0.1',
        port: options.port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('@pinsight/server', () => {
  it('enforces Host, Origin, Bearer Token, 127.0.0.1 same-site redirect, and WS protocol auth', async () => {
    const wsRoot = await makeTempDir();
    const home = await makeTempDir('dsh-home-');
    const srv = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    handles.push(srv);

    // 1. DNS Rebinding Host rejection -> 403
    const badHost = await rawHttpRequest({
      port: srv.port,
      path: '/api/v1/health',
      headers: {
        Host: `evil.com:${srv.port}`,
        Authorization: `Bearer ${srv.token}`,
      },
    });
    expect(badHost.status).toBe(403);

    // 2. Cross-origin preview page API request -> 403
    const crossOrigin = await rawHttpRequest({
      port: srv.port,
      path: '/api/v1/pins',
      headers: {
        Host: `localhost:${srv.port}`,
        Origin: 'http://localhost:5173',
        Authorization: `Bearer ${srv.token}`,
      },
    });
    expect(crossOrigin.status).toBe(403);

    // 3. Invalid Bearer token -> 401
    const badToken = await rawHttpRequest({
      port: srv.port,
      path: '/api/v1/health',
      headers: {
        Host: `localhost:${srv.port}`,
        Authorization: 'Bearer wrong-token',
      },
    });
    expect(badToken.status).toBe(401);

    // 4. Same-site redirect when opened via 127.0.0.1 while Vite uses localhost
    const redirectRes = await rawHttpRequest({
      port: srv.port,
      path: `/?token=${srv.token}`,
      headers: {
        Host: `127.0.0.1:${srv.port}`,
      },
    });
    expect(redirectRes.status).toBe(302);
    expect(redirectRes.headers.location).toBe(`http://localhost:${srv.port}/?token=${srv.token}`);

    // 5. WebSocket rejects cross-origin & bad token
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://localhost:${srv.port}/ws`, ['pinsight-v1', `token.${srv.token}`], {
          origin: 'http://localhost:5173',
        });
        ws.on('open', () => resolve('open'));
        ws.on('unexpected-response', (_req, res) => reject(res.statusCode));
        ws.on('error', () => undefined);
      }),
    ).rejects.toBe(403);

    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://localhost:${srv.port}/ws`, ['pinsight-v1', 'token.invalid'], {
          origin: srv.canvasOrigin,
        });
        ws.on('open', () => resolve('open'));
        ws.on('unexpected-response', (_req, res) => reject(res.statusCode));
        ws.on('error', () => undefined);
      }),
    ).rejects.toBe(401);

    // 6. Valid WebSocket handshake echoes ONLY 'pinsight-v1' (never echoes token) and receives state:init
    const { negotiatedProtocol, initMsg } = await new Promise<{
      negotiatedProtocol: string;
      initMsg: { type: string };
    }>((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${srv.port}/ws`, ['pinsight-v1', `token.${srv.token}`], {
        origin: srv.canvasOrigin,
      });
      ws.on('message', (data) => {
        const parsed = JSON.parse(String(data)) as { type: string };
        const proto = ws.protocol;
        ws.close();
        resolve({ negotiatedProtocol: proto, initMsg: parsed });
      });
      ws.on('error', reject);
    });
    expect(negotiatedProtocol).toBe('pinsight-v1');
    expect(initMsg.type).toBe('state:init');
  });

  it('implements full pin 3-state machine, partial mark-fixed, delete rules, and URL node cascade', async () => {
    const wsRoot = await makeTempDir();
    const home = await makeTempDir('dsh-home-');
    const srv = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    handles.push(srv);

    const api = async <T>(p: string, method = 'GET', body?: unknown): Promise<{ status: number; data: T }> => {
      const res = await fetch(`${srv.canvasOrigin}${p}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${srv.token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: (await res.json()) as T };
    };

    // Add URL node
    const added = await api<{ node: { id: string }; sameSite: boolean }>('/api/v1/nodes/url', 'POST', {
      url: '/orders',
      title: 'Orders',
    });
    expect(added.status).toBe(201);
    expect(added.data.sameSite).toBe(true);
    const nodeId = added.data.node.id;

    // Create Pin
    const created = await api<{ pin: { id: string; status: string } }>('/api/v1/pins', 'POST', {
      nodeId,
      url: 'http://localhost:5173/orders',
      anchor: {
        cssSelector: 'button.submit',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<button class="submit">Pay</button>',
      },
      message: 'Add loading state',
    });
    expect(created.status).toBe(201);
    const pinId = created.data.pin.id;

    // Mark fixed with partial invalid ID -> { updated, skipped }
    const fixedRes = await api<{
      updated: string[];
      skipped: Array<{ pinId: string; reason: string }>;
    }>('/api/v1/pins/mark-fixed', 'POST', {
      fixes: [
        { pinId, summary: 'Added spinner' },
        { pinId: 'pin_missing', summary: 'Not found' },
      ],
    });
    expect(fixedRes.status).toBe(200);
    expect(fixedRes.data.updated).toEqual([pinId]);
    expect(fixedRes.data.skipped).toHaveLength(1);

    // Deleting a fixed pin must fail
    const delFixed = await api(`/api/v1/pins/${pinId}`, 'DELETE');
    expect(delFixed.status).toBe(400);

    // Reopen from fixed increments reopenCount and keeps full thread
    const reopened = await api<{
      pin: { status: string; reopenCount: number; messages: Array<{ role: string; content: string }> };
    }>(`/api/v1/pins/${pinId}/reopen`, 'POST', { message: 'Missing disabled attribute' });
    expect(reopened.status).toBe(200);
    expect(reopened.data.pin.status).toBe('open');
    expect(reopened.data.pin.reopenCount).toBe(1);
    expect(reopened.data.pin.messages.map((m) => m.role)).toEqual(['human', 'agent', 'human']);

    // Mark fixed again -> resolve -> delete allowed
    await api('/api/v1/pins/mark-fixed', 'POST', {
      fixes: [{ pinId, summary: 'Added disabled prop too' }],
    });
    const resolved = await api<{ pin: { status: string } }>(`/api/v1/pins/${pinId}/resolve`, 'POST');
    expect(resolved.status).toBe(200);
    expect(resolved.data.pin.status).toBe('resolved');

    // Create a second pin then delete URL node -> cascades pins
    await api('/api/v1/pins', 'POST', {
      nodeId,
      url: 'http://localhost:5173/orders',
      anchor: {
        cssSelector: 'h1',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<h1>Orders</h1>',
      },
      message: 'Font too small',
    });
    const delNode = await api(`/api/v1/nodes/${encodeURIComponent(nodeId)}`, 'DELETE');
    expect(delNode.status).toBe(200);
    const remaining = await api<{ pins: unknown[] }>('/api/v1/pins?status=all');
    expect(remaining.data.pins).toHaveLength(0);
  });

  it('auto-mounts variants only after meta.json + entry exist, preserves manual layout, and computes exact stale errors', async () => {
    const wsRoot = await makeTempDir();
    const home = await makeTempDir('dsh-home-');
    const srv = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: true,
      watchDebounceMs: 80,
      compileCheck: async () => ({ ok: true, errors: [] }),
    });
    handles.push(srv);

    const v1Dir = path.join(wsRoot, '.pinsight', 'order', 'v1');
    const v2Dir = path.join(wsRoot, '.pinsight', 'order', 'v2');
    await fs.mkdir(v1Dir, { recursive: true });
    await fs.mkdir(v2Dir, { recursive: true });

    // Write index.tsx WITHOUT meta.json -> must NOT mount yet
    await fs.writeFile(path.join(v1Dir, 'index.tsx'), 'export default () => <div>v1</div>;', 'utf8');
    await new Promise((r) => setTimeout(r, 200));
    expect(srv.storage.getCanvasState().nodes['file:order/v1']).toBeUndefined();

    // Now write meta.json -> auto mounts!
    await fs.writeFile(
      path.join(v1Dir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        title: 'Order Split View',
        summary: 'Left-right layout',
        entry: 'index.tsx',
        dimensions: { layout: 'split', interaction: 'inline', density: 'compact' },
      }),
      'utf8',
    );

    // Wait for chokidar + debounce
    for (let i = 0; i < 30; i++) {
      if (srv.storage.getCanvasState().nodes['file:order/v1']) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(srv.storage.getCanvasState().nodes['file:order/v1']).toBeDefined();

    // User manually repositions v1 -> must not be overwritten when v1 changes
    await srv.storage.patchLayout({
      nodes: { 'file:order/v1': { position: { x: 420, y: 150 } } },
    });

    // Write v2 -> auto-laid out horizontally next to v1
    await fs.writeFile(path.join(v2Dir, 'index.tsx'), 'export default () => <div>v2</div>;', 'utf8');
    await fs.writeFile(
      path.join(v2Dir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        title: 'Order Drawer',
        summary: 'Single column + drawer',
        entry: 'index.tsx',
        dimensions: { layout: 'single', interaction: 'drawer', density: 'comfortable' },
      }),
      'utf8',
    );
    for (let i = 0; i < 30; i++) {
      if (srv.storage.getCanvasState().nodes['file:order/v2']) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    const v1Node = srv.storage.getCanvasState().nodes['file:order/v1'];
    const v2Node = srv.storage.getCanvasState().nodes['file:order/v2'];
    expect(v1Node.position).toEqual({ x: 420, y: 150 });
    expect(v2Node.position.x).toBe(420 + 1280 + 80);
    expect(v2Node.position.y).toBe(150);

    // Verify exact v1.1 stale error calculation & non-blocking missing_preview warning
    const tBase = Date.now() + 5000;
    await srv.errorStore.recordRuntimeError({
      nodeId: 'file:order/v1',
      kind: 'runtime',
      message: 'Old crash',
      capturedAt: tBase,
    });
    await srv.errorStore.markSourceModified('file:order/v1', tBase + 1000);
    const staleRep = srv.errorStore.getNodeReport('file:order/v1');
    expect(staleRep.runtimeErrors[0].stale).toBe(true);
    expect(staleRep.runtimeVerification).toBe('unverified_since_edit');
    expect(staleRep.warnings.some((w) => w.code === 'missing_preview')).toBe(true);

    // Page boots after edit -> clears old runtime errors & marks verified_clean
    await srv.errorStore.recordPageBoot('file:order/v1', tBase + 2000);
    const cleanRep = srv.errorStore.getNodeReport('file:order/v1');
    expect(cleanRep.runtimeErrors).toHaveLength(0);
    expect(cleanRep.runtimeVerification).toBe('verified_clean');

    // Sync viteOrigin via register-vite
    const regRes = await fetch(`${srv.canvasOrigin}/api/v1/internal/register-vite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${srv.token}`,
      },
      body: JSON.stringify({ viteOrigin: 'http://localhost:5174' }),
    });
    expect(regRes.status).toBe(200);
    const rt = await readRuntimeInfo(wsRoot);
    expect(rt?.viteOrigin).toBe('http://localhost:5174');
  });
});
