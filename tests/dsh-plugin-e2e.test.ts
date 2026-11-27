import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { computeStats } from '../packages/cli/src/index.js';
import {
  type Disposer,
  type DshAgent,
  type DshContext,
  type DshToolDefinition,
  type DshUserMessage,
  apply,
} from '../packages/dsh-plugin/src/index.js';
import { type CanvasServerHandle, startCanvasServer } from '../packages/server/src/index.js';

const tempDirs: string[] = [];
const servers: CanvasServerHandle[] = [];
const cleanups: Disposer[] = [];

async function makeTempDir(prefix = 'pinsight-p4-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return await fs.realpath(dir);
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000, stepMs = 30): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

function createHarnessHost(opts: {
  mode: 'web' | 'desktop' | 'other';
  flushDelayMs?: number;
}) {
  const tools = new Map<string, DshToolDefinition<any, any>>();
  const agents = new Map<string, DshAgent & { received: DshUserMessage[] }>();
  const fetchRoutes = new Map<string, (req: Request) => Promise<Response> | Response>();
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>();

  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) fn(...args);
  };

  const addAgent = (id: string, cwd: string, status: 'idle' | 'running' = 'idle') => {
    const received: DshUserMessage[] = [];
    const agent: DshAgent & { received: DshUserMessage[] } = {
      id,
      status,
      session: {
        id,
        header: { id, cwd, title: `Session ${id}`, updatedAt: Date.now() },
        updatedAt: Date.now(),
      },
      received,
      followup(msg) {
        received.push(msg);
      },
    };
    agents.set(id, agent);
    emit('agent/created', { agent });
    return agent;
  };

  const services: Record<string, unknown> = {
    tools: {
      register(def: DshToolDefinition<any, any>) {
        tools.set(def.name, def);
        return () => tools.delete(def.name);
      },
    },
    agents: {
      list: () => Array.from(agents.values()),
      get: (id: string) => agents.get(id),
    },
    sessions: {
      get: (id: string) => agents.get(id)?.session,
      flush: async () => {
        if (opts.flushDelayMs) {
          await new Promise((r) => setTimeout(r, opts.flushDelayMs));
        }
        return true;
      },
    },
    workingDirectory: {
      get: (session: { header?: { cwd?: string } }) => session.header?.cwd,
    },
    loader: {
      entries: () => [
        ...(opts.mode === 'web' ? [{ options: { name: '@deepseek-ai/dsh-web-app' } }] : []),
        ...(opts.mode === 'desktop' ? [{ options: { name: '@deepseek-ai/dsh-desktop-host' } }] : []),
      ],
    },
  };

  if (opts.mode === 'web' || opts.mode === 'desktop') {
    services.webServer = { host: '127.0.0.1', port: 3080 };
    services.connection = {
      allowsRemoteAuthorities: false,
      fetch: {
        register(route: { path: string; fetch: (req: Request) => Promise<Response> | Response }) {
          fetchRoutes.set(route.path, route.fetch);
          return () => fetchRoutes.delete(route.path);
        },
      },
    };
  }

  const ctx: DshContext = {
    logger: { warn: () => {} },
    tools: services.tools as DshContext['tools'],
    get: <T = unknown>(k: string) => services[k] as T | undefined,
    inject(reqServices, cb) {
      if (reqServices.every((s) => services[s] !== undefined)) {
        return cb(ctx);
      }
      return () => {};
    },
    on(event, fn) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(fn);
      return () => set?.delete(fn);
    },
  };

  return { ctx, tools, agents, fetchRoutes, addAgent };
}

