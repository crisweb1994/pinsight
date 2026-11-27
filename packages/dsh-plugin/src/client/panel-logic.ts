export interface ClientWorkspaceState {
  workspaceRoot: string;
  viteOrigin: string;
  openPinCount: number;
  fixedPinCount: number;
  isCanvasOnline: boolean;
  updatedAt: number;
  remoteBlocked: boolean;
  canvasUrl?: string;
}

export interface ClientStateResponse {
  clientId: string;
  loopback: boolean;
  workspaces: ClientWorkspaceState[];
}

export type OriginMismatchKind =
  | 'loopback-mismatch'
  | 'schemeful-cross-site'
  | 'mixed-content'
  | 'other-cross-site';

export interface OriginMismatchInfo {
  kind: OriginMismatchKind;
  title: string;
  detail: string;
  switchUrl?: string;
}

export function isBrowserLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (normalized === 'localhost' || normalized === '[::1]' || normalized === '::1') {
    return true;
  }
  const parts = normalized.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

function isIpv4Loopback(hostname: string): boolean {
  const parts = hostname.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

export function detectOriginMismatch(
  panelHref: string,
  viteOrigin: string,
): OriginMismatchInfo | null {
  let panelUrl: URL;
  let viteUrl: URL;
  try {
    panelUrl = new URL(panelHref);
    viteUrl = new URL(viteOrigin);
  } catch {
    return null;
  }

  // Electron desktop (file://) or non-http(s) shell: no browser cookie-site mismatch warning
  if (panelUrl.protocol !== 'http:' && panelUrl.protocol !== 'https:') {
    return null;
  }

  if (panelUrl.protocol === 'https:' && viteUrl.protocol === 'http:') {
    return {
      kind: 'mixed-content',
      title: '协议不一致（Mixed Content）',
      detail:
        '当前 dsh web 为 HTTPS，浏览器会拦截内嵌的 HTTP 本地画布。建议点击右上角在独立标签页中打开画布，或为 Vite 开启 HTTPS。',
    };
  }

  if (panelUrl.protocol === 'http:' && viteUrl.protocol === 'https:') {
    return {
      kind: 'schemeful-cross-site',
      title: '协议不一致（Schemeful Same-Site）',
      detail:
        '当前 dsh web 为 HTTP 而 Vite 为 HTTPS，浏览器按跨站隔离 Cookie 且可能拦截自签名证书。建议在独立标签页中打开并信任证书。',
    };
  }

  const panelHost = panelUrl.hostname.toLowerCase();
  const viteHost = viteUrl.hostname.toLowerCase();
  if (panelHost === viteHost) return null;

  const loopbackPair =
    (panelHost === 'localhost' && isIpv4Loopback(viteHost)) ||
    (isIpv4Loopback(panelHost) && viteHost === 'localhost');

  if (loopbackPair) {
    const switchTarget = new URL(panelUrl.href);
    switchTarget.hostname = viteHost;
    return {
      kind: 'loopback-mismatch',
      title: `同站提示：当前为 ${panelHost}，Vite 为 ${viteHost}`,
      detail: `浏览器会将 127.0.0.1 与 localhost 视为跨站，内嵌预览可能丢失业务登录 Cookie。可切换至 ${switchTarget.host}，或在前端项目使用 vite --host ${panelHost}。`,
      switchUrl: switchTarget.href,
    };
  }

  return {
    kind: 'other-cross-site',
    title: `跨站提示：${panelHost} ≠ ${viteHost}`,
    detail: '当前面板地址与 Vite 预览地址不同站，业务页面登录态可能受限，建议点击右上角在独立标签页打开。',
  };
}

export function formatWorkspaceLabel(workspaceRoot: string): string {
  const parts = workspaceRoot.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? workspaceRoot;
}

export function selectActiveWorkspace(
  workspaces: readonly ClientWorkspaceState[],
  selectedRoot: string | null,
): ClientWorkspaceState | null {
  if (workspaces.length === 0) return null;
  if (selectedRoot) {
    const found = workspaces.find((w) => w.workspaceRoot === selectedRoot);
    if (found) return found;
  }
  return workspaces[0] ?? null;
}

export function getTotalOpenPinCount(workspaces: readonly ClientWorkspaceState[]): number {
  let total = 0;
  for (const ws of workspaces) {
    total += ws.openPinCount;
  }
  return total;
}
