import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  AddUrlNodeRequestSchema,
  ArtifactEventSchema,
  CreatePinRequestSchema,
  DispatchRequestSchema,
  MarkPinsFixedRequestSchema,
  PatchLayoutRequestSchema,
  ReopenPinRequestSchema,
  type DispatchRequest,
  type HarnessConnectionStatus,
  type HarnessDispatchResult,
  type RuntimeInfo,
  buildPinsDispatchInstruction,
  buildPromoteDispatchInstruction,
  cleanupRuntimeInfo,
  generateAuthToken,
  isSameSite,
  parseFileNodeId,
  pathExists,
  removeInstanceRegistry,
  resolveInsideRoot,
  upsertInstanceRegistry,
  writeRuntimeInfo,
} from '@pinsight/shared';
import { ErrorStore, type WarningItem } from './error-store.js';
import {
  buildAllowedHosts,
  getSameSiteRedirectUrl,
  isHostAllowed,
  isOriginAllowedForApi,
  isOriginStrictCanvas,
  verifyBearerHeader,
} from './security.js';
import { CanvasStorage } from './storage.js';
import { WorkspaceWatcher } from './watcher.js';
import { type HarnessDispatchAck, WsHub } from './ws-hub.js';

export interface CompileCheckResult {
  ok: boolean;
  errors: Array<{
    message: string;
    frame?: string;
    loc?: { file: string; line: number; column: number };
  }>;
}

export interface StartCanvasServerOptions {
  workspaceRoot: string;
  viteOrigin?: string;
  port?: number;
  maxPortAttempts?: number;
  token?: string;
  https?: { key: string | Buffer; cert: string | Buffer };
  publicDir?: string;
  overrideHome?: string;
  watch?: boolean;
  watchDebounceMs?: number;
  registerRuntime?: boolean;
  dispatchTimeoutMs?: number;
  compileCheck?: (nodeId?: string) => Promise<CompileCheckResult | null>;
}

