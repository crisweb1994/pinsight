import type http from 'node:http';
import type { Duplex } from 'node:stream';
import {
  HARNESS_WS_CLOSE_SUPERSEDED,
  type HarnessBridgeStatus,
  type HarnessClientMode,
  type HarnessConnectionStatus,
  type HarnessSessionSummary,
  type HarnessWorkspaceStateMessage,
  type HarnessWsMessage,
  type ServerWsMessage,
} from '@pinsight/shared';
import { WebSocket, WebSocketServer } from 'ws';
import {
  isHostAllowed,
  isOriginAbsent,
  isOriginAllowedForWs,
  verifyBearerHeader,
  verifyWsSubprotocols,
} from './security.js';

export interface HarnessDispatchAck {
  requestId: string;
  ok: boolean;
  sessionId?: string;
  queued?: boolean;
  deduplicated?: boolean;
  error?: string;
}

export interface WsHubHarnessOptions {
  getWorkspaceState: () => Omit<HarnessWorkspaceStateMessage, 'type'>;
  onDispatchAck?: (clientId: string, ack: HarnessDispatchAck) => void;
  onCanvasOnlineChange?: (isOnline: boolean) => void;
}

interface HarnessConnEntry {
  ws: WebSocket;
  status: HarnessConnectionStatus;
}

function isHarnessMode(value: unknown): value is HarnessClientMode {
  return value === 'web' || value === 'desktop' || value === 'other';
}

function normalizeSession(raw: unknown): HarnessSessionSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.sessionId !== 'string' || !obj.sessionId) return null;
  if (typeof obj.cwd !== 'string' || !obj.cwd) return null;
  return {
    sessionId: obj.sessionId,
    title: typeof obj.title === 'string' ? obj.title : undefined,
    cwd: obj.cwd,
    busy: Boolean(obj.busy),
    lastActiveAt: typeof obj.lastActiveAt === 'number' ? obj.lastActiveAt : 0,
  };
}

