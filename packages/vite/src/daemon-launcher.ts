import { type ChildProcess, fork } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  type IpcParentToServerMessage,
  type IpcServerToParentMessage,
  probeCanvasHealth,
  readRuntimeInfo,
} from '@pinsight/shared';
import type { ResolvedConfig, ViteDevServer } from 'vite';
import { runViteCompileCheck } from './error-relay.js';

export interface LaunchedCanvasInfo {
  port: number;
  token: string;
  canvasOrigin: string;
  canvasUrl: string;
  reused: boolean;
  child?: ChildProcess;
}

function normalizeHttpsCert(
  httpsConfig: ResolvedConfig['server']['https'],
): { key: string; cert: string } | undefined {
  if (!httpsConfig || typeof httpsConfig !== 'object') return undefined;
  const rawKey = httpsConfig.key;
  const rawCert = httpsConfig.cert;
  if (!rawKey || !rawCert) return undefined;

  const toText = (val: unknown): string | undefined => {
    if (typeof val === 'string') {
      return val.includes('-----BEGIN') ? val : fs.existsSync(val) ? fs.readFileSync(val, 'utf8') : val;
    }
    if (Buffer.isBuffer(val)) return val.toString('utf8');
    return undefined;
  };

  const key = toText(rawKey);
  const cert = toText(rawCert);
  if (!key || !cert) return undefined;
  return { key, cert };
}

function resolveServerBinPath(): string {
  if (typeof import.meta.resolve === 'function') {
    try {
      return fileURLToPath(import.meta.resolve('@pinsight/server/bin'));
    } catch {
      // fallback to createRequire
    }
  }
  const req = createRequire(import.meta.url);
  return req.resolve('@pinsight/server/bin');
}

export async function ensureCanvasServerRunning(options: {
  server: ViteDevServer;
  workspaceRoot: string;
  viteOrigin: string;
  port?: number;
  httpsConfig?: ResolvedConfig['server']['https'];
}): Promise<LaunchedCanvasInfo> {
  const { server, workspaceRoot, viteOrigin, port, httpsConfig } = options;
  const realRoot = fs.realpathSync(workspaceRoot);
  const expectedProtocol = new URL(viteOrigin).protocol;

  // 1. Try reusing an existing alive server for this workspace (Vite config hot-restart safe)
  const existing = await readRuntimeInfo(realRoot);
  if (existing && existing.workspaceRoot === realRoot) {
    const existingProtocol = new URL(existing.canvasOrigin).protocol;
    if (existingProtocol === expectedProtocol) {
      const health = await probeCanvasHealth(existing);
      if (health) {
        if (existing.viteOrigin !== viteOrigin) {
          await fetch(`${existing.canvasOrigin}/api/v1/internal/register-vite`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${existing.token}`,
            },
            body: JSON.stringify({ viteOrigin }),
          }).catch(() => undefined);
        }
        return {
          port: existing.port,
          token: existing.token,
          canvasOrigin: existing.canvasOrigin,
          canvasUrl: existing.canvasUrl,
          reused: true,
        };
      }
    }
  }

  // 2. Fork a new canvas server child process with clean execArgv (avoids --inspect/loader inheritance)
  const binPath = resolveServerBinPath();
  const child = fork(binPath, [], {
    execArgv: [],
    env: {
      ...process.env,
      PINSIGHT_PARENT_PID: String(process.pid),
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  const httpsPayload = normalizeHttpsCert(httpsConfig);

  return await new Promise<LaunchedCanvasInfo>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('Timed out waiting for @pinsight/server to start'));
    }, 10000);

    const onExit = (code: number | null) => {
      clearTimeout(timeout);
      reject(new Error(`@pinsight/server exited prematurely with code ${code}`));
    };
    child.once('exit', onExit);

    child.on('message', async (msg: IpcServerToParentMessage) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ready') {
        clearTimeout(timeout);
        child.off('exit', onExit);
        resolve({
          port: msg.port,
          token: msg.token,
          canvasOrigin: msg.canvasOrigin,
          canvasUrl: msg.canvasUrl,
          reused: false,
          child,
        });
      } else if (msg.type === 'error') {
        clearTimeout(timeout);
        child.off('exit', onExit);
        reject(new Error(msg.message));
      } else if (msg.type === 'compile-check-request') {
        const result = msg.nodeId
          ? await runViteCompileCheck(server, realRoot, msg.nodeId)
          : { ok: true, errors: [] };
        const reply: IpcParentToServerMessage = {
          type: 'compile-check-result',
          requestId: msg.requestId,
          ok: result.ok,
          errors: result.errors,
        };
        if (child.connected) {
          child.send(reply);
        }
      }
    });

    const initMsg: IpcParentToServerMessage = {
      type: 'init',
      workspaceRoot: realRoot,
      viteOrigin,
      port: port ?? 4310,
      https: httpsPayload,
    };
    child.send(initMsg);
  });
}
