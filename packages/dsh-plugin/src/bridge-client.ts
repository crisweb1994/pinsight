import fs from 'node:fs';
import {
  HARNESS_WS_CLOSE_SUPERSEDED,
  type HarnessClientMode,
  type HarnessSessionSummary,
  type HarnessWorkspaceStateMessage,
  type HarnessWsMessage,
  type RuntimeInfo,
  getGlobalDir,
  probeCanvasHealth,
  readInstancesRegistry,
  readRuntimeInfo,
} from '@pinsight/shared';
import { WebSocket } from 'ws';
import { canonicalizePath } from './path-routing.js';

export type HarnessDispatchMessage = Extract<HarnessWsMessage, { type: 'harness:dispatch' }>;

export interface DispatchOutcome {
  ok: boolean;
  sessionId?: string;
  queued?: boolean;
  deduplicated?: boolean;
  error?: string;
}

export interface WorkspaceHarnessState {
  dispatchable: boolean;
  canCreateSession: boolean;
  activeSession?: HarnessSessionSummary;
  sessions: HarnessSessionSummary[];
}

export interface WorkspaceStateSnapshot {
  workspaceRoot: string;
  canvasUrl: string;
  viteOrigin: string;
  openPinCount: number;
  fixedPinCount: number;
  isCanvasOnline: boolean;
  updatedAt: number;
}

export interface PinsightBridgeClientOptions {
  clientId: string;
  mode: HarnessClientMode;
  defaultWorkspace?: string;
  overrideHome?: string;
  pollIntervalMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  dedupTtlMs?: number;
  getWorkspaceHarnessState: (workspaceRoot: string) => Promise<WorkspaceHarnessState>;
  onDispatch: (msg: HarnessDispatchMessage) => Promise<DispatchOutcome>;
  onWorkspaceStatePush?: (state: WorkspaceStateSnapshot) => void;
  onLogWarn?: (message: string) => void;
}

interface WorkspaceConnection {
  workspaceRoot: string;
  info: RuntimeInfo;
  ws: WebSocket | null;
  superseded: boolean;
  reconnectAttempts: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
}

interface DedupEntry {
  createdAt: number;
  promise: Promise<DispatchOutcome>;
  settled?: DispatchOutcome;
}

