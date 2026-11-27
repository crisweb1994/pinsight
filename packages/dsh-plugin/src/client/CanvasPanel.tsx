import React, { useEffect, useState } from 'react';
import {
  type ClientStateResponse,
  type ClientWorkspaceState,
  detectOriginMismatch,
  formatWorkspaceLabel,
  getTotalOpenPinCount,
  isBrowserLoopbackHostname,
  selectActiveWorkspace,
} from './panel-logic.js';

export interface PanelStoreSnapshot {
  loading: boolean;
  loopback: boolean;
  workspaces: ClientWorkspaceState[];
  error: string | null;
}

export class PinsightClientStore {
  private snapshot: PanelStoreSnapshot = {
    loading: true,
    loopback: true,
    workspaces: [],
    error: null,
  };
  private listeners = new Set<() => void>();
  private timer: number | null = null;
  private refCount = 0;

  getSnapshot = (): PanelStoreSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.refCount += 1;
    if (this.refCount === 1) {
      this.startPolling();
    }
    return () => {
      this.listeners.delete(listener);
      this.refCount = Math.max(0, this.refCount - 1);
      if (this.refCount === 0) {
        this.stopPolling();
      }
    };
  };

  private emit(): void {
    for (const fn of this.listeners) {
      fn();
    }
  }

  private startPolling(): void {
    void this.refresh();
    if (typeof window !== 'undefined' && this.timer === null) {
      this.timer = window.setInterval(() => {
        void this.refresh();
      }, 3000);
    }
  }

  private stopPolling(): void {
    if (typeof window !== 'undefined' && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  dispose(): void {
    this.stopPolling();
    this.listeners.clear();
    this.refCount = 0;
  }

  async refresh(): Promise<void> {
    if (typeof fetch !== 'function') return;
    try {
      const res = await fetch('/api/pinsight/state', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as ClientStateResponse;
      this.snapshot = {
        loading: false,
        loopback: Boolean(data.loopback),
        workspaces: Array.isArray(data.workspaces) ? data.workspaces : [],
        error: null,
      };
      this.emit();
    } catch (err) {
      this.snapshot = {
        ...this.snapshot,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      };
      this.emit();
    }
  }
}

export function usePanelStore(store: PinsightClientStore): PanelStoreSnapshot {
  const [snap, setSnap] = useState<PanelStoreSnapshot>(() => store.getSnapshot());
  useEffect(() => {
    setSnap(store.getSnapshot());
    return store.subscribe(() => setSnap(store.getSnapshot()));
  }, [store]);
  return snap;
}

const iconStyle: React.CSSProperties = {
  width: 14,
  height: 14,
  display: 'inline-block',
  flexShrink: 0,
};

export function PinsightIcon(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      viewBox: '0 0 16 16',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.5,
      style: iconStyle,
    },
    React.createElement('rect', { x: 2, y: 2, width: 12, height: 12, rx: 2.5 }),
    React.createElement('circle', { cx: 6, cy: 6.5, r: 1.4, fill: 'currentColor', stroke: 'none' }),
    React.createElement('path', { d: 'M9 6.5h3M4.5 10.5h7', strokeLinecap: 'round' }),
  );
}

export function CanvasTabTitle({ store }: { store: PinsightClientStore }): React.ReactElement {
  const snap = usePanelStore(store);
  const openCount = getTotalOpenPinCount(snap.workspaces);

  return React.createElement(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 12,
        fontWeight: 500,
      },
    },
    React.createElement(PinsightIcon, null),
    React.createElement('span', null, 'Pinsight'),
    openCount > 0
      ? React.createElement(
          'span',
          {
            style: {
              padding: '0 5px',
              minWidth: 16,
              height: 16,
              lineHeight: '16px',
              textAlign: 'center',
              borderRadius: 999,
              fontSize: 10,
              fontWeight: 600,
              background: '#ef4444',
              color: '#ffffff',
            },
          },
          String(openCount),
        )
      : null,
  );
}

const barBtnStyle: React.CSSProperties = {
  height: 24,
  padding: '0 8px',
  borderRadius: 6,
  border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))',
  background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
  color: 'var(--dsw-alias-label-primary, #18181b)',
  fontSize: 11,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
};