export interface CanvasServerHandle {
  port: number;
  token: string;
  workspaceRoot: string;
  viteOrigin: string;
  canvasOrigin: string;
  canvasUrl: string;
  storage: CanvasStorage;
  errorStore: ErrorStore;
  wsHub: WsHub;
  updateViteOrigin: (nextViteOrigin: string) => Promise<void>;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function listenOnce(server: http.Server | https.Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function closeServer(server: http.Server | https.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

export async function listenDualStackLoopback(
  createServer: () => http.Server | https.Server,
  handler: http.RequestListener,
  upgradeHandler: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void,
  startPort = 4310,
  maxAttempts = 20,
): Promise<{ port: number; close: () => Promise<void> }> {
  const attempts = startPort === 0 ? 1 : maxAttempts;
  for (let i = 0; i < attempts; i++) {
    const targetPort = startPort === 0 ? 0 : startPort + i;
    const v4 = createServer();
    const v6 = createServer();
    v4.on('request', handler);
    v4.on('upgrade', upgradeHandler);
    v6.on('request', handler);
    v6.on('upgrade', upgradeHandler);

    try {
      await listenOnce(v4, targetPort, '127.0.0.1');
      const addr = v4.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : targetPort;

      try {
        await listenOnce(v6, boundPort, '::1');
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL') {
          throw err;
        }
      }

      return {
        port: boundPort,
        close: async () => {
          await Promise.allSettled([closeServer(v4), closeServer(v6)]);
        },
      };
    } catch {
      await Promise.allSettled([closeServer(v4), closeServer(v6)]);
    }
  }

  throw new Error(
    `Unable to bind loopback port in range ${startPort}-${startPort + attempts - 1}`,
  );
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function defaultPublicDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../public');
}

export async function startCanvasServer(
  options: StartCanvasServerOptions,
): Promise<CanvasServerHandle> {
  const workspaceRoot = await fs.realpath(path.resolve(options.workspaceRoot));
  const token = options.token ?? generateAuthToken();
  const publicDir = options.publicDir ?? defaultPublicDir();
  const registerRuntime = options.registerRuntime ?? true;

  let viteOrigin = options.viteOrigin ?? (options.https ? 'https://localhost:5173' : 'http://localhost:5173');
  let boundPort = options.port ?? 4310;
  let canvasOrigin = '';
  let canvasUrl = '';
  let allowedHosts = new Set<string>();

  const recomputeOrigins = () => {
    const parsedVite = new URL(viteOrigin);
    const protocol = options.https ? 'https:' : parsedVite.protocol;
    const hostname = parsedVite.hostname;
    const formattedHost = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
    canvasOrigin = `${protocol}//${formattedHost}:${boundPort}`;
    canvasUrl = `${canvasOrigin}/?token=${token}`;
    allowedHosts = buildAllowedHosts(boundPort, hostname);
  };

  const storage = new CanvasStorage(workspaceRoot);
  await storage.init();

  const errorStore = new ErrorStore(workspaceRoot);
  await errorStore.init();

  const buildOverviewPayload = () => {
    const canvas = storage.getCanvasState();
    const metas = storage.getVariantMetas();
    const pins = storage.getPins({ status: 'all' });

    const nodes = Object.values(canvas.nodes).map((node) => {
      const nodePins = pins.filter((p) => p.nodeId === node.id);
      const counts = {
        open: nodePins.filter((p) => p.status === 'open').length,
        fixed: nodePins.filter((p) => p.status === 'fixed').length,
        resolved: nodePins.filter((p) => p.status === 'resolved').length,
      };
      if (node.source.type === 'file') {
        const meta = metas[node.id];
        return {
          id: node.id,
          type: 'file' as const,
          topic: node.source.topic,
          variant: node.source.variant,
          title: meta?.title ?? `${node.source.topic}/${node.source.variant}`,
          summary: meta?.summary ?? '',
          entryPath: `.pinsight/${node.source.topic}/${node.source.variant}/${meta?.entry ?? 'index.tsx'}`,
          previewUrl: `${viteOrigin}/__pinsight/${node.source.topic}/${node.source.variant}`,
          dimensions: meta?.dimensions,
          parentIds: meta?.parentIds,
          pinCounts: counts,
        };
      }
      return {
        id: node.id,
        type: 'url' as const,
        title: node.source.title ?? node.source.startUrl,
        startUrl: node.source.startUrl,
        previewUrl: node.source.startUrl,
        sameSite: isSameSite(new URL(node.source.startUrl).origin, canvasOrigin),
        pinCounts: counts,
      };
    });

    return {
      workspaceRoot,
      viteOrigin,
      canvasOrigin,
      canvasUrl,
      isCanvasOnline: wsHub.isCanvasOnline,
      harness: wsHub.getHarnessStatus(),
      hasPreviewTsx: storage.getHasPreviewTsx(),
      warnings: errorStore.getWarnings(),
      nodes,
    };
  };

  const buildInitState = () => ({
    workspaceRoot,
    viteOrigin,
    canvasOrigin,
    canvas: storage.getCanvasState(),
    variantMetas: storage.getVariantMetas(),
    pins: storage.getPins({ status: 'all' }),
    harness: wsHub.getHarnessStatus(),
    hasPreviewTsx: storage.getHasPreviewTsx(),
    errors: errorStore.getAllReports(Object.keys(storage.getCanvasState().nodes)),
    warnings: errorStore.getWarnings(),
  });

  const DISPATCH_CACHE_TTL_MS = 5 * 60 * 1000;
  const dispatchTimeoutMs = options.dispatchTimeoutMs ?? 5000;

  interface DispatchCacheEntry {
    requestId: string;
    clientId: string;
    payload: DispatchRequest;
    instruction: string;
    kind: 'pins' | 'promote';
    pinIds: string[];
    nodeId?: string;
    requestedAt: number;
    updatedAt: number;
    state: 'pending' | 'settled';
    timedOut: boolean;
    result?: HarnessDispatchResult;
    eventRecorded: boolean;
    recordPromise?: Promise<void>;
  }

  const dispatchCache = new Map<string, DispatchCacheEntry>();
  const pendingDispatchWaiters = new Map<string, Set<(ack: HarnessDispatchAck) => void>>();

  const pruneDispatchCache = () => {
    const now = Date.now();
    for (const [reqId, entry] of dispatchCache.entries()) {
      if (now - entry.updatedAt > DISPATCH_CACHE_TTL_MS && !pendingDispatchWaiters.has(reqId)) {
        dispatchCache.delete(reqId);
      }
    }
  };

  const handleHarnessDispatchAck = (clientId: string, ack: HarnessDispatchAck) => {
    const entry = dispatchCache.get(ack.requestId);
    if (!entry || entry.clientId !== clientId) return;

    const result: HarnessDispatchResult = {
      requestId: ack.requestId,
      ok: ack.ok,
      sessionId: ack.sessionId,
      queued: ack.queued,
      deduplicated: ack.deduplicated,
      error: ack.error,
    };

    entry.state = 'settled';
    entry.updatedAt = Date.now();
    entry.result = result;

    if (ack.ok && !entry.eventRecorded) {
      entry.eventRecorded = true;
      const latencyMs = Math.max(0, Date.now() - entry.requestedAt);
      entry.recordPromise = storage
        .recordEvent({
          ts: entry.requestedAt,
          type: 'dsh_dispatched',
          kind: entry.kind,
          pinIds: entry.pinIds,
          nodeId: entry.nodeId,
          sessionId: ack.sessionId,
          latencyMs,
        })
        .catch(() => undefined);
    }

    const waiters = pendingDispatchWaiters.get(ack.requestId);
    if (waiters && waiters.size > 0) {
      pendingDispatchWaiters.delete(ack.requestId);
      for (const resolve of waiters) {
        resolve(ack);
      }
    }

    if (entry.timedOut) {
      const broadcastLate = () => {
        wsHub.broadcast({ type: 'harness:dispatch-result', payload: result });
      };
      if (entry.recordPromise) {
        void entry.recordPromise.finally(broadcastLate);
      } else {
        broadcastLate();
      }
    }
  };

  const buildWorkspaceStatePayload = () => {
    const pins = storage.getPins({ status: 'all' });
    return {
      workspaceRoot,
      canvasUrl,
      viteOrigin,
      openPinCount: pins.filter((p) => p.status === 'open').length,
      fixedPinCount: pins.filter((p) => p.status === 'fixed').length,
      isCanvasOnline: wsHub.isCanvasOnline,
    };
  };

  const wsHub: WsHub = new WsHub(
    () => ({ allowedHosts, canvasOrigin, token }),
    buildInitState,
    {
      getWorkspaceState: buildWorkspaceStatePayload,
      onDispatchAck: handleHarnessDispatchAck,
    },
  );

  const selectHarnessTarget = (
    payload: DispatchRequest,
    connections: HarnessConnectionStatus[],
  ):
    | { ok: true; target: HarnessConnectionStatus }
    | { ok: false; status: number; body: Record<string, unknown> } => {
    const dispatchable = connections.filter((c) => c.dispatchable);
    if (dispatchable.length === 0) {
      return {
        ok: false,
        status: 503,
        body: { error: 'No dispatchable DSH harness connected', code: 'HARNESS_OFFLINE' },
      };
    }

    if (payload.targetClientId) {
      const target = dispatchable.find((c) => c.clientId === payload.targetClientId);
      if (!target) {
        return {
          ok: false,
          status: 503,
          body: {
            error: `Target harness client unavailable: ${payload.targetClientId}`,
            code: 'HARNESS_TARGET_UNAVAILABLE',
          },
        };
      }
      return { ok: true, target };
    }

    if (payload.sessionId) {
      const holding = dispatchable.filter((c) =>
        c.sessions.some((s) => s.sessionId === payload.sessionId),
      );
      if (holding.length === 1) return { ok: true, target: holding[0] };
      if (holding.length > 1) {
        return {
          ok: false,
          status: 409,
          body: {
            error: 'Multiple harness connections hold the requested session',
            code: 'AMBIGUOUS_HARNESS',
            candidates: holding,
          },
        };
      }
      return {
        ok: false,
        status: 404,
        body: {
          error: `Session not found on any connected harness: ${payload.sessionId}`,
          code: 'SESSION_NOT_FOUND',
        },
      };
    }

    const matched = dispatchable.filter((c) => c.sessions.length > 0);
    if (matched.length === 1) return { ok: true, target: matched[0] };
    if (matched.length > 1) {
      const interactive = matched.filter((c) => c.mode === 'web' || c.mode === 'desktop');
      if (interactive.length === 1) return { ok: true, target: interactive[0] };
      return {
        ok: false,
        status: 409,
        body: {
          error:
            'Multiple harness connections have matching workspace sessions; specify targetClientId or sessionId',
          code: 'AMBIGUOUS_HARNESS',
          candidates: interactive.length > 1 ? interactive : matched,
        },
      };
    }

    const creatable = dispatchable.filter(
      (c) => (c.mode === 'web' || c.mode === 'desktop') && c.canCreateSession,
    );
    if (creatable.length === 1) return { ok: true, target: creatable[0] };
    if (creatable.length > 1) {
      return {
        ok: false,
        status: 409,
        body: {
          error:
            'Multiple harness connections can create a new session; specify targetClientId',
          code: 'AMBIGUOUS_HARNESS',
          candidates: creatable,
        },
      };
    }

    return {
      ok: false,
      status: 422,
      body: {
        error:
          'No matching session found for this workspace and no connected harness can create a session',
        code: 'NO_MATCHING_SESSION',
      },
    };
  };

  const waitForDispatchAck = (
    requestId: string,
    timeoutMs: number,
  ): Promise<HarnessDispatchAck | null> =>
    new Promise((resolve) => {
      let settled = false;
      const onAck = (ack: HarnessDispatchAck) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ack);
      };

      let set = pendingDispatchWaiters.get(requestId);
      if (!set) {
        set = new Set();
        pendingDispatchWaiters.set(requestId, set);
      }
      set.add(onAck);

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const current = pendingDispatchWaiters.get(requestId);
        current?.delete(onAck);
        if (current && current.size === 0) {
          pendingDispatchWaiters.delete(requestId);
        }
        resolve(null);
      }, timeoutMs);
      timer.unref?.();
    });

  const resolveErrorNodeId = (payload: { nodeId?: string; url?: string }): string | null => {
    if (payload.nodeId) return payload.nodeId;
    if (!payload.url) return null;
    try {
      const parsed = new URL(payload.url);
      const virtualMatch = /\/__pinsight\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)/.exec(
        parsed.pathname,
      );
      if (virtualMatch) {
        return `file:${virtualMatch[1]}/${virtualMatch[2]}`;
      }
      const nodes = Object.values(storage.getCanvasState().nodes);
      // Match URL node by longest prefix
      let bestMatch: { id: string; len: number } | null = null;
      for (const node of nodes) {
        if (node.source.type !== 'url') continue;
        const start = new URL(node.source.startUrl);
        if (start.origin !== parsed.origin) continue;
        if (parsed.pathname.startsWith(start.pathname)) {
          if (!bestMatch || start.pathname.length > bestMatch.len) {
            bestMatch = { id: node.id, len: start.pathname.length };
          }
        }
      }
      if (bestMatch) return bestMatch.id;
    } catch {
      // ignore invalid URL
    }
    return null;
  };

  const runCompileCheckForNode = async (nodeId?: string): Promise<void> => {
    if (options.compileCheck) {
      if (nodeId) {
        if (parseFileNodeId(nodeId)) {
          const res = await options.compileCheck(nodeId);
          if (res) {
            await errorStore.setCompileErrors(nodeId, res.errors);
          }
        }
      } else {
        const fileNodes = Object.values(storage.getCanvasState().nodes).filter(
          (n) => n.source.type === 'file',
        );
        for (const node of fileNodes) {
          const res = await options.compileCheck(node.id);
          if (res) {
            await errorStore.setCompileErrors(node.id, res.errors);
          }
        }
      }
      return;
    }

    // Fallback HTTP call to Vite plugin internal compile-check when running standalone
    const targets = nodeId
      ? [nodeId].filter((id) => Boolean(parseFileNodeId(id)))
      : Object.values(storage.getCanvasState().nodes)
          .filter((n) => n.source.type === 'file')
          .map((n) => n.id);

    for (const target of targets) {
      try {
        const res = await fetch(`${viteOrigin}/__pinsight/__internal/compile-check`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ nodeId: target }),
        });
        if (res.ok) {
          const data = (await res.json()) as CompileCheckResult;
          await errorStore.setCompileErrors(target, data.errors ?? []);
        }
      } catch {
        // Vite server might be offline
      }
    }
  };

  const handleRequest: http.RequestListener = async (req, res) => {
    try {
      if (!isHostAllowed(req.headers.host, allowedHosts)) {
        sendJson(res, 403, { error: 'Forbidden: invalid Host header' });
        return;
      }

      const urlObj = new URL(req.url ?? '/', canvasOrigin);
      const pathname = urlObj.pathname;
      const method = (req.method ?? 'GET').toUpperCase();

      // Static frontend assets (no token required, Host already verified)
      if (!pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        // Same-site redirect if user opened 127.0.0.1 instead of localhost (or vice versa)
        if (pathname === '/' || pathname === '/index.html') {
          const redirectUrl = getSameSiteRedirectUrl(req, canvasOrigin);
          if (redirectUrl) {
            res.writeHead(302, { Location: redirectUrl });
            res.end();
            return;
          }
        }

        const relAsset = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        if (!(await pathExists(publicDir))) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            `<!doctype html><html><head><meta name="referrer" content="no-referrer"></head><body><h1>pinsight Canvas Server</h1><p>Canvas UI assets not built yet. Run <code>pnpm --filter @pinsight/canvas-ui build</code>.</p></body></html>`,
          );
          return;
        }

        let filePath: string;
        try {
          filePath = await resolveInsideRoot(publicDir, relAsset);
        } catch {
          sendJson(res, 403, { error: 'Forbidden path' });
          return;
        }

        if (!(await pathExists(filePath))) {
          // SPA fallback to index.html
          filePath = path.join(publicDir, 'index.html');
          if (!(await pathExists(filePath))) {
            sendJson(res, 404, { error: 'Not Found' });
            return;
          }
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        const content = await fs.readFile(filePath);
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
        });
        res.end(method === 'HEAD' ? undefined : content);
        return;
      }

      // API requests: CORS preflight rejected for cross-origin, strict Origin + Bearer Token
      if (!isOriginAllowedForApi(req.headers.origin, canvasOrigin)) {
        sendJson(res, 403, { error: 'Forbidden: cross-origin API request blocked' });
        return;
      }

      if (!verifyBearerHeader(req.headers.authorization, token)) {
        sendJson(res, 401, {
          error: 'Unauthorized: invalid or expired token',
          code: 'TOKEN_INVALID',
        });
        return;
      }

      // Route table
      if (method === 'GET' && pathname === '/api/v1/health') {
        sendJson(res, 200, {
          ok: true,
          pid: process.pid,
          workspaceRoot,
          viteOrigin,
          canvasOrigin,
          isCanvasOnline: wsHub.isCanvasOnline,
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/overview') {
        sendJson(res, 200, buildOverviewPayload());
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/pins') {
        const nodeId = urlObj.searchParams.get('nodeId') ?? undefined;
        const statusParam = (urlObj.searchParams.get('status') ?? 'open') as
          | 'open'
          | 'fixed'
          | 'resolved'
          | 'all';
        const pins = storage.getPins({ nodeId, status: statusParam });
        if (urlObj.searchParams.get('source') === 'mcp') {
          await storage.recordEvent({
            ts: Date.now(),
            type: 'mcp_get_pins',
            openCount: pins.filter((p) => p.status === 'open').length,
            nodeId,
          });
        }
        sendJson(res, 200, { pins });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/pins') {
        const body = await readJsonBody(req);
        const parsed = CreatePinRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid pin payload', details: parsed.error.flatten() });
          return;
        }
        const pin = await storage.createPin(parsed.data);
        wsHub.broadcast({ type: 'pin:updated', payload: { pins: storage.getPins({ status: 'all' }) } });
        wsHub.pushWorkspaceState();
        sendJson(res, 201, { pin });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/pins/mark-fixed') {
        const body = await readJsonBody(req);
        const parsed = MarkPinsFixedRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid mark-fixed payload', details: parsed.error.flatten() });
          return;
        }
        const result = await storage.markPinsFixed(parsed.data.fixes);
        if (result.updated.length > 0) {
          wsHub.broadcast({
            type: 'pin:updated',
            payload: { pins: storage.getPins({ status: 'all' }) },
          });
          wsHub.pushWorkspaceState();
        }
        sendJson(res, 200, result);
        return;
      }

      const resolveMatch = /^\/api\/v1\/pins\/([^/]+)\/resolve$/.exec(pathname);
      if (method === 'POST' && resolveMatch) {
        const pinId = decodeURIComponent(resolveMatch[1]);
        const pin = await storage.resolvePin(pinId);
        wsHub.broadcast({ type: 'pin:updated', payload: { pins: storage.getPins({ status: 'all' }) } });
        wsHub.pushWorkspaceState();
        sendJson(res, 200, { pin });
        return;
      }

      const reopenMatch = /^\/api\/v1\/pins\/([^/]+)\/reopen$/.exec(pathname);
      if (method === 'POST' && reopenMatch) {
        const pinId = decodeURIComponent(reopenMatch[1]);
        const body = await readJsonBody(req);
        const parsed = ReopenPinRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid reopen message', details: parsed.error.flatten() });
          return;
        }
        const pin = await storage.reopenPin(pinId, parsed.data.message);
        wsHub.broadcast({ type: 'pin:updated', payload: { pins: storage.getPins({ status: 'all' }) } });
        wsHub.pushWorkspaceState();
        sendJson(res, 200, { pin });
        return;
      }

      const deletePinMatch = /^\/api\/v1\/pins\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && deletePinMatch) {
        const pinId = decodeURIComponent(deletePinMatch[1]);
        const pin = await storage.deletePin(pinId);
        wsHub.broadcast({ type: 'pin:updated', payload: { pins: storage.getPins({ status: 'all' }) } });
        wsHub.pushWorkspaceState();
        sendJson(res, 200, { deleted: pin });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/nodes/url') {
        const body = await readJsonBody(req);
        const parsed = AddUrlNodeRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid URL node payload', details: parsed.error.flatten() });
          return;
        }
        const { node, sameSite } = await storage.addUrlNode(
          parsed.data.url,
          viteOrigin,
          parsed.data.title,
        );
        wsHub.broadcast({ type: 'node:upserted', payload: { node } });
        sendJson(res, 201, { node, sameSite });
        return;
      }

      const deleteNodeMatch = /^\/api\/v1\/nodes\/(.+)$/.exec(pathname);
      if (method === 'DELETE' && deleteNodeMatch) {
        const nodeId = decodeURIComponent(deleteNodeMatch[1]);
        const deleted = await storage.deleteUrlNode(nodeId);
        if (!deleted) {
          sendJson(res, 404, { error: `URL node not found or cannot delete file node: ${nodeId}` });
          return;
        }
        wsHub.broadcast({ type: 'node:removed', payload: { nodeId } });
        wsHub.broadcast({ type: 'pin:updated', payload: { pins: storage.getPins({ status: 'all' }) } });
        wsHub.pushWorkspaceState();
        sendJson(res, 200, { deleted: true, nodeId });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/dispatch') {
        if (!isOriginStrictCanvas(req.headers.origin, canvasOrigin)) {
          sendJson(res, 403, { error: 'Forbidden: dispatch requires exact canvas Origin' });
          return;
        }

        const body = await readJsonBody(req);
        const parsed = DispatchRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, {
            error: 'Invalid dispatch payload',
            details: parsed.error.flatten(),
          });
          return;
        }

        pruneDispatchCache();
        const payload = parsed.data;
        const existing = dispatchCache.get(payload.requestId);

        if (existing) {
          if (existing.state === 'settled' && existing.result) {
            if (existing.recordPromise) {
              await existing.recordPromise;
            }
            sendJson(res, existing.result.ok ? 200 : 502, existing.result);
            return;
          }

          // Pending sticky retry: pin strictly to original clientId
          const harnessStatus = wsHub.getHarnessStatus();
          const originalConn = harnessStatus.connections.find(
            (c) => c.clientId === existing.clientId && c.dispatchable,
          );
          if (!originalConn) {
            sendJson(res, 503, {
              error: 'Original harness connection is no longer available',
              code: 'HARNESS_OFFLINE',
              requestId: payload.requestId,
            });
            return;
          }

          existing.updatedAt = Date.now();
          const ackPromise = waitForDispatchAck(payload.requestId, dispatchTimeoutMs);
          const sent = wsHub.sendHarnessDispatch(existing.clientId, {
            type: 'harness:dispatch',
            requestId: existing.requestId,
            workspaceRoot,
            payload: existing.payload,
            instruction: existing.instruction,
          });
          if (!sent) {
            sendJson(res, 503, {
              error: 'Failed to send dispatch to original harness connection',
              code: 'HARNESS_OFFLINE',
              requestId: payload.requestId,
            });
            return;
          }

          const ack = await ackPromise;
          if (!ack) {
            existing.timedOut = true;
            sendJson(res, 504, {
              ok: false,
              error: 'Harness dispatch timed out; delivery status unknown',
              code: 'DISPATCH_TIMEOUT',
              requestId: payload.requestId,
            });
            return;
          }
          if (existing.recordPromise) {
            await existing.recordPromise;
          }
          sendJson(res, ack.ok ? 200 : 502, existing.result);
          return;
        }

        // Fresh requestId: validate workspace entities & build trusted short instruction
        let instruction = '';
        let eventPinIds: string[] = [];
        let eventNodeId: string | undefined;

        if (payload.kind === 'pins') {
          const uniquePinIds = Array.from(new Set(payload.pinIds));
          const allPins = new Map(storage.getPins({ status: 'all' }).map((p) => [p.id, p]));
          const missingPinIds: string[] = [];
          const nonOpenPinIds: string[] = [];
          const matchedNodeIds = new Set<string>();

          for (const pinId of uniquePinIds) {
            const pin = allPins.get(pinId);
            if (!pin) {
              missingPinIds.push(pinId);
              continue;
            }
            if (pin.status !== 'open') {
              nonOpenPinIds.push(pinId);
              continue;
            }
            if (payload.nodeId && pin.nodeId !== payload.nodeId) {
              sendJson(res, 400, {
                error: `Pin ${pinId} does not belong to node ${payload.nodeId}`,
              });
              return;
            }
            matchedNodeIds.add(pin.nodeId);
          }

          if (missingPinIds.length > 0) {
            sendJson(res, 404, { error: 'Pin(s) not found', missingPinIds });
            return;
          }
          if (nonOpenPinIds.length > 0) {
            sendJson(res, 409, {
              error: 'All pins must be in open status to dispatch',
              code: 'PINS_NOT_OPEN',
              nonOpenPinIds,
            });
            return;
          }

          instruction = buildPinsDispatchInstruction({
            pinIds: uniquePinIds,
            nodeId: payload.nodeId,
          });
          eventPinIds = uniquePinIds;
          eventNodeId =
            payload.nodeId ?? (matchedNodeIds.size === 1 ? Array.from(matchedNodeIds)[0] : undefined);
        } else {
          const node = storage.getCanvasState().nodes[payload.nodeId];
          if (!node) {
            sendJson(res, 404, { error: `Node not found: ${payload.nodeId}` });
            return;
          }
          if (node.source.type !== 'file') {
            sendJson(res, 400, { error: 'Only file exploration nodes can be promoted' });
            return;
          }
          const meta = storage.getVariantMeta(node.id);
          const openPins = storage.getPins({ nodeId: node.id, status: 'open' });
          const entryPath = `.pinsight/${node.source.topic}/${node.source.variant}/${meta?.entry ?? 'index.tsx'}`;

          instruction = buildPromoteDispatchInstruction({
            nodeId: node.id,
            entryPath,
            title: meta?.title,
            openPinCount: openPins.length,
          });
          eventPinIds = openPins.map((p) => p.id);
          eventNodeId = node.id;
        }

        const selection = selectHarnessTarget(payload, wsHub.getHarnessStatus().connections);
        if (!selection.ok) {
          sendJson(res, selection.status, selection.body);
          return;
        }

        const requestedAt = Date.now();
        const cacheEntry: DispatchCacheEntry = {
          requestId: payload.requestId,
          clientId: selection.target.clientId,
          payload,
          instruction,
          kind: payload.kind,
          pinIds: eventPinIds,
          nodeId: eventNodeId,
          requestedAt,
          updatedAt: requestedAt,
          state: 'pending',
          timedOut: false,
          eventRecorded: false,
        };
        dispatchCache.set(payload.requestId, cacheEntry);

        const ackPromise = waitForDispatchAck(payload.requestId, dispatchTimeoutMs);
        const sent = wsHub.sendHarnessDispatch(selection.target.clientId, {
          type: 'harness:dispatch',
          requestId: payload.requestId,
          workspaceRoot,
          payload,
          instruction,
        });

        if (!sent) {
          dispatchCache.delete(payload.requestId);
          pendingDispatchWaiters.delete(payload.requestId);
          sendJson(res, 503, {
            error: 'Failed to send dispatch to harness connection',
            code: 'HARNESS_OFFLINE',
          });
          return;
        }

        const ack = await ackPromise;
        if (!ack) {
          cacheEntry.timedOut = true;
          sendJson(res, 504, {
            ok: false,
            error: 'Harness dispatch timed out; delivery status unknown',
            code: 'DISPATCH_TIMEOUT',
            requestId: payload.requestId,
          });
          return;
        }

        if (cacheEntry.recordPromise) {
          await cacheEntry.recordPromise;
        }
        sendJson(res, ack.ok ? 200 : 502, cacheEntry.result);
        return;
      }

      if (method === 'PATCH' && pathname === '/api/v1/canvas/layout') {
        const body = await readJsonBody(req);
        const parsed = PatchLayoutRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid layout patch', details: parsed.error.flatten() });
          return;
        }
        const canvas = await storage.patchLayout(parsed.data);
        sendJson(res, 200, { canvas });
        return;
      }

      if (method === 'GET' && pathname === '/api/v1/errors') {
        const nodeId = urlObj.searchParams.get('nodeId') ?? undefined;
        await runCompileCheckForNode(nodeId);
        if (nodeId) {
          sendJson(res, 200, {
            node: errorStore.getNodeReport(nodeId),
            warnings: errorStore.getWarnings(),
          });
        } else {
          sendJson(res, 200, {
            nodes: errorStore.getAllReports(Object.keys(storage.getCanvasState().nodes)),
            warnings: errorStore.getWarnings(),
          });
        }
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/internal/errors') {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const signal = body.signal as string | undefined;

        if (signal === 'warning') {
          const code = body.code as WarningItem['code'];
          const message = (body.message as string | null) ?? null;
          errorStore.setWarning(code, message);
          wsHub.broadcast({
            type: 'error:updated',
            payload: {
              errors: errorStore.getAllReports(Object.keys(storage.getCanvasState().nodes)),
              warnings: errorStore.getWarnings(),
            },
          });
          sendJson(res, 200, { ok: true });
          return;
        }

        if (signal === 'page-boot') {
          const resolvedId = resolveErrorNodeId({
            nodeId: body.nodeId as string | undefined,
            url: body.url as string | undefined,
          });
          if (resolvedId) {
            await errorStore.recordPageBoot(
              resolvedId,
              typeof body.bootedAt === 'number' ? body.bootedAt : Date.now(),
            );
            wsHub.broadcast({
              type: 'error:updated',
              payload: {
                nodeId: resolvedId,
                report: errorStore.getNodeReport(resolvedId),
              },
            });
          }
          sendJson(res, 200, { ok: true, nodeId: resolvedId });
          return;
        }

        if (signal === 'compile') {
          const targetId = body.nodeId as string | undefined;
          const errors = (body.errors as CompileCheckResult['errors']) ?? [];
          if (targetId) {
            await errorStore.setCompileErrors(targetId, errors);
            wsHub.broadcast({
              type: 'error:updated',
              payload: { nodeId: targetId, report: errorStore.getNodeReport(targetId) },
            });
          } else {
            // Broadcast Vite src compile error to all URL nodes
            const urlIds = Object.values(storage.getCanvasState().nodes)
              .filter((n) => n.source.type === 'url')
              .map((n) => n.id);
            for (const uid of urlIds) {
              await errorStore.setCompileErrors(uid, errors);
            }
            wsHub.broadcast({
              type: 'error:updated',
              payload: {
                errors: errorStore.getAllReports(Object.keys(storage.getCanvasState().nodes)),
              },
            });
          }
          sendJson(res, 200, { ok: true });
          return;
        }

        // Runtime or console_error
        const resolvedId = resolveErrorNodeId({
          nodeId: body.nodeId as string | undefined,
          url: body.url as string | undefined,
        });
        if (resolvedId) {
          await errorStore.recordRuntimeError({
            nodeId: resolvedId,
            kind: body.kind === 'console_error' ? 'console_error' : 'runtime',
            message: String(body.message ?? 'Unknown runtime error'),
            stack: typeof body.stack === 'string' ? body.stack : undefined,
            url: typeof body.url === 'string' ? body.url : undefined,
            capturedAt: typeof body.capturedAt === 'number' ? body.capturedAt : Date.now(),
          });
          wsHub.broadcast({
            type: 'error:updated',
            payload: { nodeId: resolvedId, report: errorStore.getNodeReport(resolvedId) },
          });
        }
        sendJson(res, 200, { ok: true, nodeId: resolvedId });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/internal/register-vite') {
        const body = (await readJsonBody(req)) as { viteOrigin?: string };
        if (!body.viteOrigin) {
          sendJson(res, 400, { error: 'viteOrigin is required' });
          return;
        }
        await updateViteOrigin(body.viteOrigin);
        sendJson(res, 200, { ok: true, viteOrigin, canvasOrigin, canvasUrl });
        return;
      }

      if (method === 'POST' && pathname === '/api/v1/events') {
        const body = await readJsonBody(req);
        const parsed = ArtifactEventSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: 'Invalid event payload', details: parsed.error.flatten() });
          return;
        }
        await storage.recordEvent(parsed.data);
        sendJson(res, 201, { ok: true });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 400, { error: message });
    }
  };

  const createServer = () =>
    options.https
      ? https.createServer({ key: options.https.key, cert: options.https.cert })
      : http.createServer();

  const bound = await listenDualStackLoopback(
    createServer,
    handleRequest,
    (req, socket, head) => wsHub.handleUpgrade(req, socket, head),
    options.port ?? 4310,
    options.maxPortAttempts ?? 20,
  );
  boundPort = bound.port;
  recomputeOrigins();

  const persistRuntimeFiles = async () => {
    if (!registerRuntime) return;
    const info: RuntimeInfo = {
      schemaVersion: 1,
      pid: process.pid,
      port: boundPort,
      token,
      workspaceRoot,
      viteOrigin,
      canvasOrigin,
      canvasUrl,
      startedAt: Date.now(),
    };
    await writeRuntimeInfo(workspaceRoot, info);
    await upsertInstanceRegistry(info, options.overrideHome);
  };

  const updateViteOrigin = async (nextViteOrigin: string) => {
    viteOrigin = nextViteOrigin;
    recomputeOrigins();
    await persistRuntimeFiles();
    wsHub.broadcast({ type: 'state:init', payload: buildInitState() });
    wsHub.pushWorkspaceState();
  };

  await persistRuntimeFiles();

  let watcher: WorkspaceWatcher | null = null;
  if (options.watch !== false) {
    watcher = new WorkspaceWatcher(
      workspaceRoot,
      storage,
      errorStore,
      {
        onNodeUpserted: (nodeId) => {
          const node = storage.getCanvasState().nodes[nodeId];
          const meta = storage.getVariantMeta(nodeId);
          wsHub.broadcast({ type: 'node:upserted', payload: { node, meta } });
        },
        onNodeRemoved: (nodeId) => {
          wsHub.broadcast({ type: 'node:removed', payload: { nodeId } });
        },
        onVariantSourceChanged: (nodeId) => {
          void runCompileCheckForNode(nodeId).then(() => {
            wsHub.broadcast({
              type: 'error:updated',
              payload: { nodeId, report: errorStore.getNodeReport(nodeId) },
            });
          });
        },
        onPreviewChanged: (exists) => {
          wsHub.broadcast({
            type: 'error:updated',
            payload: {
              hasPreviewTsx: exists,
              warnings: errorStore.getWarnings(),
            },
          });
        },
      },
      options.watchDebounceMs ?? 500,
    );
    await watcher.start();
  } else {
    await storage.scanExistingVariants();
    const hasPreview = await storage.refreshPreviewStatus();
    errorStore.setWarning(
      'missing_preview',
      hasPreview
        ? null
        : '缺少 .pinsight/preview.tsx：探索方案将以无 Provider 包装模式渲染，可能缺少全局样式或组件库上下文。',
    );
  }

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await watcher?.close();
    await wsHub.close();
    await bound.close();
    if (registerRuntime) {
      await cleanupRuntimeInfo(workspaceRoot, process.pid, token);
      await removeInstanceRegistry(workspaceRoot, process.pid, token, options.overrideHome);
    }
  };

  return {
    port: boundPort,
    token,
    workspaceRoot,
    get viteOrigin() {
      return viteOrigin;
    },
    get canvasOrigin() {
      return canvasOrigin;
    },
    get canvasUrl() {
      return canvasUrl;
    },
    storage,
    errorStore,
    wsHub,
    updateViteOrigin,
    close,
  };
}
