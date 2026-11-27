import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type CanvasServerHandle, startCanvasServer } from '@pinsight/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  apply as applyClient,
  detectOriginMismatch,
  getTotalOpenPinCount,
  isBrowserLoopbackHostname,
  selectActiveWorkspace,
} from './client/index.js';
import {
  Config,
  type Disposer,
  type DshAgent,
  type DshContext,
  type DshToolDefinition,
  type DshUserMessage,
  apply,
  isLoopbackHostHeader,
  isPathContained,
  matchPathRelation,
  selectBestSessionForWorkspace,
} from './index.js';

const tempDirs: string[] = [];
const servers: CanvasServerHandle[] = [];
const cleanups: Disposer[] = [];

async function makeTempDir(prefix = 'dsh-plugin-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return await fs.realpath(dir);
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, stepMs = 30): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition');
}

interface MockDshHarness {
  ctx: DshContext;
  tools: Map<string, DshToolDefinition<any, any>>;
  skills: Map<string, { name: string; description: string; content: string; source: string }>;
  warnings: string[];
  agents: Map<string, DshAgent & { received: DshUserMessage[] }>;
  fetchRoutes: Map<string, (req: Request) => Promise<Response> | Response>;
  rpcHandlers: Map<
    string,
    (endpoint: string, payload: unknown, signal: AbortSignal, peer: { principal: { kind: string } }) => any
  >;
  addAgent: (opts: { id: string; cwd: string; status?: 'idle' | 'running'; origin?: string; lastActiveAt?: number }) => DshAgent & { received: DshUserMessage[] };
  disposeAll: () => void;
}