function toHarnessWsUrl(canvasOrigin: string): string {
  const url = new URL(canvasOrigin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/ws/harness';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export class PinsightBridgeClient {
  private readonly connections = new Map<string, WorkspaceConnection>();
  private readonly workspaceStates = new Map<string, WorkspaceStateSnapshot>();
  private readonly dispatchDedup = new Map<string, DedupEntry>();

  private running = false;
  private syncing = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private fsWatcher: fs.FSWatcher | null = null;
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  private agentsAvailable = false;
  private agentsCanCreateSession = false;

  private readonly pollIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly dedupTtlMs: number;

  constructor(private readonly options: PinsightBridgeClientOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 2000;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 2000;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 15_000;
    this.dedupTtlMs = options.dedupTtlMs ?? 5 * 60 * 1000;
  }

  get clientId(): string {
    return this.options.clientId;
  }

  getWorkspaceStates(): WorkspaceStateSnapshot[] {
    return Array.from(this.workspaceStates.values());
  }

  getConnectedWorkspaces(): string[] {
    const out: string[] = [];
    for (const [root, conn] of this.connections.entries()) {
      if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
        out.push(root);
      }
    }
    return out;
  }

  setAgentsAvailable(dispatchable: boolean, canCreateSession: boolean): void {
    this.agentsAvailable = dispatchable;
    this.agentsCanCreateSession = canCreateSession;
    void this.refreshAllHarnessStates();
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    await this.syncNow();
    this.setupGlobalDirWatcher();

    this.pollTimer = setInterval(() => {
      if (!this.running) return;
      if (!this.fsWatcher) this.setupGlobalDirWatcher();
      void this.syncNow();
    }, this.pollIntervalMs);
    this.pollTimer.unref?.();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    if (this.fsWatcher) {
      this.fsWatcher.close();
      this.fsWatcher = null;
    }

    for (const conn of this.connections.values()) {
      if (conn.reconnectTimer) {
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      if (conn.ws) {
        conn.ws.removeAllListeners();
        try {
          conn.ws.close(1000, 'Plugin stopping');
        } catch {
          // ignore
        }
        conn.ws = null;
      }
    }
    this.connections.clear();
    this.workspaceStates.clear();
    this.dispatchDedup.clear();
  }

  private setupGlobalDirWatcher(): void {
    if (this.fsWatcher) return;
    const globalDir = getGlobalDir(this.options.overrideHome);
    if (!fs.existsSync(globalDir)) return;
    try {
      this.fsWatcher = fs.watch(globalDir, (_eventType, filename) => {
        if (filename && filename !== 'instances.json') return;
        if (this.watchDebounceTimer) clearTimeout(this.watchDebounceTimer);
        this.watchDebounceTimer = setTimeout(() => {
          this.watchDebounceTimer = null;
          if (this.running) void this.syncNow();
        }, 120);
        this.watchDebounceTimer.unref?.();
      });
      this.fsWatcher.on('error', () => {
        this.fsWatcher?.close();
        this.fsWatcher = null;
      });
    } catch {
      this.fsWatcher = null;
    }
  }

  async syncNow(): Promise<void> {
    if (!this.running || this.syncing) return;
    this.syncing = true;
    try {
      const discovered = new Map<string, RuntimeInfo>();
      const registry = await readInstancesRegistry(this.options.overrideHome);
      for (const info of Object.values(registry)) {
        const canonRoot = await canonicalizePath(info.workspaceRoot);
        discovered.set(canonRoot, { ...info, workspaceRoot: canonRoot });
      }

      if (this.options.defaultWorkspace) {
        const canonDefault = await canonicalizePath(this.options.defaultWorkspace);
        const info = await readRuntimeInfo(canonDefault);
        if (info) {
          discovered.set(canonDefault, { ...info, workspaceRoot: canonDefault });
        }
      }

      // Close connections for workspaces no longer in registry
      for (const [root, conn] of this.connections.entries()) {
        if (!discovered.has(root)) {
          this.teardownConnection(conn);
          this.connections.delete(root);
          this.workspaceStates.delete(root);
        }
      }

      // Probe & connect/update each discovered workspace
      for (const [root, info] of discovered.entries()) {
        if (!this.running) break;
        const existing = this.connections.get(root);
        const sameTarget =
          existing &&
          existing.info.canvasOrigin === info.canvasOrigin &&
          existing.info.token === info.token &&
          existing.info.pid === info.pid;

        if (sameTarget) {
          if (
            !existing.superseded &&
            !existing.ws &&
            !existing.reconnectTimer
          ) {
            const health = await probeCanvasHealth(info, 800);
            if (health && this.running) {
              this.connectWorkspace(existing);
            }
          }
          continue;
        }

        const health = await probeCanvasHealth(info, 800);
        if (!health || !this.running) {
          if (existing) {
            this.teardownConnection(existing);
            this.connections.delete(root);
            this.workspaceStates.delete(root);
          }
          continue;
        }

        // New workspace or restarted server (new port / token / pid)
        if (existing) {
          this.teardownConnection(existing);
        }

        const nextConn: WorkspaceConnection = {
          workspaceRoot: root,
          info,
          ws: null,
          superseded: false,
          reconnectAttempts: 0,
          reconnectTimer: null,
        };
        this.connections.set(root, nextConn);
        this.connectWorkspace(nextConn);
      }
    } finally {
      this.syncing = false;
    }
  }

  private teardownConnection(conn: WorkspaceConnection): void {
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }
    if (conn.ws) {
      const ws = conn.ws;
      conn.ws = null;
      ws.removeAllListeners();
      try {
        ws.close(1000, 'Reconnecting or removed');
      } catch {
        // ignore
      }
    }
  }

  private connectWorkspace(conn: WorkspaceConnection): void {
    if (!this.running || conn.superseded) return;
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer);
      conn.reconnectTimer = null;
    }

    const wsUrl = toHarnessWsUrl(conn.info.canvasOrigin);
    // CRITICAL security invariant: NO Origin header on /ws/harness
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${conn.info.token}`,
      },
    });
    conn.ws = ws;

    ws.on('open', async () => {
      if (!this.running || conn.ws !== ws) return;
      conn.reconnectAttempts = 0;
      try {
        const state = await this.computeHarnessState(conn.workspaceRoot);
        if (!this.running || conn.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
        const hello: HarnessWsMessage = {
          type: 'harness:hello',
          clientId: this.options.clientId,
          harness: 'dsh',
          mode: this.options.mode,
          dispatchable: state.dispatchable,
          canCreateSession: state.canCreateSession,
          activeSession: state.activeSession,
          sessions: state.sessions,
        };
        ws.send(JSON.stringify(hello));
      } catch (err) {
        this.options.onLogWarn?.(
          `[pinsight] failed to send harness:hello for ${conn.workspaceRoot}: ${String(err)}`,
        );
      }
    });

    ws.on('message', (raw) => {
      if (!this.running || conn.ws !== ws) return;
      let parsed: unknown;
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const msg = parsed as HarnessWsMessage;

      if (msg.type === 'harness:workspace-state') {
        this.handleWorkspaceState(msg);
        return;
      }

      if (msg.type === 'harness:dispatch') {
        void this.handleDispatch(ws, msg);
      }
    });

    ws.on('close', (code) => {
      if (conn.ws === ws) {
        conn.ws = null;
      }
      if (!this.running) return;
      if (this.connections.get(conn.workspaceRoot) !== conn) return;

      if (code === HARNESS_WS_CLOSE_SUPERSEDED) {
        // Never reconnect when superseded by a newer connection with the same clientId
        conn.superseded = true;
        return;
      }

      this.scheduleReconnect(conn);
    });

    ws.on('error', () => {
      // 'close' event always follows 'error' and triggers backoff reconnect
    });
  }

  private scheduleReconnect(conn: WorkspaceConnection): void {
    if (!this.running || conn.superseded || conn.reconnectTimer) return;
    const delay = Math.min(
      this.reconnectBaseMs * 2 ** Math.min(conn.reconnectAttempts, 4),
      this.reconnectMaxMs,
    );
    conn.reconnectAttempts += 1;

    conn.reconnectTimer = setTimeout(async () => {
      conn.reconnectTimer = null;
      if (!this.running || conn.superseded) return;
      if (this.connections.get(conn.workspaceRoot) !== conn) return;

      // Re-read latest runtime info so server restarts (new port/token) are picked up seamlessly
      const latest = await readRuntimeInfo(conn.workspaceRoot);
      if (latest) {
        conn.info = { ...latest, workspaceRoot: conn.workspaceRoot };
      }
      const health = await probeCanvasHealth(conn.info, 800);
      if (!health || !this.running) {
        this.scheduleReconnect(conn);
        return;
      }
      this.connectWorkspace(conn);
    }, delay);
    conn.reconnectTimer.unref?.();
  }

  private handleWorkspaceState(msg: HarnessWorkspaceStateMessage): void {
    const snapshot: WorkspaceStateSnapshot = {
      workspaceRoot: msg.workspaceRoot,
      canvasUrl: msg.canvasUrl,
      viteOrigin: msg.viteOrigin,
      openPinCount: msg.openPinCount,
      fixedPinCount: msg.fixedPinCount,
      isCanvasOnline: msg.isCanvasOnline,
      updatedAt: Date.now(),
    };
    this.workspaceStates.set(msg.workspaceRoot, snapshot);
    this.options.onWorkspaceStatePush?.(snapshot);
  }

  private pruneDedupCache(): void {
    const now = Date.now();
    for (const [reqId, entry] of this.dispatchDedup.entries()) {
      if (entry.settled && now - entry.createdAt > this.dedupTtlMs) {
        this.dispatchDedup.delete(reqId);
      }
    }
  }

  private async handleDispatch(ws: WebSocket, msg: HarnessDispatchMessage): Promise<void> {
    this.pruneDedupCache();

    let outcome: DispatchOutcome;
    const existing = this.dispatchDedup.get(msg.requestId);
    if (existing) {
      const prior = existing.settled ?? (await existing.promise);
      outcome = { ...prior, deduplicated: true };
    } else {
      const promise = Promise.resolve()
        .then(() => this.options.onDispatch(msg))
        .catch((err): DispatchOutcome => ({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      const entry: DedupEntry = { createdAt: Date.now(), promise };
      this.dispatchDedup.set(msg.requestId, entry);
      outcome = await promise;
      entry.settled = outcome;
    }

    if (ws.readyState === WebSocket.OPEN) {
      const ack: HarnessWsMessage = {
        type: 'harness:dispatch-ack',
        requestId: msg.requestId,
        ok: outcome.ok,
        sessionId: outcome.sessionId,
        queued: outcome.queued,
        deduplicated: outcome.deduplicated,
        error: outcome.error,
      };
      ws.send(JSON.stringify(ack));
    }
  }

  private async computeHarnessState(workspaceRoot: string): Promise<WorkspaceHarnessState> {
    const state = await this.options.getWorkspaceHarnessState(workspaceRoot);
    return {
      ...state,
      dispatchable: this.agentsAvailable && state.dispatchable,
      canCreateSession: this.agentsAvailable && this.agentsCanCreateSession && state.canCreateSession,
    };
  }

  async refreshAllHarnessStates(): Promise<void> {
    if (!this.running) return;
    await Promise.all(
      Array.from(this.connections.values()).map(async (conn) => {
        if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
        try {
          const state = await this.computeHarnessState(conn.workspaceRoot);
          if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) return;
          const msg: HarnessWsMessage = {
            type: 'harness:state',
            clientId: this.options.clientId,
            dispatchable: state.dispatchable,
            canCreateSession: state.canCreateSession,
            activeSession: state.activeSession,
            sessions: state.sessions,
          };
          conn.ws.send(JSON.stringify(msg));
        } catch {
          // ignore transient state refresh errors
        }
      }),
    );
  }
}
