import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJson, pathExists } from './paths.js';
import { type RuntimeInfo, RuntimeInfoSchema } from './schemas.js';

export const RUNTIME_RELATIVE_PATH = path.join('.pinsight', '.runtime.json');

export function getGlobalDir(overrideHome?: string): string {
  const base = overrideHome ?? process.env.PINSIGHT_HOME ?? os.homedir();
  return path.join(base, '.pinsight');
}

export function getInstancesFilePath(overrideHome?: string): string {
  return path.join(getGlobalDir(overrideHome), 'instances.json');
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options?: { staleMs?: number; maxRetries?: number; retryDelayMs?: number },
): Promise<T> {
  const staleMs = options?.staleMs ?? 5000;
  const maxRetries = options?.maxRetries ?? 40;
  const retryDelayMs = options?.retryDelayMs ?? 50;

  await fs.mkdir(path.dirname(lockPath), { recursive: true });

  let acquired = false;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, ts: Date.now() }), 'utf8');
      await handle.close();
      acquired = true;
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') throw err;

      // Check stale lock
      try {
        const raw = await fs.readFile(lockPath, 'utf8');
        const parsed = JSON.parse(raw) as { pid?: number; ts?: number };
        const age = Date.now() - (parsed.ts ?? 0);
        const ownerDead = parsed.pid !== undefined && !isProcessAlive(parsed.pid);
        if (ownerDead || age > staleMs) {
          await fs.unlink(lockPath).catch(() => undefined);
          continue;
        }
      } catch {
        try {
          const stat = await fs.stat(lockPath);
          if (Date.now() - stat.mtimeMs > staleMs) {
            await fs.unlink(lockPath).catch(() => undefined);
            continue;
          }
        } catch {
          continue;
        }
      }

      await sleep(Math.min(retryDelayMs * (attempt + 1), 250));
    }
  }

  if (!acquired) {
    throw new Error(`Failed to acquire lock: ${lockPath}`);
  }

  try {
    return await fn();
  } finally {
    await fs.unlink(lockPath).catch(() => undefined);
  }
}

