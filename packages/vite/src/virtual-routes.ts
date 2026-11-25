import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VariantMetaSchema, resolveInsideRoot } from '@pinsight/shared';
import type { ViteDevServer } from 'vite';

export const VIRTUAL_ENTRY_PREFIX = 'pinsight:entry:';
export const RESOLVED_ENTRY_PREFIX = `\0${VIRTUAL_ENTRY_PREFIX}`;
export const VIRTUAL_BRIDGE_ID = 'pinsight:bridge';
export const RESOLVED_BRIDGE_ID = `\0${VIRTUAL_BRIDGE_ID}`;

export function normalizeBasePrefix(base: string): string {
  const trimmed = base.trim();
  if (!trimmed || trimmed === '/') return '';
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`;
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function buildVirtualRouteRegex(basePrefix: string): RegExp {
  return new RegExp(
    `^${escapeRegex(basePrefix)}\\/__pinsight\\/([a-zA-Z0-9._-]+)\\/([a-zA-Z0-9._-]+)(?:\\/.*)?$`,
  );
}

export function loadBridgeBundleSource(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, './bridge.mjs'),
    path.resolve(here, '../dist/bridge.mjs'),
    path.resolve(here, '../../bridge/dist/bridge.mjs'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  return '/* @pinsight/bridge bundle not built yet */';
}

export function buildBridgeVirtualModule(canvasOrigin: string): string {
  const bridgeSource = loadBridgeBundleSource();
  return `const __PINSIGHT_BRIDGE_CONFIG__ = ${JSON.stringify({ canvasOrigin })};\n${bridgeSource}`;
}

export function buildFallbackVirtualHtml(
  basePrefix: string,
  topic: string,
  variant: string,
): string {
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <script type="module" src="${basePrefix}/@vite/client"></script>
    <script type="module" src="${basePrefix}/@id/__x00__${VIRTUAL_BRIDGE_ID}"></script>
  </head>
  <body>
    <div id="pinsight-root"></div>
    <script type="module" src="${basePrefix}/@id/__x00__${VIRTUAL_ENTRY_PREFIX}${topic}/${variant}"></script>
  </body>
</html>`;
}

export async function generateVirtualEntryCode(
  workspaceRoot: string,
  topic: string,
  variant: string,
): Promise<string> {
  const artifactsDir = path.join(workspaceRoot, '.pinsight');
  const variantDir = await resolveInsideRoot(artifactsDir, topic, variant);
  const metaPath = await resolveInsideRoot(variantDir, 'meta.json');
  const metaRaw = fs.readFileSync(metaPath, 'utf8');
  const meta = VariantMetaSchema.parse(JSON.parse(metaRaw));
  const entryAbs = await resolveInsideRoot(variantDir, meta.entry);
  const entryImport = `/@fs/${entryAbs.split(path.sep).join('/')}`;

  const previewAbs = path.join(artifactsDir, 'preview.tsx');
  const hasPreview = fs.existsSync(previewAbs);
  const previewImport = `/@fs/${previewAbs.split(path.sep).join('/')}`;
  const nodeId = `file:${topic}/${variant}`;

  return `
import React from 'react';
import { createRoot } from 'react-dom/client';
import Variant from ${JSON.stringify(entryImport)};
${hasPreview ? `import Preview from ${JSON.stringify(previewImport)};` : 'const Preview = ({ children }) => children;'}

class ArtifactErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    if (import.meta.hot) {
      import.meta.hot.send('pinsight:runtime-error', {
        nodeId: ${JSON.stringify(nodeId)},
        url: window.location.href,
        kind: 'runtime',
        message: error?.message || String(error),
        stack: error?.stack,
        capturedAt: Date.now(),
      });
    }
  }
  render() {
    if (this.state.error) {
      return React.createElement(
        'div',
        {
          style: {
            padding: '20px',
            margin: '16px',
            borderRadius: '8px',
            border: '1px solid #fecaca',
            background: '#fef2f2',
            color: '#991b1b',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '13px',
            whiteSpace: 'pre-wrap',
          },
        },
        React.createElement('strong', null, 'Render Error in ${nodeId}\\n\\n'),
        this.state.error.stack || this.state.error.message || String(this.state.error),
      );
    }
    return this.props.children;
  }
}

const container = document.getElementById('pinsight-root');
if (container) {
  const root = createRoot(container);
  root.render(
    React.createElement(
      ArtifactErrorBoundary,
      null,
      React.createElement(Preview, null, React.createElement(Variant, null)),
    ),
  );
}
`;
}

export function invalidateVirtualEntryModules(server: ViteDevServer): void {
  for (const [id, mod] of server.moduleGraph.idToModuleMap.entries()) {
    if (id.startsWith(RESOLVED_ENTRY_PREFIX)) {
      server.moduleGraph.invalidateModule(mod);
    }
  }
  server.ws.send({ type: 'full-reload' });
}
