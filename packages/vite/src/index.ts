import fs from 'node:fs';
import path from 'node:path';
import { ensureArtifactsGitignore } from '@pinsight/shared';
import type { HtmlTagDescriptor, Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import { ensureCanvasServerRunning, type LaunchedCanvasInfo } from './daemon-launcher.js';
import { attachErrorRelay, runViteCompileCheck } from './error-relay.js';
import { installFrameHeadersMiddleware } from './frame-headers.js';
import { createTailwindPrePlugin, type TailwindDetectionResult } from './tailwind-source.js';
import {
  RESOLVED_BRIDGE_ID,
  RESOLVED_ENTRY_PREFIX,
  VIRTUAL_BRIDGE_ID,
  VIRTUAL_ENTRY_PREFIX,
  buildBridgeVirtualModule,
  buildFallbackVirtualHtml,
  buildVirtualRouteRegex,
  generateVirtualEntryCode,
  invalidateVirtualEntryModules,
  normalizeBasePrefix,
} from './virtual-routes.js';

export interface PinsightPluginOptions {
  /** Preferred starting port for Canvas Server (default: 4310) */
  port?: number;
  /** Disable auto-launching the canvas server (useful in tests) */
  autoStartServer?: boolean;
  /** Override canvasOrigin when autoStartServer is false */
  canvasOrigin?: string;
  /** Additional CSP frame-ancestors entries to allow in dev mode (e.g. custom host origin) */
  frameAncestors?: string[];
}

export * from './frame-headers.js';
export * from './tailwind-source.js';
export * from './virtual-routes.js';
export * from './error-relay.js';

export function pinsight(options: PinsightPluginOptions = {}): Plugin[] {
  let config: ResolvedConfig;
  let basePrefix = '';
  let canvasInfo: LaunchedCanvasInfo | null = null;
  let canvasOrigin = options.canvasOrigin ?? 'http://localhost:4310';
  let tailwindInfo: TailwindDetectionResult = {
    majorVersion: null,
    v3Warning: null,
    v4OrderWarning: null,
  };

  const tailwindPrePlugin = createTailwindPrePlugin((detected) => {
    tailwindInfo = detected;
  });

  const mainPlugin: Plugin = {
    name: 'pinsight:main',
    apply: 'serve',

    configResolved(resolved) {
      config = resolved;
      basePrefix = normalizeBasePrefix(resolved.base);
    },

    resolveId(id) {
      if (id === VIRTUAL_BRIDGE_ID || id === RESOLVED_BRIDGE_ID) {
        return RESOLVED_BRIDGE_ID;
      }
      if (id.startsWith(VIRTUAL_ENTRY_PREFIX)) {
        return `\0${id}`;
      }
      if (id.startsWith(RESOLVED_ENTRY_PREFIX)) {
        return id;
      }
      return null;
    },

    async load(id) {
      if (id === RESOLVED_BRIDGE_ID) {
        return buildBridgeVirtualModule(canvasOrigin);
      }
      if (id.startsWith(RESOLVED_ENTRY_PREFIX)) {
        const rest = id.slice(RESOLVED_ENTRY_PREFIX.length);
        const [topic, variant] = rest.split('/');
        if (!topic || !variant) return null;
        return await generateVirtualEntryCode(config.root, topic, variant);
      }
      return null;
    },

    transformIndexHtml(): HtmlTagDescriptor[] {
      return [
        {
          tag: 'script',
          attrs: {
            type: 'module',
            src: `${basePrefix}/@id/__x00__${VIRTUAL_BRIDGE_ID}`,
          },
          injectTo: 'head',
        },
      ];
    },

    configureServer(server: ViteDevServer) {
      void ensureArtifactsGitignore(config.root).catch(() => undefined);

      const virtualRouteRegex = buildVirtualRouteRegex(basePrefix);
      const internalCompilePath = `${basePrefix}/__pinsight/__internal/compile-check`;

      // 1. Frame headers middleware (strip X-Frame-Options, relax CSP frame-ancestors)
      server.middlewares.use((req, res, next) => {
        installFrameHeadersMiddleware(
          req,
          res,
          () => canvasOrigin,
          next,
          () => options.frameAncestors ?? [],
        );
      });

      // 2. Internal compile-check endpoint (local + Bearer token fallback)
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'POST' || (req.url ?? '').split('?')[0] !== internalCompilePath) {
          next();
          return;
        }
        const expectedToken = canvasInfo?.token;
        const auth = req.headers.authorization;
        if (!expectedToken || auth !== `Bearer ${expectedToken}`) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }

        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          nodeId?: string;
        };
        const result = body.nodeId
          ? await runViteCompileCheck(server, config.root, body.nodeId)
          : { ok: true, errors: [] };
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(result));
      });

      // 3. Pre-middleware virtual preview routes (before SPA fallback!)
      server.middlewares.use(async (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }
        const pathname = (req.url ?? '/').split('?')[0];
        const match = virtualRouteRegex.exec(pathname);
        if (!match) {
          next();
          return;
        }

        const [, topic, variant] = match;
        const virtualHtml = `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  </head>
  <body>
    <div id="pinsight-root"></div>
    <script type="module" src="${basePrefix}/@id/__x00__${VIRTUAL_ENTRY_PREFIX}${topic}/${variant}"></script>
  </body>
</html>`;

        let transformed: string;
        try {
          transformed = await server.transformIndexHtml(req.url!, virtualHtml, req.originalUrl);
        } catch {
          transformed = buildFallbackVirtualHtml(basePrefix, topic, variant);
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(transformed);
      });

      // 4. Watch preview.tsx add/delete to invalidate virtual entry modules & trigger full-reload
      const previewPath = path.join(config.root, '.pinsight', 'preview.tsx');
      const onPreviewFsEvent = (changedPath: string) => {
        if (path.resolve(changedPath) === path.resolve(previewPath)) {
          invalidateVirtualEntryModules(server);
        }
      };
      server.watcher.on('add', onPreviewFsEvent);
      server.watcher.on('unlink', onPreviewFsEvent);

      // 5. Attach compile & HMR runtime error relay
      attachErrorRelay({
        server,
        workspaceRoot: config.root,
        getCanvasTarget: () =>
          canvasInfo ? { canvasOrigin: canvasInfo.canvasOrigin, token: canvasInfo.token } : null,
      });

      // 6. Launch or reuse Canvas Server once Vite starts listening
      if (options.autoStartServer !== false && server.httpServer) {
        server.httpServer.once('listening', async () => {
          try {
            const addr = server.httpServer?.address();
            const protocol = config.server.https ? 'https:' : 'http:';
            let viteOrigin = `${protocol}//localhost:${typeof addr === 'object' && addr ? addr.port : 5173}`;
            const localUrl = server.resolvedUrls?.local?.[0];
            if (localUrl) {
              viteOrigin = new URL(localUrl).origin;
            }

            canvasInfo = await ensureCanvasServerRunning({
              server,
              workspaceRoot: config.root,
              viteOrigin,
              port: options.port,
              httpsConfig: config.server.https,
            });
            canvasOrigin = canvasInfo.canvasOrigin;

            // Invalidate bridge virtual module so it reflects the final bound canvasOrigin
            const bridgeMod = server.moduleGraph.getModuleById(RESOLVED_BRIDGE_ID);
            if (bridgeMod) {
              server.moduleGraph.invalidateModule(bridgeMod);
            }

            // Forward Tailwind v3 warning if detected
            if (tailwindInfo.v3Warning) {
              await fetch(`${canvasInfo.canvasOrigin}/api/v1/internal/errors`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${canvasInfo.token}`,
                },
                body: JSON.stringify({
                  signal: 'warning',
                  code: 'tailwind_v3_content',
                  message: tailwindInfo.v3Warning,
                }),
              }).catch(() => undefined);
            }

            config.logger.info(
              `  ➜  \x1b[36mPinsight Canvas:\x1b[0m \x1b[1m${canvasInfo.canvasUrl}\x1b[0m${canvasInfo.reused ? ' (reused)' : ''}`,
            );
          } catch (err) {
            config.logger.error(
              `[pinsight] Failed to start canvas server: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        });
      }

      // Ensure .pinsight exists so watcher does not miss initial creation
      const artifactsDir = path.join(config.root, '.pinsight');
      if (!fs.existsSync(artifactsDir)) {
        fs.mkdirSync(artifactsDir, { recursive: true });
      }
    },
  };

  return [tailwindPrePlugin, mainPlugin];
}

export default pinsight;