export async function readRuntimeInfo(workspaceRoot: string): Promise<RuntimeInfo | null> {
  const runtimePath = path.join(workspaceRoot, RUNTIME_RELATIVE_PATH);
  if (!(await pathExists(runtimePath))) return null;
  try {
    const raw = await fs.readFile(runtimePath, 'utf8');
    const parsed = RuntimeInfoSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeRuntimeInfo(
  workspaceRoot: string,
  info: RuntimeInfo,
): Promise<void> {
  const runtimePath = path.join(workspaceRoot, RUNTIME_RELATIVE_PATH);
  await atomicWriteJson(runtimePath, info, { mode: 0o600 });
}

export async function cleanupRuntimeInfo(
  workspaceRoot: string,
  expectedPid: number,
  expectedToken: string,
): Promise<boolean> {
  const runtimePath = path.join(workspaceRoot, RUNTIME_RELATIVE_PATH);
  const current = await readRuntimeInfo(workspaceRoot);
  if (!current) return false;
  if (current.pid !== expectedPid || current.token !== expectedToken) {
    return false;
  }
  await fs.unlink(runtimePath).catch(() => undefined);
  return true;
}

export async function readInstancesRegistry(
  overrideHome?: string,
): Promise<Record<string, RuntimeInfo>> {
  const filePath = getInstancesFilePath(overrideHome);
  if (!(await pathExists(filePath))) return {};
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const valid: Record<string, RuntimeInfo> = {};
    for (const [key, value] of Object.entries(obj)) {
      const parsed = RuntimeInfoSchema.safeParse(value);
      if (parsed.success) {
        valid[key] = parsed.data;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

export async function upsertInstanceRegistry(
  info: RuntimeInfo,
  overrideHome?: string,
): Promise<void> {
  const filePath = getInstancesFilePath(overrideHome);
  const lockPath = path.join(path.dirname(filePath), 'instances.lock');
  await withFileLock(lockPath, async () => {
    const current = await readInstancesRegistry(overrideHome);
    current[info.workspaceRoot] = info;
    await atomicWriteJson(filePath, current, { mode: 0o600 });
  });
}

export async function removeInstanceRegistry(
  workspaceRoot: string,
  expectedPid: number,
  expectedToken: string,
  overrideHome?: string,
): Promise<boolean> {
  const filePath = getInstancesFilePath(overrideHome);
  const lockPath = path.join(path.dirname(filePath), 'instances.lock');
  let removed = false;
  await withFileLock(lockPath, async () => {
    const current = await readInstancesRegistry(overrideHome);
    const existing = current[workspaceRoot];
    if (existing && existing.pid === expectedPid && existing.token === expectedToken) {
      delete current[workspaceRoot];
      await atomicWriteJson(filePath, current, { mode: 0o600 });
      removed = true;
    }
  });
  return removed;
}

export interface HealthProbeResult {
  ok: boolean;
  pid?: number;
  workspaceRoot?: string;
  viteOrigin?: string;
  isCanvasOnline?: boolean;
}

export async function probeCanvasHealth(
  info: RuntimeInfo,
  timeoutMs = 1000,
): Promise<HealthProbeResult | null> {
  if (!isProcessAlive(info.pid)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${info.canvasOrigin}/api/v1/health`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${info.token}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as HealthProbeResult;
    if (!data.ok) return null;
    if (data.workspaceRoot && data.workspaceRoot !== info.workspaceRoot) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export type DiscoveryResult =
  | { status: 'found'; instance: RuntimeInfo; health: HealthProbeResult }
  | { status: 'ambiguous'; candidates: RuntimeInfo[] }
  | { status: 'not_found'; reason: string };

export interface DiscoverOptions {
  workspace?: string;
  cwd?: string;
  overrideHome?: string;
  /** Default true. Pass false when session cwd is known to prevent cross-project global fallback. */
  allowGlobalFallback?: boolean;
  probe?: (info: RuntimeInfo) => Promise<HealthProbeResult | null>;
}

export async function discoverActiveInstance(
  options: DiscoverOptions = {},
): Promise<DiscoveryResult> {
  const probe = options.probe ?? probeCanvasHealth;
  const explicitRoot = options.workspace ?? process.env.PINSIGHT_ROOT;

  // Level 1: Explicit workspace
  if (explicitRoot) {
    let realExplicit = path.resolve(explicitRoot);
    try {
      realExplicit = await fs.realpath(realExplicit);
    } catch {
      // keep resolved path
    }
    const info = await readRuntimeInfo(realExplicit);
    if (info) {
      const health = await probe(info);
      if (health) return { status: 'found', instance: info, health };
    }
    return {
      status: 'not_found',
      reason: `No running pinsight canvas server found for workspace: ${realExplicit}`,
    };
  }

  // Level 2: Walk upward from cwd
  let currentDir = path.resolve(options.cwd ?? process.cwd());
  try {
    currentDir = await fs.realpath(currentDir);
  } catch {
    // keep resolved
  }

  let dir = currentDir;
  while (true) {
    const info = await readRuntimeInfo(dir);
    if (info) {
      const health = await probe(info);
      if (health) return { status: 'found', instance: info, health };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  // Level 3 & 4: Check global instances.json & prune zombies
  const registry = await readInstancesRegistry(options.overrideHome);
  const alive: Array<{ info: RuntimeInfo; health: HealthProbeResult }> = [];
  const staleKeys: string[] = [];

  for (const [key, info] of Object.entries(registry)) {
    const health = await probe(info);
    if (health) {
      alive.push({ info, health });
    } else {
      staleKeys.push(key);
    }
  }

  if (staleKeys.length > 0) {
    const filePath = getInstancesFilePath(options.overrideHome);
    const lockPath = path.join(path.dirname(filePath), 'instances.lock');
    await withFileLock(lockPath, async () => {
      const latest = await readInstancesRegistry(options.overrideHome);
      for (const key of staleKeys) {
        if (latest[key] && latest[key].token === registry[key]?.token) {
          delete latest[key];
        }
      }
      await atomicWriteJson(filePath, latest, { mode: 0o600 });
    }).catch(() => undefined);
  }

  // Level 3: Descendant match (Monorepo root -> apps/web)
  const prefix = currentDir.endsWith(path.sep) ? currentDir : `${currentDir}${path.sep}`;
  const descendants = alive.filter(({ info }) => info.workspaceRoot.startsWith(prefix));
  if (descendants.length === 1) {
    return {
      status: 'found',
      instance: descendants[0].info,
      health: descendants[0].health,
    };
  }
  if (descendants.length > 1) {
    return {
      status: 'ambiguous',
      candidates: descendants.map((d) => d.info),
    };
  }

  // Level 4: Global single instance or disambiguation (skipped when allowGlobalFallback === false)
  if (options.allowGlobalFallback !== false) {
    if (alive.length === 1) {
      return {
        status: 'found',
        instance: alive[0].info,
        health: alive[0].health,
      };
    }
    if (alive.length > 1) {
      return {
        status: 'ambiguous',
        candidates: alive.map((a) => a.info),
      };
    }
  }

  return {
    status: 'not_found',
    reason: '未检测到运行中的 pinsight 画布服务，请先在前端项目目录启动 npm run dev',
  };
}