afterEach(async () => {
  while (cleanups.length > 0) cleanups.pop()!();
  while (servers.length > 0) await servers.pop()!.close().catch(() => undefined);
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Phase 4 End-to-End: Multi-DSH, Server Restart Renewal, Timeout & Late Ack', () => {
  it('auto-connects when dsh starts before canvas server and renews canvasUrl token seamlessly on server restart', async () => {
    const home = await makeTempDir('p4-home-');
    const wsRoot = await makeTempDir('p4-ws-');

    // Start dsh plugin BEFORE any canvas server exists
    const host = createHarnessHost({ mode: 'web' });
    const dispose = apply(host.ctx, {}, { overrideHome: home, pollIntervalMs: 120 });
    cleanups.push(dispose);

    const getClientState = async () => {
      const handler = host.fetchRoutes.get('/api/pinsight/state')!;
      const res = await handler(
        new Request('http://127.0.0.1:3080/api/pinsight/state', {
          headers: { host: '127.0.0.1:3080' },
        }),
      );
      return (await res.json()) as {
        workspaces: Array<{ workspaceRoot: string; canvasUrl?: string; openPinCount: number }>;
      };
    };

    expect((await getClientState()).workspaces).toHaveLength(0);

    // Start Canvas Server #1 -> plugin connects automatically within 2s
    const srv1 = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    servers.push(srv1);

    await waitFor(() => srv1.wsHub.getHarnessStatus().connected);
    const state1 = await getClientState();
    expect(state1.workspaces).toHaveLength(1);
    expect(state1.workspaces[0].canvasUrl).toBe(srv1.canvasUrl);

    // Simulate Vite / Canvas Server restart (new port & new auth token)
    await srv1.close();
    const srv2 = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5175',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    servers.push(srv2);

    await waitFor(() => srv2.wsHub.getHarnessStatus().connected);
    await waitFor(
      () => true,
      100,
    );
    // Verify client panel immediately receives renewed canvasUrl with new token
    let renewedUrl: string | undefined;
    for (let i = 0; i < 30; i++) {
      const s = await getClientState();
      renewedUrl = s.workspaces[0]?.canvasUrl;
      if (renewedUrl === srv2.canvasUrl) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(renewedUrl).toBe(srv2.canvasUrl);
    expect(renewedUrl).not.toBe(srv1.canvasUrl);
  });

  it('supports concurrent dual-DSH (web + other) across dual projects with zero mutual kicking, zero cross-project bleed, and live badge updates', async () => {
    const home = await makeTempDir('p4-dual-home-');
    const projA = await makeTempDir('p4-proj-a-');
    const projB = await makeTempDir('p4-proj-b-');

    const srvA = await startCanvasServer({
      workspaceRoot: projA,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    const srvB = await startCanvasServer({
      workspaceRoot: projB,
      viteOrigin: 'http://localhost:5174',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    servers.push(srvA, srvB);

    const { node: nodeA } = await srvA.storage.addUrlNode('/orders', srvA.viteOrigin, 'Orders');
    const { node: nodeB } = await srvB.storage.addUrlNode('/billing', srvB.viteOrigin, 'Billing');

    const pinA = await srvA.storage.createPin({
      nodeId: nodeA.id,
      url: 'http://localhost:5173/orders',
      anchor: {
        cssSelector: 'button.submit',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<button class="submit">Submit</button>',
      },
      message: 'Fix submit alignment',
    });
    const pinB = await srvB.storage.createPin({
      nodeId: nodeB.id,
      url: 'http://localhost:5174/billing',
      anchor: {
        cssSelector: 'table.invoices',
        relX: 0.4,
        relY: 0.4,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<table class="invoices"></table>',
      },
      message: 'Add sticky header',
    });

    const dshWeb = createHarnessHost({ mode: 'web' });
    const dshOther = createHarnessHost({ mode: 'other' });
    const sessWebA = dshWeb.addAgent('sess-web-a', projA);
    const sessOtherB = dshOther.addAgent('sess-other-b', projB);

    cleanups.push(apply(dshWeb.ctx, {}, { overrideHome: home, pollIntervalMs: 100 }));
    cleanups.push(apply(dshOther.ctx, {}, { overrideHome: home, pollIntervalMs: 100 }));

    // Both DSH processes stay connected to BOTH servers concurrently without kicking each other
    await waitFor(
      () =>
        srvA.wsHub.getHarnessStatus().connections.length === 2 &&
        srvB.wsHub.getHarnessStatus().connections.length === 2,
    );

    // Concurrent dispatches to Project A and Project B
    const [resA, resB] = await Promise.all([
      fetch(`${srvA.canvasOrigin}/api/v1/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srvA.canvasOrigin,
          Authorization: `Bearer ${srvA.token}`,
        },
        body: JSON.stringify({ requestId: 'req_dual_a_1', kind: 'pins', pinIds: [pinA.id] }),
      }),
      fetch(`${srvB.canvasOrigin}/api/v1/dispatch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: srvB.canvasOrigin,
          Authorization: `Bearer ${srvB.token}`,
        },
        body: JSON.stringify({ requestId: 'req_dual_b_1', kind: 'pins', pinIds: [pinB.id] }),
      }),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(await resA.json()).toMatchObject({ ok: true, sessionId: 'sess-web-a' });
    expect(await resB.json()).toMatchObject({ ok: true, sessionId: 'sess-other-b' });
    expect(sessWebA.received).toHaveLength(1);
    expect(sessOtherB.received).toHaveLength(1);
    expect(sessWebA.received[0].content[0].text).toContain(pinA.id);
    expect(sessOtherB.received[0].content[0].text).toContain(pinB.id);

    // Agent completes the full loop via native DSH tools -> openPinCount badge updates to 0
    const fetchedPins = await dshWeb.tools
      .get('pinsight_get_pins')!
      .execute({ status: 'open' }, { agent: sessWebA });
    expect(fetchedPins.count).toBe(1);

    const marked = await dshWeb.tools
      .get('pinsight_mark_pins_fixed')!
      .execute(
        { fixes: [{ pinId: pinA.id, summary: 'Aligned submit button to grid' }] },
        { agent: sessWebA },
      );
    expect(marked.updated).toEqual([pinA.id]);

    // Check web client panel endpoint reflects updated openPinCount = 0 for projA
    const stateHandler = dshWeb.fetchRoutes.get('/api/pinsight/state')!;
    let projAOpenCount = -1;
    for (let i = 0; i < 20; i++) {
      const resp = await stateHandler(
        new Request('http://127.0.0.1:3080/api/pinsight/state', {
          headers: { host: '127.0.0.1:3080' },
        }),
      );
      const data = (await resp.json()) as {
        workspaces: Array<{ workspaceRoot: string; openPinCount: number }>;
      };
      projAOpenCount = data.workspaces.find((w) => w.workspaceRoot === projA)?.openPinCount ?? -1;
      if (projAOpenCount === 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(projAOpenCount).toBe(0);
  });

  it('handles 504 timeout, idempotent requestId retry deduplication, late ack WS broadcast, and delivery friction stats', async () => {
    const home = await makeTempDir('p4-slow-home-');
    const wsRoot = await makeTempDir('p4-slow-ws-');

    const srv = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
      dispatchTimeoutMs: 120,
    });
    servers.push(srv);

    const { node } = await srv.storage.addUrlNode('/checkout', srv.viteOrigin, 'Checkout');
    const pin = await srv.storage.createPin({
      nodeId: node.id,
      url: 'http://localhost:5173/checkout',
      anchor: {
        cssSelector: 'button.checkout',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<button class="checkout">Checkout</button>',
      },
      message: 'Fix contrast',
    });

    // Simulate slow sessions.flush (220ms > 120ms server timeout)
    const dshWeb = createHarnessHost({ mode: 'web', flushDelayMs: 220 });
    const agent = dshWeb.addAgent('sess-slow', wsRoot);
    cleanups.push(apply(dshWeb.ctx, {}, { overrideHome: home, pollIntervalMs: 100 }));
    await waitFor(() => srv.wsHub.getHarnessStatus().connected);

    // Connect Canvas WS to verify late harness:dispatch-result broadcast
    const canvasMsgs: Array<Record<string, unknown>> = [];
    const canvasWs = await new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://localhost:${srv.port}/ws`,
        ['pinsight-v1', `token.${srv.token}`],
        { origin: srv.canvasOrigin },
      );
      ws.on('message', (raw) => {
        canvasMsgs.push(JSON.parse(String(raw)) as Record<string, unknown>);
      });
      ws.on('open', () => setTimeout(() => resolve(ws), 40));
      ws.on('error', reject);
    });

    // 1. First call times out with 504
    const firstRes = await fetch(`${srv.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srv.canvasOrigin,
        Authorization: `Bearer ${srv.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_slow_retry_1',
        kind: 'pins',
        pinIds: [pin.id],
      }),
    });
    expect(firstRes.status).toBe(504);

    // 2. Immediately retry reusing the SAME requestId -> deduplicated, agent.followup called ONLY ONCE!
    const retryRes = await fetch(`${srv.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srv.canvasOrigin,
        Authorization: `Bearer ${srv.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_slow_retry_1',
        kind: 'pins',
        pinIds: [pin.id],
      }),
    });
    expect(retryRes.status).toBe(200);
    expect(await retryRes.json()).toMatchObject({ ok: true, sessionId: 'sess-slow' });
    expect(agent.received).toHaveLength(1);

    // 3. Canvas WS received harness:dispatch-result broadcast
    await waitFor(() => canvasMsgs.some((m) => m.type === 'harness:dispatch-result'));

    // 4. Stats CLI computes delivery friction from pin_created -> dsh_dispatched
    const stats = await computeStats(wsRoot);
    expect(stats.deliveryFrictionSamplesMs).toHaveLength(1);
    expect(stats.deliveryFrictionMedianMs).toBeGreaterThanOrEqual(0);

    canvasWs.close();
  });
});