function createMockDshContext(opts: {
  mode: 'web' | 'desktop' | 'headless' | 'other';
  withSessionController?: boolean;
  allowsRemoteAuthorities?: boolean;
  legacyMcpEntry?: boolean;
}): MockDshHarness {
  const tools = new Map<string, DshToolDefinition<any, any>>();
  const skills = new Map<string, { name: string; description: string; content: string; source: string }>();
  const warnings: string[] = [];
  const agents = new Map<string, DshAgent & { received: DshUserMessage[] }>();
  const fetchRoutes = new Map<string, (req: Request) => Promise<Response> | Response>();
  const rpcHandlers = new Map<string, any>();
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>();

  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) {
      fn(...args);
    }
  };

  const addAgent = (input: {
    id: string;
    cwd: string;
    status?: 'idle' | 'running';
    origin?: string;
    lastActiveAt?: number;
  }) => {
    const received: DshUserMessage[] = [];
    const agent: DshAgent & { received: DshUserMessage[] } = {
      id: input.id,
      status: input.status ?? 'idle',
      session: {
        id: input.id,
        header: {
          id: input.id,
          cwd: input.cwd,
          title: `Session ${input.id}`,
          origin: input.origin,
          updatedAt: input.lastActiveAt ?? Date.now(),
        },
        updatedAt: input.lastActiveAt ?? Date.now(),
      },
      received,
      followup(msg) {
        received.push(msg);
      },
    };
    agents.set(input.id, agent);
    emit('agent/created', { agent });
    return agent;
  };

  const services: Record<string, unknown> = {
    tools: {
      register(def: DshToolDefinition<any, any>) {
        tools.set(def.name, def);
        return () => {
          tools.delete(def.name);
        };
      },
    },
    agents: {
      list: () => Array.from(agents.values()),
      get: (id: string) => agents.get(id),
    },
    sessions: {
      get: (id: string) => agents.get(id)?.session,
      flush: async () => true,
    },
    workingDirectory: {
      get: (session: { header?: { cwd?: string } }) => session.header?.cwd,
    },
    skills: {
      register(skill: { name: string; description: string; content: string; source: string }) {
        skills.set(skill.name, skill);
        return () => {
          skills.delete(skill.name);
        };
      },
    },
    loader: {
      entries: () => [
        ...(opts.mode === 'headless' ? [{ options: { name: '@deepseek-ai/dsh-headless' } }] : []),
        ...(opts.mode === 'desktop' ? [{ options: { name: '@deepseek-ai/dsh-desktop-host' } }] : []),
        ...(opts.mode === 'web' ? [{ options: { name: '@deepseek-ai/dsh-web-app' } }] : []),
        ...(opts.legacyMcpEntry
          ? [{ id: 'mcp-pinsight', options: { name: '@deepseek-ai/dsh-mcp-client', config: { command: 'pinsight mcp' } } }]
          : []),
      ],
    },
  };

  if (opts.mode === 'headless') {
    services.headlessStartup = { task: 'one-shot' };
  }
  if (opts.mode === 'desktop') {
    services.desktopHost = {};
  }
  if (opts.mode === 'web' || opts.mode === 'desktop') {
    services.webServer = { host: '127.0.0.1', port: 3080 };
    services.connection = {
      allowsRemoteAuthorities: opts.allowsRemoteAuthorities ?? false,
      fetch: {
        register(route: { path: string; fetch: (req: Request) => Promise<Response> | Response }) {
          fetchRoutes.set(route.path, route.fetch);
          return () => {
            fetchRoutes.delete(route.path);
          };
        },
      },
      rpc: {
        handle(channel: string, handler: any) {
          rpcHandlers.set(channel, handler);
          return () => {
            rpcHandlers.delete(channel);
          };
        },
      },
    };
  }
  if (opts.withSessionController) {
    let createdCounter = 0;
    services.sessionController = {
      async createSession({ cwd }: { cwd: string }) {
        createdCounter += 1;
        const id = `created_${createdCounter}`;
        const agent = addAgent({ id, cwd, status: 'idle' });
        return { session: agent.session, agent };
      },
      async resolveAgent(id: string) {
        const a = agents.get(id);
        return a ? { agent: a } : undefined;
      },
    };
  }

  const ctx: DshContext = {
    logger: {
      warn: (...args: unknown[]) => warnings.push(args.map(String).join(' ')),
    },
    tools: services.tools as DshContext['tools'],
    agents: services.agents as DshContext['agents'],
    sessions: services.sessions as DshContext['sessions'],
    workingDirectory: services.workingDirectory as DshContext['workingDirectory'],
    sessionController: services.sessionController as DshContext['sessionController'],
    skills: services.skills as DshContext['skills'],
    connection: services.connection as DshContext['connection'],
    webServer: services.webServer,
    loader: services.loader as DshContext['loader'],
    get<T = unknown>(key: string): T | undefined {
      return services[key] as T | undefined;
    },
    inject(requiredServices: string[], cb: (subCtx: DshContext) => void | Disposer): Disposer {
      if (requiredServices.every((s) => services[s] !== undefined)) {
        const maybeDispose = cb(ctx);
        return typeof maybeDispose === 'function' ? maybeDispose : () => {};
      }
      return () => {};
    },
    on(event: string, listener: (...args: any[]) => unknown): Disposer {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
      };
    },
  };

  return {
    ctx,
    tools,
    skills,
    warnings,
    agents,
    fetchRoutes,
    rpcHandlers,
    addAgent,
    disposeAll: () => emit('dispose'),
  };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    cleanups.pop()!();
  }
  while (servers.length > 0) {
    await servers.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('dsh-plugin-pinsight', () => {
  it('routes sessions by strict realpath containment and never matches sibling directories', async () => {
    const root = await makeTempDir('dsh-route-');
    const projA = path.join(root, 'proj-a');
    const projB = path.join(root, 'proj-b');
    const subA = path.join(projA, 'src', 'pages');
    const linkToA = path.join(root, 'link-a');
    await fs.mkdir(subA, { recursive: true });
    await fs.mkdir(projB, { recursive: true });
    await fs.symlink(projA, linkToA);

    expect(isPathContained(subA, projA)).toBe(true);
    expect(isPathContained(projB, projA)).toBe(false);
    expect(matchPathRelation(projB, projA)).toBeNull();
    expect(matchPathRelation(projA, projA)).toBe('exact');
    expect(matchPathRelation(subA, projA)).toBe('descendant');
    expect(matchPathRelation(root, projA)).toBe('ancestor');

    // Sibling projB must NEVER match projA
    const siblingOnly = await selectBestSessionForWorkspace(
      [{ sessionId: 'sess-b', cwd: projB, busy: false, lastActiveAt: 999 }],
      projA,
    );
    expect(siblingOnly).toBeNull();

    // Exact (via symlink realpath) beats descendant beats monorepo root ancestor
    const best = await selectBestSessionForWorkspace(
      [
        { sessionId: 'sess-mono', cwd: root, busy: false, lastActiveAt: 500 },
        { sessionId: 'sess-sub', cwd: subA, busy: false, lastActiveAt: 400 },
        { sessionId: 'sess-symlink-exact', cwd: linkToA, busy: false, lastActiveAt: 100 },
      ],
      projA,
    );
    expect(best?.sessionId).toBe('sess-symlink-exact');
  });

  it('validates Config via Cordis 4.1 Standard Schema contract and checks loopback host headers', () => {
    const parsedDefault = Config['~standard'].validate(undefined);
    expect('issues' in parsedDefault && parsedDefault.issues).toBeFalsy();
    if ('value' in parsedDefault) {
      expect(parsedDefault.value).toMatchObject({
        autoRegisterSkill: true,
        dispatchWhenBusy: 'queue',
        dispatchWhenNoSession: 'create',
        autoStartStandalone: false,
      });
    }

    expect(isLoopbackHostHeader('127.0.0.1:3080')).toBe(true);
    expect(isLoopbackHostHeader('localhost:3080')).toBe(true);
    expect(isLoopbackHostHeader('[::1]:3080')).toBe(true);
    expect(isLoopbackHostHeader('demo.example.com:3080')).toBe(false);
    expect(isLoopbackHostHeader(null)).toBe(false);
  });

  it('registers tools & skill in headless mode without opening any /ws/harness connection', async () => {
    const home = await makeTempDir('dsh-home-');
    const projA = await makeTempDir('dsh-proj-a-');
    const srvA = await startCanvasServer({
      workspaceRoot: projA,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    servers.push(srvA);

    const harness = createMockDshContext({ mode: 'headless', legacyMcpEntry: true });
    const dispose = apply(harness.ctx, {}, { overrideHome: home, pollIntervalMs: 100 });
    cleanups.push(dispose);

    expect(Array.from(harness.tools.keys()).sort()).toEqual([
      'pinsight_get_errors',
      'pinsight_get_overview',
      'pinsight_get_pins',
      'pinsight_mark_pins_fixed',
    ]);
    expect(harness.skills.has('ui-explore')).toBe(true);
    expect(harness.warnings.some((w) => w.includes('旧版 MCP'))).toBe(true);

    // Wait briefly to guarantee headless never connects to /ws/harness
    await new Promise((r) => setTimeout(r, 200));
    expect(srvA.wsHub.getHarnessStatus().connections).toHaveLength(0);

    // Tool still works in headless mode using the calling agent's session cwd
    const agentA = harness.addAgent({ id: 'headless-1', cwd: projA });
    const overviewRes = await harness.tools.get('pinsight_get_overview')!.execute({}, { agent: agentA });
    expect(overviewRes.workspaceRoot).toBe(projA);

    // An agent in an unrelated project C must NOT fall back to projA
    const projC = await makeTempDir('dsh-proj-c-');
    const agentC = harness.addAgent({ id: 'headless-c', cwd: projC });
    const missRes = await harness.tools.get('pinsight_get_overview')!.execute({}, { agent: agentC });
    expect(missRes.ok).toBe(false);
    expect(String(missRes.error)).toContain('未检测到运行中的 pinsight');
  });

  it('connects multi-workspace bridges, dispatches pins without cross-project leaks, queues busy sessions, creates web sessions, and gates remote tokens', async () => {
    const home = await makeTempDir('dsh-home-');
    const projA = await makeTempDir('dsh-proj-a-');
    const projB = await makeTempDir('dsh-proj-b-');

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
    const { node: nodeB } = await srvB.storage.addUrlNode('/settings', srvB.viteOrigin, 'Settings');

    const pinA = await srvA.storage.createPin({
      nodeId: nodeA.id,
      url: 'http://localhost:5173/orders',
      anchor: {
        cssSelector: 'button.pay',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<button class="pay">Pay</button>',
      },
      message: 'Fix padding',
    });
    const pinB = await srvB.storage.createPin({
      nodeId: nodeB.id,
      url: 'http://localhost:5174/settings',
      anchor: {
        cssSelector: 'h2.title',
        relX: 0.3,
        relY: 0.2,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<h2 class="title">Settings</h2>',
      },
      message: 'Increase font size',
    });

    const harness = createMockDshContext({
      mode: 'web',
      withSessionController: true,
    });
    const agentA = harness.addAgent({ id: 'sess-a', cwd: projA, status: 'idle' });
    // Note: NO session exists for projB initially!

    const dispose = apply(harness.ctx, {}, { overrideHome: home, pollIntervalMs: 100 });
    cleanups.push(dispose);

    // Wait until plugin connects to BOTH Project A and Project B servers
    await waitFor(
      () =>
        srvA.wsHub.getHarnessStatus().connected &&
        srvB.wsHub.getHarnessStatus().connected,
    );

    expect(srvA.wsHub.isCanvasOnline).toBe(false);
    expect(srvA.wsHub.getHarnessStatus().connections[0]?.sessions.map((s) => s.sessionId)).toEqual([
      'sess-a',
    ]);
    expect(srvB.wsHub.getHarnessStatus().connections[0]?.sessions).toHaveLength(0);

    // 1. Dispatch pinA -> wakes idle sess-a; never touches projB
    const resA = await fetch(`${srvA.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srvA.canvasOrigin,
        Authorization: `Bearer ${srvA.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_proj_a_1',
        kind: 'pins',
        pinIds: [pinA.id],
      }),
    });
    expect(resA.status).toBe(200);
    expect(await resA.json()).toMatchObject({ ok: true, sessionId: 'sess-a', queued: false });
    expect(agentA.received).toHaveLength(1);
    expect(agentA.received[0].content[0].text).toContain(pinA.id);
    expect(agentA.received[0].content[0].text).toContain('pinsight_get_pins');

    // 2. When sess-a is busy -> queues via followup and returns queued: true
    agentA.status = 'running';
    const resABusy = await fetch(`${srvA.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srvA.canvasOrigin,
        Authorization: `Bearer ${srvA.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_proj_a_2',
        kind: 'pins',
        pinIds: [pinA.id],
      }),
    });
    expect(resABusy.status).toBe(200);
    expect(await resABusy.json()).toMatchObject({ ok: true, sessionId: 'sess-a', queued: true });
    expect(agentA.received).toHaveLength(2);

    // 3. Dispatch pinB (no matching session in projB) -> web mode creates new session in projB!
    const resB = await fetch(`${srvB.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srvB.canvasOrigin,
        Authorization: `Bearer ${srvB.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_proj_b_1',
        kind: 'pins',
        pinIds: [pinB.id],
      }),
    });
    expect(resB.status).toBe(200);
    const jsonB = (await resB.json()) as { ok: boolean; sessionId: string; queued: boolean };
    expect(jsonB).toMatchObject({ ok: true, sessionId: 'created_1', queued: false });
    expect(harness.agents.get('created_1')?.received).toHaveLength(1);
    expect(harness.agents.get('created_1')?.received[0].content[0].text).toContain(pinB.id);
    expect(agentA.received).toHaveLength(2); // projA untouched!

    // 4. Client /api/pinsight/state endpoint enforces loopback-only token delivery
    const stateHandler = harness.fetchRoutes.get('/api/pinsight/state');
    expect(stateHandler).toBeDefined();

    const localResp = await stateHandler!(
      new Request('http://127.0.0.1:3080/api/pinsight/state', {
        headers: { host: '127.0.0.1:3080' },
      }),
    );
    const localData = (await localResp.json()) as {
      loopback: boolean;
      workspaces: Array<{ workspaceRoot: string; canvasUrl?: string; remoteBlocked: boolean }>;
    };
    expect(localData.loopback).toBe(true);
    expect(localData.workspaces).toHaveLength(2);
    expect(localData.workspaces.every((w) => w.canvasUrl?.includes('?token=') && !w.remoteBlocked)).toBe(
      true,
    );

    const remoteResp = await stateHandler!(
      new Request('https://tunnel.example.com/api/pinsight/state', {
        headers: { host: 'tunnel.example.com' },
      }),
    );
    const remoteData = (await remoteResp.json()) as {
      loopback: boolean;
      workspaces: Array<{ workspaceRoot: string; canvasUrl?: string; remoteBlocked: boolean }>;
    };
    expect(remoteData.loopback).toBe(false);
    expect(remoteData.workspaces.every((w) => w.canvasUrl === undefined && w.remoteBlocked)).toBe(
      true,
    );

    // 5. Disposing plugin cleanly tears down all /ws/harness connections
    dispose();
    await waitFor(
      () =>
        srvA.wsHub.getHarnessStatus().connections.length === 0 &&
        srvB.wsHub.getHarnessStatus().connections.length === 0,
    );
  });

  it('refuses auto-creating a session in non-web (other) mode when no workspace session matches', async () => {
    const home = await makeTempDir('dsh-home-');
    const projA = await makeTempDir('dsh-proj-a-');
    const srvA = await startCanvasServer({
      workspaceRoot: projA,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
    });
    servers.push(srvA);

    const { node: homeNode } = await srvA.storage.addUrlNode('/', srvA.viteOrigin, 'Home');
    const pinA = await srvA.storage.createPin({
      nodeId: homeNode.id,
      url: 'http://localhost:5173/',
      anchor: {
        cssSelector: 'main',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<main></main>',
      },
      message: 'Adjust layout',
    });

    const harness = createMockDshContext({ mode: 'other', withSessionController: true });
    const dispose = apply(harness.ctx, {}, { overrideHome: home, pollIntervalMs: 100 });
    cleanups.push(dispose);

    await waitFor(() => srvA.wsHub.getHarnessStatus().connected);
    expect(srvA.wsHub.getHarnessStatus().connections[0]?.canCreateSession).toBe(false);

    const res = await fetch(`${srvA.canvasOrigin}/api/v1/dispatch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: srvA.canvasOrigin,
        Authorization: `Bearer ${srvA.token}`,
      },
      body: JSON.stringify({
        requestId: 'req_other_reject',
        kind: 'pins',
        pinIds: [pinA.id],
      }),
    });
    expect(res.status).toBe(422);
    expect(harness.agents.size).toBe(0);
  });

  it('detects client origin/protocol mismatches, registers DSH sidebar slots, and builds <15KB ModuleLoader client bundle', async () => {
    expect(isBrowserLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isBrowserLoopbackHostname('localhost')).toBe(true);
    expect(isBrowserLoopbackHostname('[::1]')).toBe(true);
    expect(isBrowserLoopbackHostname('dev.example.com')).toBe(false);

    // Same-site loopback -> null
    expect(detectOriginMismatch('http://localhost:3080/chat', 'http://localhost:5173')).toBeNull();
    // Electron desktop file:// -> null
    expect(detectOriginMismatch('file:///index.html', 'http://localhost:5173')).toBeNull();

    // 127.0.0.1 vs localhost -> loopback-mismatch with one-click switchUrl
    const loopMismatch = detectOriginMismatch(
      'http://127.0.0.1:3080/session/1?foo=bar',
      'http://localhost:5173',
    );
    expect(loopMismatch?.kind).toBe('loopback-mismatch');
    expect(loopMismatch?.switchUrl).toBe('http://localhost:3080/session/1?foo=bar');

    // Schemeful Same-Site (http -> https) and Mixed Content (https -> http)
    expect(
      detectOriginMismatch('http://localhost:3080/', 'https://localhost:5173')?.kind,
    ).toBe('schemeful-cross-site');
    expect(
      detectOriginMismatch('https://localhost:3080/', 'http://localhost:5173')?.kind,
    ).toBe('mixed-content');

    const wsList = [
      {
        workspaceRoot: '/a',
        viteOrigin: 'http://localhost:5173',
        openPinCount: 2,
        fixedPinCount: 1,
        isCanvasOnline: true,
        updatedAt: 1,
        remoteBlocked: false,
        canvasUrl: 'http://localhost:4310/?token=t1',
      },
      {
        workspaceRoot: '/b',
        viteOrigin: 'http://localhost:5174',
        openPinCount: 3,
        fixedPinCount: 0,
        isCanvasOnline: false,
        updatedAt: 2,
        remoteBlocked: false,
        canvasUrl: 'http://localhost:4311/?token=t2',
      },
    ];
    expect(getTotalOpenPinCount(wsList)).toBe(5);
    expect(selectActiveWorkspace(wsList, '/b')?.workspaceRoot).toBe('/b');
    expect(selectActiveWorkspace(wsList, '/missing')?.workspaceRoot).toBe('/a');

    // Client plugin registration into sidebarRightTabs + slots
    const registeredTabs: string[] = [];
    const registeredSlots: string[] = [];
    const disposeClient = applyClient({
      sidebarRightTabs: {
        register(def) {
          registeredTabs.push(def.id);
          return () => {
            const idx = registeredTabs.indexOf(def.id);
            if (idx >= 0) registeredTabs.splice(idx, 1);
          };
        },
      },
      slots: {
        inject(_slotName, reg) {
          return reg();
        },
        register(desc) {
          registeredSlots.push(`${desc.name}:${desc.key}`);
          return () => {
            const idx = registeredSlots.indexOf(`${desc.name}:${desc.key}`);
            if (idx >= 0) registeredSlots.splice(idx, 1);
          };
        },
      },
    });
    expect(registeredTabs).toEqual(['dsh-plugin-pinsight']);
    expect(registeredSlots.sort()).toEqual([
      'sidebar.right.pane.tab.title:dsh-plugin-pinsight',
      'sidebar.right.pane.tab:dsh-plugin-pinsight',
    ]);
    disposeClient();
    expect(registeredTabs).toHaveLength(0);
    expect(registeredSlots).toHaveLength(0);

    // Verify built dist/client.js exists, is < 15KB, and registers cleanly via window.__ModuleLoader__
    const clientBundlePath = path.resolve(
      path.dirname(new URL(import.meta.url).pathname),
      '../dist/client.js',
    );
    const stat = await fs.stat(clientBundlePath);
    expect(stat.size).toBeGreaterThan(200);
    expect(stat.size).toBeLessThan(15 * 1024);

    const bundleCode = await fs.readFile(clientBundlePath, 'utf8');
    let registered: { id: string; factory: (req: (id: string) => unknown) => Record<string, unknown> } | null = null;
    const mockWindow = {
      __ModuleLoader__: {
        load(reg: typeof registered) {
          registered = reg;
        },
      },
    };
    const runner = new Function('window', bundleCode);
    runner(mockWindow);
    expect(registered).not.toBeNull();
    expect(registered!.id).toBe('dsh-plugin-pinsight');

    const requestedExternals: string[] = [];
    const clientExports = registered!.factory((spec) => {
      requestedExternals.push(spec);
      if (spec === 'react') {
        return { createElement: () => null, useState: () => [null, () => {}], useEffect: () => {} };
      }
      throw new Error(`Unexpected external require: ${spec}`);
    });
    expect(Array.from(new Set(requestedExternals))).toEqual(['react']);
    expect(clientExports.inject).toEqual(['slots', 'sidebarRightTabs']);
    expect(typeof clientExports.apply).toBe('function');
  });
});
