import crypto from 'node:crypto';
import {
  type IpcParentToServerMessage,
  type IpcServerToParentMessage,
  isProcessAlive,
} from '@pinsight/shared';
import { type CanvasServerHandle, type CompileCheckResult, startCanvasServer } from './server.js';

let handle: CanvasServerHandle | null = null;
let parentTimer: NodeJS.Timeout | null = null;

const pendingCompileChecks = new Map<
  string,
  {
    resolve: (value: CompileCheckResult | null) => void;
    timer: NodeJS.Timeout;
  }
>();

function sendIpc(msg: IpcServerToParentMessage): void {
  if (typeof process.send === 'function' && process.connected) {
    process.send(msg);
  }
}

function requestCompileCheckViaIpc(nodeId?: string): Promise<CompileCheckResult | null> {
  if (typeof process.send !== 'function' || !process.connected) {
    return Promise.resolve(null);
  }
  const requestId = crypto.randomBytes(6).toString('hex');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingCompileChecks.delete(requestId);
      resolve(null);
    }, 5000);
    pendingCompileChecks.set(requestId, { resolve, timer });
    sendIpc({ type: 'compile-check-request', requestId, nodeId });
  });
}

async function shutdown(exitCode = 0): Promise<void> {
  if (parentTimer) {
    clearInterval(parentTimer);
    parentTimer = null;
  }
  for (const pending of pendingCompileChecks.values()) {
    clearTimeout(pending.timer);
    pending.resolve(null);
  }
  pendingCompileChecks.clear();
  if (handle) {
    const h = handle;
    handle = null;
    await h.close().catch(() => undefined);
  }
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

const parentPid = process.env.PINSIGHT_PARENT_PID ? Number(process.env.PINSIGHT_PARENT_PID) : null;

if (typeof process.send === 'function') {
  process.on('disconnect', () => {
    void shutdown(0);
  });

  if (parentPid && Number.isInteger(parentPid) && parentPid > 0) {
    parentTimer = setInterval(() => {
      if (!isProcessAlive(parentPid)) {
        void shutdown(0);
      }
    }, 3000);
    parentTimer.unref();
  }

  process.on('message', async (raw: IpcParentToServerMessage) => {
    if (!raw || typeof raw !== 'object') return;
    if (raw.type === 'init') {
      try {
        handle = await startCanvasServer({
          workspaceRoot: raw.workspaceRoot,
          viteOrigin: raw.viteOrigin,
          port: raw.port,
          https: raw.https,
          compileCheck: requestCompileCheckViaIpc,
        });
        sendIpc({
          type: 'ready',
          port: handle.port,
          token: handle.token,
          canvasOrigin: handle.canvasOrigin,
          canvasUrl: handle.canvasUrl,
        });
      } catch (err: unknown) {
        sendIpc({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
        void shutdown(1);
      }
    } else if (raw.type === 'register-vite' && handle) {
      await handle.updateViteOrigin(raw.viteOrigin);
    } else if (raw.type === 'compile-check-result') {
      const pending = pendingCompileChecks.get(raw.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingCompileChecks.delete(raw.requestId);
        pending.resolve({ ok: raw.ok, errors: raw.errors });
      }
    }
  });
} else {
  // Direct standalone invocation
  const workspaceRoot = process.env.DSH_WORKSPACE_ROOT ?? process.cwd();
  const viteOrigin = process.env.DSH_VITE_ORIGIN ?? 'http://localhost:5173';
  const port = process.env.DSH_PORT ? Number(process.env.DSH_PORT) : 4310;
  startCanvasServer({ workspaceRoot, viteOrigin, port })
    .then((started) => {
      handle = started;
      console.log(`pinsight canvas server listening at ${started.canvasUrl}`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