function normalizeSessions(raw: unknown): HarnessSessionSummary[] {
  if (!Array.isArray(raw)) return [];
  const result: HarnessSessionSummary[] = [];
  for (const item of raw) {
    const normalized = normalizeSession(item);
    if (normalized) result.push(normalized);
  }
  return result;
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly harnessWss: WebSocketServer;
  private readonly canvasClients = new Set<WebSocket>();
  private readonly harnessSockets = new Set<WebSocket>();
  private readonly harnessClients = new Map<string, HarnessConnEntry>();

  constructor(
    private readonly getSecurityConfig: () => {
      allowedHosts: Set<string>;
      canvasOrigin: string;
      token: string;
    },
    private readonly getInitState: () => unknown,
    private readonly harnessOptions?: WsHubHarnessOptions,
  ) {
    this.wss = new WebSocketServer({
      noServer: true,
      // RFC 6455: echo ONLY 'pinsight-v1', NEVER echo 'token.<token>'
      handleProtocols: (protocols) => (protocols.has('pinsight-v1') ? 'pinsight-v1' : false),
    });

    this.harnessWss = new WebSocketServer({
      noServer: true,
    });

    this.wss.on('connection', (ws) => {
      const wasOnline = this.isCanvasOnline;
      this.canvasClients.add(ws);
      const initMsg: ServerWsMessage = {
        type: 'state:init',
        payload: this.getInitState(),
      };
      ws.send(JSON.stringify(initMsg));

      if (!wasOnline && this.isCanvasOnline) {
        this.pushWorkspaceState();
        this.harnessOptions?.onCanvasOnlineChange?.(true);
      }

      const handleDisconnect = () => {
        if (!this.canvasClients.delete(ws)) return;
        if (!this.isCanvasOnline) {
          this.pushWorkspaceState();
          this.harnessOptions?.onCanvasOnlineChange?.(false);
        }
      };

      ws.on('close', handleDisconnect);
      ws.on('error', handleDisconnect);
    });

    this.harnessWss.on('connection', (ws) => {
      this.harnessSockets.add(ws);
      let registeredClientId: string | null = null;

      ws.on('message', (data) => {
        let parsed: unknown;
        try {
          const text = typeof data === 'string' ? data : data.toString('utf8');
          parsed = JSON.parse(text);
        } catch {
          return;
        }
        if (!parsed || typeof parsed !== 'object') return;
        const msg = parsed as Record<string, unknown>;

        if (msg.type === 'harness:hello') {
          if (
            typeof msg.clientId !== 'string' ||
            !msg.clientId ||
            msg.harness !== 'dsh' ||
            !isHarnessMode(msg.mode)
          ) {
            return;
          }

          if (registeredClientId && registeredClientId !== msg.clientId) {
            const prev = this.harnessClients.get(registeredClientId);
            if (prev?.ws === ws) {
              this.harnessClients.delete(registeredClientId);
            }
          }

          const existing = this.harnessClients.get(msg.clientId);
          if (existing && existing.ws !== ws) {
            existing.ws.close(HARNESS_WS_CLOSE_SUPERSEDED, 'Superseded');
          }

          const status: HarnessConnectionStatus = {
            clientId: msg.clientId,
            harness: 'dsh',
            mode: msg.mode,
            dispatchable: Boolean(msg.dispatchable),
            canCreateSession: Boolean(msg.canCreateSession),
            activeSession: normalizeSession(msg.activeSession) ?? undefined,
            sessions: normalizeSessions(msg.sessions),
          };
          this.harnessClients.set(msg.clientId, { ws, status });
          registeredClientId = msg.clientId;

          this.sendWorkspaceStateToSocket(ws);
          this.broadcast({ type: 'harness:status', payload: this.getHarnessStatus() });
          return;
        }

        if (msg.type === 'harness:state') {
          const cid =
            registeredClientId ?? (typeof msg.clientId === 'string' ? msg.clientId : null);
          if (!cid) return;
          const entry = this.harnessClients.get(cid);
          if (!entry || entry.ws !== ws) return;

          entry.status = {
            ...entry.status,
            dispatchable: Boolean(msg.dispatchable),
            canCreateSession: Boolean(msg.canCreateSession),
            activeSession: normalizeSession(msg.activeSession) ?? undefined,
            sessions: normalizeSessions(msg.sessions),
          };
          this.broadcast({ type: 'harness:status', payload: this.getHarnessStatus() });
          return;
        }

        if (msg.type === 'harness:dispatch-ack') {
          if (!registeredClientId) return;
          if (typeof msg.requestId !== 'string' || !msg.requestId) return;
          if (typeof msg.ok !== 'boolean') return;

          this.harnessOptions?.onDispatchAck?.(registeredClientId, {
            requestId: msg.requestId,
            ok: msg.ok,
            sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
            queued: typeof msg.queued === 'boolean' ? msg.queued : undefined,
            deduplicated: typeof msg.deduplicated === 'boolean' ? msg.deduplicated : undefined,
            error: typeof msg.error === 'string' ? msg.error : undefined,
          });
        }
      });

      const handleDisconnect = () => {
        this.harnessSockets.delete(ws);
        if (!registeredClientId) return;
        const current = this.harnessClients.get(registeredClientId);
        if (current && current.ws === ws) {
          this.harnessClients.delete(registeredClientId);
          this.broadcast({ type: 'harness:status', payload: this.getHarnessStatus() });
        }
      };

      ws.on('close', handleDisconnect);
      ws.on('error', handleDisconnect);
    });
  }

  get isCanvasOnline(): boolean {
    return this.canvasClients.size > 0;
  }

  getHarnessStatus(): HarnessBridgeStatus {
    const connections = Array.from(this.harnessClients.values()).map((entry) => entry.status);
    return {
      connected: connections.some((c) => c.dispatchable),
      connections,
    };
  }

  private sendWorkspaceStateToSocket(ws: WebSocket): void {
    if (!this.harnessOptions?.getWorkspaceState) return;
    if (ws.readyState !== WebSocket.OPEN) return;
    const msg: HarnessWorkspaceStateMessage = {
      type: 'harness:workspace-state',
      ...this.harnessOptions.getWorkspaceState(),
    };
    ws.send(JSON.stringify(msg));
  }

  pushWorkspaceState(): void {
    if (!this.harnessOptions?.getWorkspaceState) return;
    const msg: HarnessWorkspaceStateMessage = {
      type: 'harness:workspace-state',
      ...this.harnessOptions.getWorkspaceState(),
    };
    const payload = JSON.stringify(msg);
    for (const entry of this.harnessClients.values()) {
      if (entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(payload);
      }
    }
  }

  sendHarnessDispatch(
    clientId: string,
    msg: Extract<HarnessWsMessage, { type: 'harness:dispatch' }>,
  ): boolean {
    const entry = this.harnessClients.get(clientId);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) return false;
    entry.ws.send(JSON.stringify(msg));
    return true;
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname !== '/ws' && pathname !== '/ws/harness') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const { allowedHosts, canvasOrigin, token } = this.getSecurityConfig();

    if (!isHostAllowed(req.headers.host, allowedHosts)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname === '/ws') {
      if (!isOriginAllowedForWs(req.headers.origin, canvasOrigin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      if (!verifyWsSubprotocols(req.headers['sec-websocket-protocol'], token)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit('connection', ws, req);
      });
      return;
    }

    // /ws/harness: strictly forbid any Origin header + require Bearer token
    if (!isOriginAbsent(req.headers.origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!verifyBearerHeader(req.headers.authorization, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    this.harnessWss.handleUpgrade(req, socket, head, (ws) => {
      this.harnessWss.emit('connection', ws, req);
    });
  }

  broadcast(message: ServerWsMessage): void {
    const payload = JSON.stringify(message);
    for (const client of this.canvasClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  async close(): Promise<void> {
    for (const client of this.canvasClients) {
      client.close(1001, 'Server shutting down');
    }
    this.canvasClients.clear();
    for (const ws of this.harnessSockets) {
      ws.close(1001, 'Server shutting down');
    }
    this.harnessSockets.clear();
    this.harnessClients.clear();
    await Promise.all([
      new Promise<void>((resolve) => {
        this.wss.close(() => resolve());
      }),
      new Promise<void>((resolve) => {
        this.harnessWss.close(() => resolve());
      }),
    ]);
  }
}