export function CanvasPanel({ store }: { store: PinsightClientStore }): React.ReactElement {
  const snap = usePanelStore(store);
  const [selectedRoot, setSelectedRoot] = useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(null);

  const browserHref = typeof window !== 'undefined' ? window.location.href : 'http://127.0.0.1:3080/';
  const browserHostname = typeof window !== 'undefined' ? window.location.hostname : '127.0.0.1';
  const isBrowserLocal =
    typeof window === 'undefined' ||
    window.location.protocol === 'file:' ||
    isBrowserLoopbackHostname(browserHostname);

  const active = selectActiveWorkspace(snap.workspaces, selectedRoot);

  // 1. Non-loopback protection: never render canvas iframe or expose token remotely
  if (!isBrowserLocal || !snap.loopback || active?.remoteBlocked) {
    return React.createElement(
      'div',
      {
        style: {
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          textAlign: 'center',
          gap: 8,
          color: 'var(--dsw-alias-label-secondary, #52525b)',
          fontSize: 13,
        },
      },
      React.createElement(
        'div',
        { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary, #18181b)' } },
        'Pinsight 本地画布仅支持本机访问',
      ),
      React.createElement(
        'div',
        { style: { fontSize: 12, maxWidth: 320, lineHeight: 1.5 } },
        '为防止画布 Token 泄露，远程或非回环访问已禁用内嵌画布，请在本机浏览器通过 127.0.0.1 或 localhost 访问。',
      ),
    );
  }

  const mismatch = active ? detectOriginMismatch(browserHref, active.viteOrigin) : null;
  const bannerKey = mismatch && active ? `${mismatch.kind}:${active.viteOrigin}` : null;
  const showBanner = Boolean(mismatch && bannerKey !== dismissedBannerKey);

  const handleRefresh = () => {
    setReloadSeq((n) => n + 1);
    void store.refresh();
  };

  return React.createElement(
    'div',
    {
      style: {
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--dsw-alias-bg-base, #f8fafc)',
        color: 'var(--dsw-alias-label-primary, #18181b)',
      },
    },
    // Top 36px compact status bar
    React.createElement(
      'div',
      {
        style: {
          height: 36,
          flex: 'none',
          padding: '0 8px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottom: '1px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.08))',
          background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
          fontSize: 12,
        },
      },
      React.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
        React.createElement('span', {
          style: {
            width: 7,
            height: 7,
            borderRadius: 999,
            flexShrink: 0,
            background: active ? '#10b981' : '#a1a1aa',
          },
        }),
        snap.workspaces.length > 1
          ? React.createElement(
              'select',
              {
                value: active?.workspaceRoot ?? '',
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) =>
                  setSelectedRoot(e.target.value),
                style: {
                  height: 24,
                  fontSize: 11.5,
                  borderRadius: 6,
                  border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))',
                  background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
                  color: 'inherit',
                  padding: '0 6px',
                  maxWidth: 160,
                },
              },
              snap.workspaces.map((ws) =>
                React.createElement(
                  'option',
                  { key: ws.workspaceRoot, value: ws.workspaceRoot },
                  `${formatWorkspaceLabel(ws.workspaceRoot)}${ws.openPinCount > 0 ? ` (${ws.openPinCount})` : ''}`,
                ),
              ),
            )
          : React.createElement(
              'span',
              {
                style: {
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
                title: active?.workspaceRoot ?? 'Pinsight',
              },
              active ? formatWorkspaceLabel(active.workspaceRoot) : 'Pinsight',
            ),
        active && active.openPinCount > 0
          ? React.createElement(
              'span',
              {
                style: {
                  padding: '1px 6px',
                  borderRadius: 999,
                  fontSize: 10.5,
                  fontWeight: 600,
                  background: 'rgba(239,68,68,0.12)',
                  color: '#dc2626',
                },
              },
              `${active.openPinCount} 待修`,
            )
          : null,
      ),
      React.createElement(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 } },
        React.createElement(
          'button',
          { type: 'button', onClick: handleRefresh, style: barBtnStyle, title: '刷新画布并同步最新 Token' },
          '刷新',
        ),
        active?.canvasUrl
          ? React.createElement(
              'a',
              {
                href: active.canvasUrl,
                target: '_blank',
                rel: 'noreferrer',
                style: { ...barBtnStyle, textDecoration: 'none' },
                title: '在新标签页打开独立画布',
              },
              '弹出 ↗',
            )
          : null,
      ),
    ),

    // Same-site / protocol guidance banner
    showBanner && mismatch
      ? React.createElement(
          'div',
          {
            style: {
              flex: 'none',
              padding: '6px 10px',
              background: '#fffbeb',
              color: '#92400e',
              borderBottom: '1px solid rgba(245,158,11,0.25)',
              fontSize: 11.5,
              lineHeight: 1.45,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            },
          },
          React.createElement(
            'div',
            { style: { minWidth: 0 } },
            React.createElement('strong', null, mismatch.title, '：'),
            mismatch.detail,
          ),
          React.createElement(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 } },
            mismatch.switchUrl
              ? React.createElement(
                  'a',
                  {
                    href: mismatch.switchUrl,
                    style: {
                      padding: '3px 8px',
                      borderRadius: 6,
                      background: '#d97706',
                      color: '#ffffff',
                      fontSize: 11,
                      fontWeight: 500,
                      textDecoration: 'none',
                      whiteSpace: 'nowrap',
                    },
                  },
                  '一键切换同站',
                )
              : null,
            React.createElement(
              'button',
              {
                type: 'button',
                onClick: () => setDismissedBannerKey(bannerKey),
                style: {
                  border: 0,
                  background: 'transparent',
                  color: '#92400e',
                  cursor: 'pointer',
                  fontSize: 12,
                  padding: '2px 4px',
                },
                title: '收起提示',
              },
              '✕',
            ),
          ),
        )
      : null,

    // Main content: iframe or empty state
    active?.canvasUrl
      ? React.createElement('iframe', {
          key: `${active.canvasUrl}::${reloadSeq}`,
          src: active.canvasUrl,
          title: `Pinsight Canvas (${formatWorkspaceLabel(active.workspaceRoot)})`,
          allow: 'clipboard-read; clipboard-write',
          style: {
            flex: 1,
            width: '100%',
            height: '100%',
            minHeight: 0,
            border: 0,
            display: 'block',
            background: '#eceef2',
          },
        })
      : React.createElement(
          'div',
          {
            style: {
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24,
              textAlign: 'center',
              gap: 10,
              color: 'var(--dsw-alias-label-secondary, #52525b)',
              fontSize: 12.5,
            },
          },
          React.createElement(
            'div',
            { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary, #18181b)' } },
            snap.loading ? '正在连接 Pinsight 画布服务…' : '未检测到运行中的 Pinsight 画布服务',
          ),
          React.createElement(
            'div',
            { style: { maxWidth: 300, lineHeight: 1.5 } },
            '请在前端项目根目录启动 ',
            React.createElement('code', null, 'pnpm dev'),
            '，启动后此面板将在 2 秒内自动连接。',
          ),
          React.createElement(
            'button',
            { type: 'button', onClick: handleRefresh, style: barBtnStyle },
            '重新检测',
          ),
        ),
  );
}
