import fs from 'node:fs';
import path from 'node:path';
import {
  type HmrPageBootPayload,
  type HmrRuntimeErrorPayload,
  VariantMetaSchema,
  makeFileNodeId,
  parseFileNodeId,
  resolveInsideRoot,
} from '@pinsight/shared';
import type { ViteDevServer } from 'vite';

export interface CompileErrorItem {
  message: string;
  frame?: string;
  loc?: { file: string; line: number; column: number };
}

export interface CompileCheckOutput {
  ok: boolean;
  errors: CompileErrorItem[];
}

function extractViteError(err: unknown): CompileErrorItem {
  const obj = err as {
    message?: string;
    frame?: string;
    id?: string;
    loc?: { file?: string; line?: number; column?: number };
  };
  return {
    message: obj?.message ?? String(err),
    frame: obj?.frame,
    loc:
      obj?.loc?.line !== undefined
        ? {
            file: obj.loc.file ?? obj.id ?? '',
            line: obj.loc.line,
            column: obj.loc.column ?? 0,
          }
        : undefined,
  };
}

const CHECKABLE_EXT_RE = /\.(?:[cm]?[jt]sx?|css|scss|sass|less|styl)(?:\?.*)?$/i;

function isCheckableModuleUrl(url: string): boolean {
  if (!url) return false;
  if (url.includes('node_modules')) return false;
  // Skip Tailwind v4 Oxide watch globs (e.g. /@fs/src/**/*.{ts,tsx}) and Vite internals
  if (url.includes('*') || url.includes('{') || url.includes('}')) return false;
  if (url.startsWith('/@vite') || url.startsWith('/@react-refresh')) return false;
  return CHECKABLE_EXT_RE.test(url);
}

/**
 * Performs compile check via Vite server.transformRequest + moduleGraph BFS
 * (covers multi-level imports, path aliases, and CSS; note: syntax/resolve only, not tsc).
 */
export async function runViteCompileCheck(
  server: ViteDevServer,
  workspaceRoot: string,
  nodeId: string,
): Promise<CompileCheckOutput> {
  const parsed = parseFileNodeId(nodeId);
  if (!parsed) {
    return { ok: true, errors: [] };
  }

  const artifactsDir = path.join(workspaceRoot, '.pinsight');
  const variantDir = await resolveInsideRoot(artifactsDir, parsed.topic, parsed.variant);
  const metaPath = await resolveInsideRoot(variantDir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    return { ok: true, errors: [] };
  }

  let entryAbs: string;
  try {
    const meta = VariantMetaSchema.parse(JSON.parse(fs.readFileSync(metaPath, 'utf8')));
    entryAbs = await resolveInsideRoot(variantDir, meta.entry);
  } catch (err) {
    return { ok: false, errors: [extractViteError(err)] };
  }

  const startUrls: string[] = [`/@fs/${entryAbs.split(path.sep).join('/')}`];
  const previewAbs = path.join(artifactsDir, 'preview.tsx');
  if (fs.existsSync(previewAbs)) {
    startUrls.push(`/@fs/${previewAbs.split(path.sep).join('/')}`);
  }

  const visited = new Set<string>();
  const queue: string[] = [...startUrls];
  const errors: CompileErrorItem[] = [];
  const MAX_MODULES = 80;

  while (queue.length > 0 && visited.size < MAX_MODULES) {
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    if (!isCheckableModuleUrl(url)) continue;
    visited.add(url);

    // Force fresh transform by invalidating existing module if present
    const existingMod = await server.moduleGraph.getModuleByUrl(url);
    if (existingMod) {
      server.moduleGraph.invalidateModule(existingMod);
    }

    try {
      await server.transformRequest(url);
      const mod = await server.moduleGraph.getModuleByUrl(url);
      if (mod) {
        for (const imported of mod.importedModules) {
          if (imported.url && isCheckableModuleUrl(imported.url) && !visited.has(imported.url)) {
            queue.push(imported.url);
          }
        }
      }
    } catch (err) {
      errors.push(extractViteError(err));
    }
  }

  return { ok: errors.length === 0, errors };
}

export function attachErrorRelay(options: {
  server: ViteDevServer;
  workspaceRoot: string;
  getCanvasTarget: () => { canvasOrigin: string; token: string } | null;
}): void {
  const { server, workspaceRoot, getCanvasTarget } = options;

  const postInternal = async (body: Record<string, unknown>) => {
    const target = getCanvasTarget();
    if (!target) return;
    try {
      await fetch(`${target.canvasOrigin}/api/v1/internal/errors`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${target.token}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      // Canvas server may be shutting down
    }
  };

  // 1. Intercept Vite server.ws.send to capture compile errors for both file and URL nodes
  const originalSend = server.ws.send.bind(server.ws);
  server.ws.send = ((...args: Parameters<typeof originalSend>) => {
    const payload = args[0] as {
      type?: string;
      err?: {
        message?: string;
        frame?: string;
        id?: string;
        loc?: { file?: string; line?: number; column?: number };
      };
    };
    if (payload && typeof payload === 'object' && payload.type === 'error' && payload.err) {
      const errFile = payload.err.loc?.file ?? payload.err.id ?? '';
      let targetNodeId: string | undefined;
      if (errFile) {
        const artifactsPrefix = path.join(workspaceRoot, '.pinsight') + path.sep;
        if (errFile.startsWith(artifactsPrefix)) {
          const rel = errFile.slice(artifactsPrefix.length).split(path.sep);
          if (rel.length >= 2 && !rel[0].startsWith('.')) {
            targetNodeId = makeFileNodeId(rel[0], rel[1]);
          }
        }
      }
      void postInternal({
        signal: 'compile',
        nodeId: targetNodeId,
        errors: [extractViteError(payload.err)],
      });
    }
    return originalSend(...args);
  }) as typeof server.ws.send;

  // 2. Listen to Bridge HMR runtime error channel
  server.ws.on('pinsight:runtime-error', (payload: HmrRuntimeErrorPayload) => {
    void postInternal({
      signal: 'runtime',
      ...payload,
    });
  });

  // 3. Listen to Bridge page-boot lifecycle signal
  server.ws.on('pinsight:page-boot', (payload: HmrPageBootPayload) => {
    void postInternal({
      signal: 'page-boot',
      ...payload,
    });
  });
}
