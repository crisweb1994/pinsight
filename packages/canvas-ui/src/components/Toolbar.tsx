import React, { useState } from 'react';
import {
  AlertTriangle,
  Copy,
  Maximize2,
  MessageSquare,
  Minus,
  Plus,
  Sparkles,
  Zap,
} from 'lucide-react';
import { apiFetch, createDispatchRequestId } from '../lib/api.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { executeHarnessDispatch } from '../lib/dispatch.js';
import { formatPinsMarkdown } from '../prompts/templates.js';
import { useCanvasStore } from '../store/canvas-store.js';

export interface ToolbarProps {
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  onFitAll: () => void;
  onZoomDelta: (delta: number) => void;
  onResetZoom: () => void;
}

export function Toolbar({
  drawerOpen,
  onToggleDrawer,
  onFitAll,
  onZoomDelta,
  onResetZoom,
}: ToolbarProps) {
  const workspaceRoot = useCanvasStore((s) => s.workspaceRoot);
  const connected = useCanvasStore((s) => s.connected);
  const zoom = useCanvasStore((s) => s.canvas.camera.zoom);
  const pins = useCanvasStore((s) => s.pins);
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const variantMetas = useCanvasStore((s) => s.variantMetas);
  const warnings = useCanvasStore((s) => s.warnings);
  const harness = useCanvasStore((s) => s.harness);
  const upsertNode = useCanvasStore((s) => s.upsertNode);
  const showToast = useCanvasStore((s) => s.showToast);

  const [addOpen, setAddOpen] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [dispatching, setDispatching] = useState(false);

  const openPins = pins.filter((p) => p.status === 'open');
  const workspaceName = workspaceRoot ? workspaceRoot.split(/[\\/]/).filter(Boolean).pop() : '';

  const handleDispatchAllOpen = async () => {
    if (openPins.length === 0 || dispatching) return;
    setDispatching(true);
    try {
      await executeHarnessDispatch({
        payload: {
          requestId: createDispatchRequestId(),
          kind: 'pins',
          pinIds: openPins.map((p) => p.id),
        },
        label: `直投 ${openPins.length} 条待修复图钉`,
        onFallbackCopy: handleCopyAllOpen,
      });
    } finally {
      setDispatching(false);
    }
  };

  const handleCopyAllOpen = async () => {
    const md = formatPinsMarkdown(openPins, nodes, variantMetas);
    const ok = await copyToClipboard(md);
    await apiFetch('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        ts: Date.now(),
        type: 'pin_copied',
        pinIds: openPins.map((p) => p.id),
      }),
    }).catch(() => undefined);
    showToast(
      ok ? `已复制 ${openPins.length} 条待修复图钉 Markdown` : '剪贴板写入受限，请检查浏览器权限',
    );
  };

  const handleAddUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        node: (typeof nodes)[string];
        sameSite: boolean;
      }>('/api/v1/nodes/url', {
        method: 'POST',
        body: JSON.stringify({
          url: urlInput.trim(),
          title: titleInput.trim() || undefined,
        }),
      });
      upsertNode(res.node);
      setUrlInput('');
      setTitleInput('');
      setAddOpen(false);
      showToast(
        res.sameSite
          ? '已添加真实路由 URL 节点'
          : '已添加 URL 节点（注意：与 Vite 不同站，登录态可能丢失）',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '添加失败');
    }
  };

  return (
    <>
      {/* Top-Left Specular Glass Brand & Workspace Pill */}
      <div className="fixed top-4 left-4 z-30 flex items-center gap-2">
        <div className="h-9 pl-2 pr-3 rounded-[14px] glass-surface flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg btn-obsidian flex items-center justify-center">
            <Sparkles className="w-3 h-3" />
          </div>
          <div className="flex items-center gap-1.5 text-[12.5px] tracking-[-0.015em]">
            <span className="font-semibold text-zinc-900">Pinsight</span>
            {workspaceName && (
              <>
                <span className="text-zinc-300">/</span>
                <span className="text-zinc-500 font-medium max-w-[140px] truncate">
                  {workspaceName}
                </span>
              </>
            )}
          </div>
          <span className="h-3.5 w-px bg-black/[0.08] mx-0.5" />
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
              connected ? 'text-emerald-700' : 'text-rose-600'
            }`}
          >
            <span className="relative flex h-2 w-2">
              {connected && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-40" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 ${
                  connected ? 'bg-emerald-500' : 'bg-rose-500'
                }`}
              />
            </span>
            {connected ? 'Connected' : 'Reconnecting'}
          </span>
          {harness.connected && (
            <>
              <span className="h-3.5 w-px bg-black/[0.08] mx-0.5" />
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
                <Zap className="w-3 h-3 text-indigo-600" />
                DSH
              </span>
            </>
          )}
        </div>

        {warnings.length > 0 && (
          <div
            className="h-9 px-3 rounded-[14px] bg-amber-50/92 backdrop-blur-xl ring-1 ring-amber-400/35 shadow-xs flex items-center gap-1.5 text-[11.5px] text-amber-800 max-w-sm truncate"
            title={warnings.map((w) => w.message).join('\n')}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600" />
            <span className="truncate">{warnings[0].message}</span>
          </div>
        )}
      </div>

      {/* Bottom-Center Specular Floating Dock */}
      <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-30">
        <div className="p-1.5 rounded-2xl glass-surface flex items-center gap-1">
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-xl btn-obsidian transition"
          >
            <Plus className="w-3.5 h-3.5" /> 添加 URL
          </button>

          <span className="h-4 w-px bg-black/[0.08] mx-1" />

          {harness.connected && (
            <button
              type="button"
              onClick={handleDispatchAllOpen}
              disabled={openPins.length === 0 || dispatching}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs disabled:opacity-40 transition"
              title="直接投递待修复图钉给 DeepSeek Harness（无需复制粘贴）"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{dispatching ? '直投中...' : '直投 DSH'}</span>
              {openPins.length > 0 && (
                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-white/20 text-white tabular-nums leading-none">
                  {openPins.length}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyAllOpen}
            disabled={openPins.length === 0}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-xl text-zinc-700 hover:bg-black/[0.045] disabled:opacity-40 disabled:hover:bg-transparent transition"
          >
            <Copy className="w-3.5 h-3.5 text-zinc-500" />
            <span>{harness.connected ? '复制' : '复制待办图钉'}</span>
            {!harness.connected && openPins.length > 0 && (
              <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-red-500/12 text-red-600 tabular-nums leading-none">
                {openPins.length}
              </span>
            )}
          </button>

          <span className="h-4 w-px bg-black/[0.08] mx-1" />

          {/* Zoom Stepper */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onZoomDelta(-0.15)}
              className="p-1.5 text-zinc-500 hover:text-zinc-900 hover:bg-black/[0.045] rounded-lg transition"
              title="缩小"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onResetZoom}
              className="px-1.5 py-1 text-[11.5px] font-mono font-medium text-zinc-700 hover:bg-black/[0.045] rounded-lg tabular-nums min-w-[46px] text-center transition"
              title="重置为 100%"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => onZoomDelta(0.15)}
              className="p-1.5 text-zinc-500 hover:text-zinc-900 hover:bg-black/[0.045] rounded-lg transition"
              title="放大"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onFitAll}
              className="p-1.5 text-zinc-500 hover:text-zinc-900 hover:bg-black/[0.045] rounded-lg transition"
              title="适配全部画板"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="h-4 w-px bg-black/[0.08] mx-1" />

          <button
            type="button"
            onClick={onToggleDrawer}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-xl transition ${
              drawerOpen
                ? 'bg-black/[0.06] text-zinc-900'
                : 'text-zinc-600 hover:bg-black/[0.045] hover:text-zinc-900'
            }`}
            title="切换图钉抽屉"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>批注</span>
            {pins.length > 0 && (
              <span className="text-[10.5px] font-mono text-zinc-500 tabular-nums">
                {pins.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Add URL Node Glass Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/20 backdrop-blur-[3px] flex items-center justify-center p-4"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={handleAddUrl}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] rounded-2xl glass-popover p-5 space-y-4 popover-enter"
          >
            <div>
              <h3 className="text-[15px] font-semibold text-zinc-900 tracking-[-0.015em]">
                添加宿主真实路由 URL 节点
              </h3>
              <p className="text-xs text-zinc-500 mt-1">
                同站加载宿主 Vite 路由，完整保留登录态与原生 HMR
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="text-[11.5px] font-medium text-zinc-700">路径或完整本地地址</label>
              <input
                autoFocus
                type="text"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="/orders 或 http://localhost:5173/orders"
                className="w-full px-3 py-2 text-[13px] font-mono rounded-xl bg-black/[0.03] border border-black/[0.08] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:bg-white focus:border-[#0D99FF] focus:ring-2 focus:ring-[#0D99FF]/15 transition"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[11.5px] font-medium text-zinc-700">画板标题（可选）</label>
              <input
                type="text"
                value={titleInput}
                onChange={(e) => setTitleInput(e.target.value)}
                placeholder="订单管理页"
                className="w-full px-3 py-2 text-[13px] rounded-xl bg-black/[0.03] border border-black/[0.08] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:bg-white focus:border-[#0D99FF] focus:ring-2 focus:ring-[#0D99FF]/15 transition"
              />
            </div>
            {errorMsg && <div className="text-xs text-rose-600 font-medium">{errorMsg}</div>}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="px-3.5 py-1.5 text-xs font-medium rounded-xl text-zinc-600 hover:bg-black/[0.05] transition"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!urlInput.trim()}
                className="px-4 py-1.5 text-xs font-medium rounded-xl btn-obsidian disabled:opacity-40 transition"
              >
                添加节点
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
