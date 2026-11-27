import React, { useEffect, useRef, useState } from 'react';
import {
  type CanvasToBridgeMessage,
  type PinViewportRect,
  isSameSite,
} from '@pinsight/shared/browser';
import type { CanvasNode, VariantMeta } from '@pinsight/shared';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Crosshair,
  ExternalLink,
  Globe,
  Home,
  Layers,
  Monitor,
  MousePointerClick,
  RefreshCw,
  Rocket,
  Smartphone,
  Tablet,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { apiFetch, createDispatchRequestId } from '../lib/api.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { executeHarnessDispatch } from '../lib/dispatch.js';
import { formatPromotePrompt } from '../prompts/templates.js';
import { useCanvasStore } from '../store/canvas-store.js';

const WIDTH_PRESETS = [
  { label: 'Mobile', width: 375, icon: Smartphone },
  { label: 'Tablet', width: 768, icon: Tablet },
  { label: 'Desktop', width: 1280, icon: Monitor },
  { label: 'Wide', width: 1440, icon: Monitor },
];
const EMPTY_PIN_RECTS: PinViewportRect[] = [];

export interface NodeFrameProps {
  node: CanvasNode;
  meta?: VariantMeta;
  registerIframe: (nodeId: string, el: HTMLIFrameElement | null) => void;
  sendToBridge: (nodeId: string, msg: CanvasToBridgeMessage) => void;
}

export function NodeFrame({
  node,
  meta,
  registerIframe,
  sendToBridge,
}: NodeFrameProps) {
  const viteOrigin = useCanvasStore((s) => s.viteOrigin);
  const canvasOrigin = useCanvasStore((s) => s.canvasOrigin);
  const cameraZoom = useCanvasStore((s) => s.canvas.camera.zoom);
  const mode = useCanvasStore((s) => s.nodeModes[node.id] ?? 'canvas');
  const currentUrl = useCanvasStore((s) => s.nodeCurrentUrls[node.id]);
  const isReady = useCanvasStore((s) => s.nodeReady[node.id] ?? false);
  const pinRects = useCanvasStore((s) => s.pinRectsByNode[node.id]) ?? EMPTY_PIN_RECTS;
  const pins = useCanvasStore((s) => s.pins);
  const harness = useCanvasStore((s) => s.harness);
  const errorReport = useCanvasStore((s) => s.errorsByNode[node.id]);

  const setNodeMode = useCanvasStore((s) => s.setNodeMode);
  const updateNodeGeometry = useCanvasStore((s) => s.updateNodeGeometry);
  const setIsDragging = useCanvasStore((s) => s.setIsDragging);
  const setActivePopover = useCanvasStore((s) => s.setActivePopover);
  const removeNode = useCanvasStore((s) => s.removeNode);
  const showToast = useCanvasStore((s) => s.showToast);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [addressDraft, setAddressDraft] = useState('');
  const [certHintVisible, setCertHintVisible] = useState(false);
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  const [promotePromptText, setPromotePromptText] = useState<string | null>(null);
  const [promoteCopied, setPromoteCopied] = useState(false);
  const [promoting, setPromoting] = useState(false);

  const iframeSrc =
    node.source.type === 'file'
      ? `${viteOrigin}/__pinsight/${node.source.topic}/${node.source.variant}`
      : node.source.startUrl;

  const displayUrl = currentUrl ?? iframeSrc;
  const isHttps = iframeSrc.startsWith('https://');
  const sameSiteWarning =
    node.source.type === 'url' &&
    canvasOrigin &&
    !isSameSite(new URL(iframeSrc).origin, canvasOrigin);

  useEffect(() => {
    try {
      const u = new URL(displayUrl);
      setAddressDraft(`${u.pathname}${u.search}${u.hash}`);
    } catch {
      setAddressDraft(displayUrl);
    }
  }, [displayUrl]);

  useEffect(() => {
    if (!isHttps || isReady) {
      setCertHintVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setCertHintVisible(true), 3500);
    return () => clearTimeout(timer);
  }, [isHttps, isReady]);

  const persistNodeGeometry = (
    pos: { x: number; y: number },
    size: { width: number; height: number },
  ) => {
    void apiFetch('/api/v1/canvas/layout', {
      method: 'PATCH',
      body: JSON.stringify({
        nodes: { [node.id]: { position: pos, size } },
      }),
    }).catch(() => undefined);
  };

  // Drag artboard by constant-size floating header
  const handleHeaderDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, form')) return;
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origPos = { ...node.position };
    setIsDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / cameraZoom;
      const dy = (ev.clientY - startY) / cameraZoom;
      updateNodeGeometry(node.id, {
        position: { x: Math.round(origPos.x + dx), y: Math.round(origPos.y + dy) },
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsDragging(false);
      const dx = (ev.clientX - startX) / cameraZoom;
      const dy = (ev.clientY - startY) / cameraZoom;
      persistNodeGeometry(
        { x: Math.round(origPos.x + dx), y: Math.round(origPos.y + dy) },
        node.size,
      );
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Drag resize edge (left or right)
  const handleResizeDrag = (side: 'left' | 'right', e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const origWidth = node.size.width;
    const origPosX = node.position.x;
    setIsDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / cameraZoom;
      if (side === 'right') {
        const nextW = Math.max(320, Math.min(2400, Math.round(origWidth + dx)));
        updateNodeGeometry(node.id, { size: { width: nextW, height: node.size.height } });
      } else {
        const nextW = Math.max(320, Math.min(2400, Math.round(origWidth - dx)));
        const deltaW = origWidth - nextW;
        updateNodeGeometry(node.id, {
          position: { x: Math.round(origPosX + deltaW), y: node.position.y },
          size: { width: nextW, height: node.size.height },
        });
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsDragging(false);
      const latest = useCanvasStore.getState().canvas.nodes[node.id];
      if (latest) persistNodeGeometry(latest.position, latest.size);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const applyWidthPreset = (width: number) => {
    const nextSize = { width, height: node.size.height };
    updateNodeGeometry(node.id, { size: nextSize });
    persistNodeGeometry(node.position, nextSize);
    setSizeMenuOpen(false);
  };

  // Direct pin dot clicking while in default canvas mode
  const handleShieldClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const iframeEl = iframeRef.current;
    if (!iframeEl || pinRects.length === 0) return;

    const iframeRect = iframeEl.getBoundingClientRect();
    const localX = (e.clientX - iframeRect.left) / cameraZoom;
    const localY = (e.clientY - iframeRect.top) / cameraZoom;

    for (const r of pinRects) {
      if (r.anchorState !== 'active') continue;
      const dist = Math.hypot(localX - r.clientX, localY - r.clientY);
      if (dist <= 18) {
        setActivePopover({
          kind: 'pin',
          pinId: r.pinId,
          nodeId: node.id,
          clientX: r.clientX,
          clientY: r.clientY,
        });
        return;
      }
    }
  };

  const handlePromoteCopy = async () => {
    const openPins = pins.filter((p) => p.nodeId === node.id && p.status === 'open');
    const prompt = formatPromotePrompt(node, meta, openPins);
    setPromotePromptText(prompt);
    const ok = await copyToClipboard(prompt);
    setPromoteCopied(ok);
    await apiFetch('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        ts: Date.now(),
        type: 'promote_copied',
        nodeId: node.id,
        pinCount: openPins.length,
      }),
    }).catch(() => undefined);
    showToast(
      ok
        ? '已复制「移交落入 src/」指令，请粘贴到 DeepSeek Harness 执行'
        : '已生成移交指令，请点击弹窗内复制按钮粘贴到 DeepSeek Harness',
    );
  };

  const handlePromoteDispatch = async () => {
    if (node.source.type !== 'file' || promoting) return;
    setPromoting(true);
    try {
      await executeHarnessDispatch({
        payload: {
          requestId: createDispatchRequestId(),
          kind: 'promote',
          nodeId: node.id,
        },
        label: `直投移交方案 ${title}`,
        onFallbackCopy: handlePromoteCopy,
      });
    } finally {
      setPromoting(false);
    }
  };

  const handleDeleteUrlNode = async () => {
    await apiFetch(`/api/v1/nodes/${encodeURIComponent(node.id)}`, { method: 'DELETE' });
    removeNode(node.id);
    showToast('已移除 URL 节点');
  };

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = addressDraft.trim();
    if (!trimmed) return;
    let target = trimmed;
    if (trimmed.startsWith('/')) {
      target = `${new URL(iframeSrc).origin}${trimmed}`;
    }
    sendToBridge(node.id, { type: 'pinsight:navigate', url: target });
  };

  const nodePins = pins.filter((p) => p.nodeId === node.id);
  const openCount = nodePins.filter((p) => p.status === 'open').length;
  const freshErrorCount =
    (errorReport?.compileErrors.length ?? 0) +
    (errorReport?.runtimeErrors.filter((e) => !e.stale).length ?? 0);

  const title =
    node.source.type === 'file'
      ? meta?.title ?? `${node.source.topic}/${node.source.variant}`
      : node.source.title ?? node.source.startUrl;

  const frameStateClass =
    mode === 'inspect'
      ? 'ring-2 ring-amber-500/90 shadow-[0_24px_60px_-10px_rgba(245,158,11,0.22)]'
      : mode === 'interactive'
        ? 'ring-2 ring-[#0D99FF] shadow-[0_24px_60px_-10px_rgba(13,153,255,0.22)]'
        : 'artboard-card';

  return (
    <div
      className="absolute group/artboard"
      style={
        {
          left: node.position.x,
          top: node.position.y,
          width: node.size.width,
          '--node-w': `${node.size.width}px`,
        } as React.CSSProperties
      }
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Constant-Size Floating Studio Header (always crisp 1:1 pixels, includes URL bar for URL nodes!) */}
      <div
        className="artboard-floating-header flex flex-col gap-1.5 cursor-move"
        onPointerDown={handleHeaderDrag}
      >
        {/* Row 1: Title + Dimensions Dropdown + Sleek Action Bar */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ring-1 ring-inset ${
                node.source.type === 'file'
                  ? 'bg-indigo-50 text-indigo-600 ring-indigo-500/15'
                  : 'bg-emerald-50 text-emerald-600 ring-emerald-500/15'
              }`}
              title={node.source.type === 'file' ? '探索方案画板' : '真实路由画板'}
            >
              {node.source.type === 'file' ? (
                <Layers className="w-3 h-3" />
              ) : (
                <Globe className="w-3 h-3" />
              )}
            </span>

            <span className="text-[12.5px] font-semibold text-zinc-800 truncate tracking-[-0.015em]">
              {title}
            </span>

            {/* Clickable Responsive Width Preset Chip (works cleanly at ANY zoom!) */}
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSizeMenuOpen((v) => !v);
                }}
                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10.5px] font-mono text-zinc-400 hover:text-zinc-700 hover:bg-black/[0.045] rounded-md transition tabular-nums"
                title="切换响应式视口宽度"
              >
                {node.size.width}×{node.size.height}
                <ChevronDown className="w-2.5 h-2.5 opacity-70" />
              </button>

              {sizeMenuOpen && (
                <div
                  className="absolute top-full left-0 mt-1.5 w-36 rounded-xl glass-popover p-1 z-50 popover-enter"
                  onClick={(e) => e.stopPropagation()}
                >
                  {WIDTH_PRESETS.map(({ label, width, icon: Icon }) => {
                    const active = Math.abs(node.size.width - width) <= 4;
                    return (
                      <button
                        key={width}
                        type="button"
                        onClick={() => applyWidthPreset(width)}
                        className={`w-full flex items-center justify-between px-2 py-1.5 text-[11px] rounded-lg transition ${
                          active
                            ? 'bg-zinc-900 text-white font-medium'
                            : 'text-zinc-700 hover:bg-zinc-100'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Icon className="w-3 h-3 opacity-80" />
                          {label}
                        </span>
                        <span className="font-mono text-[10px] opacity-70">{width}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {openCount > 0 && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] font-semibold rounded-full bg-red-500/10 text-red-600 ring-1 ring-inset ring-red-500/15 shrink-0 tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                {openCount}
              </span>
            )}

            {freshErrorCount > 0 && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] font-semibold rounded-full bg-rose-500/12 text-rose-600 shrink-0">
                <AlertTriangle className="w-3 h-3" /> {freshErrorCount}
              </span>
            )}
          </div>

          {/* Right: Crisp Specular Micro Action Capsule */}
          <div className="flex items-center gap-0.5 glass-surface rounded-xl p-0.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                setNodeMode(node.id, mode === 'interactive' ? 'canvas' : 'interactive')
              }
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-[9px] transition ${
                mode === 'interactive'
                  ? 'bg-[#0D99FF] text-white shadow-[0_1px_2px_rgba(13,153,255,0.35)]'
                  : 'text-zinc-600 hover:bg-black/[0.045] hover:text-zinc-900'
              }`}
              title="进入交互态 (Enter)"
            >
              <MousePointerClick className="w-3 h-3" />
              交互
            </button>

            <button
              type="button"
              onClick={() => setNodeMode(node.id, mode === 'inspect' ? 'canvas' : 'inspect')}
              className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-[9px] transition ${
                mode === 'inspect'
                  ? 'bg-amber-500 text-white shadow-[0_1px_2px_rgba(245,158,11,0.35)]'
                  : 'text-zinc-600 hover:bg-black/[0.045] hover:text-zinc-900'
              }`}
              title="DOM 打图钉 (C)"
            >
              <Crosshair className="w-3 h-3" />
              打点
            </button>

            <span className="h-3.5 w-px bg-black/[0.08] mx-0.5" />

            {node.source.type === 'file' ? (
              <>
                {harness.connected && (
                  <button
                    type="button"
                    disabled={promoting}
                    onClick={handlePromoteDispatch}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-[9px] bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 transition"
                    title="直接将移交落盘指令（含 4 条落地要求）发送给 DeepSeek Harness"
                  >
                    <Zap className="w-3 h-3" />
                    {promoting ? '移交中' : '直投移交'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={handlePromoteCopy}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-[9px] text-zinc-700 hover:bg-zinc-900 hover:text-white transition"
                  title="生成「移交落入真实工程」指令"
                >
                  <Rocket className="w-3 h-3" />
                  移交 src/
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={handleDeleteUrlNode}
                className="p-1 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-[9px] transition"
                title="删除 URL 节点"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2 (URL nodes only): Constant-Size Crisp Browser Address Pill — readable even at 37% zoom! */}
        {node.source.type === 'url' && (
          <div className="glass-surface rounded-xl px-1.5 py-1 flex items-center gap-1">
            <button
              type="button"
              onClick={() => sendToBridge(node.id, { type: 'pinsight:history-back' })}
              className="p-1 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
              title="后退"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => sendToBridge(node.id, { type: 'pinsight:reload' })}
              className="p-1 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
              title="刷新"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() =>
                sendToBridge(node.id, {
                  type: 'pinsight:navigate',
                  url: node.source.type === 'url' ? node.source.startUrl : iframeSrc,
                })
              }
              className="p-1 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
              title="回到起始地址"
            >
              <Home className="w-3.5 h-3.5" />
            </button>
            <form onSubmit={handleAddressSubmit} className="flex-1 ml-0.5">
              <input
                type="text"
                value={addressDraft}
                onChange={(e) => setAddressDraft(e.target.value)}
                className="w-full px-2.5 py-0.5 text-[11.5px] font-mono bg-black/[0.035] hover:bg-black/[0.05] focus:bg-white border border-transparent focus:border-[#0D99FF]/60 rounded-lg text-zinc-700 focus:outline-none focus:ring-2 focus:ring-[#0D99FF]/15 transition"
              />
            </form>
          </div>
        )}
      </div>

      {/* Tactile Framer-Style Side Resize Grip Handles (subtle on hover) */}
      <div
        className="absolute top-0 -right-3 w-4 h-full cursor-ew-resize z-20 flex items-center justify-center opacity-0 group-hover/artboard:opacity-100 transition-opacity"
        onPointerDown={(e) => handleResizeDrag('right', e)}
      >
        <div className="w-1.5 h-16 rounded-full bg-zinc-400/60 hover:bg-[#0D99FF] transition-colors" />
      </div>
      <div
        className="absolute top-0 -left-3 w-4 h-full cursor-ew-resize z-20 flex items-center justify-center opacity-0 group-hover/artboard:opacity-100 transition-opacity"
        onPointerDown={(e) => handleResizeDrag('left', e)}
      >
        <div className="w-1.5 h-16 rounded-full bg-zinc-400/60 hover:bg-[#0D99FF] transition-colors" />
      </div>

      {/* Artboard Surface Card */}
      <div className={`rounded-[14px] bg-white overflow-hidden transition-shadow duration-200 ${frameStateClass}`}>
        {sameSiteWarning && (
          <div className="px-4 py-2 text-xs bg-amber-50 text-amber-800 border-b border-amber-200/70">
            ⚠️ 该 URL 与画布不同站点，浏览器 Storage Partitioning 可能导致登录态丢失，建议使用与 Vite 一致的地址。
          </div>
        )}
        {certHintVisible && (
          <div className="px-4 py-2 text-xs bg-sky-50 text-sky-800 border-b border-sky-200/70 flex items-center justify-between">
            <span>HTTPS 预览未响应？如使用自签名开发证书，请先在新标签页信任该源。</span>
            <a
              href={iframeSrc}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 underline font-medium"
            >
              打开信任 <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        )}

        {/* Iframe Container + Three-State Shield */}
        <div className="relative bg-white overflow-hidden" style={{ height: node.size.height }}>
          {mode === 'interactive' && (
            <div className="artboard-constant-pill absolute top-3.5 left-1/2 z-20 px-3 py-1.5 rounded-full bg-zinc-900/92 backdrop-blur-xl text-white text-[11.5px] shadow-[0_8px_24px_rgba(0,0,0,0.22)] flex items-center gap-2 whitespace-nowrap pointer-events-auto border border-white/12">
              <span className="w-1.5 h-1.5 rounded-full bg-[#0D99FF] shadow-[0_0_8px_#0D99FF]" />
              <span>交互中 · 按 Shift+Esc 退出 | 按 C 打图钉</span>
              <button
                type="button"
                onClick={() => setNodeMode(node.id, 'canvas')}
                className="px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[10.5px] font-medium transition"
              >
                退出
              </button>
            </div>
          )}

          <iframe
            ref={(el) => {
              iframeRef.current = el;
              registerIframe(node.id, el);
            }}
            name={`pinsight-node:${node.id}`}
            src={iframeSrc}
            className="w-full h-full border-0 block bg-white"
            title={title}
          />

          {/* Canvas mode transparent shield (allows direct pin click + double-click to interact) */}
          {mode === 'canvas' && (
            <div
              className="absolute inset-0 z-10 cursor-default"
              onClick={handleShieldClick}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setNodeMode(node.id, 'interactive');
              }}
            />
          )}
        </div>
      </div>

      {/* Promote to src/ Glass Modal (rendered via Portal outside scaled world transform) */}
      {promotePromptText !== null &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50 bg-zinc-950/20 backdrop-blur-[3px] flex items-center justify-center p-4"
            onClick={() => setPromotePromptText(null)}
          >
            <div
              className="w-full max-w-xl rounded-2xl glass-popover p-5 space-y-3.5 popover-enter"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl btn-obsidian flex items-center justify-center shrink-0">
                    <Rocket className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-[15px] font-semibold text-zinc-900 tracking-[-0.015em]">
                      移交落入真实工程 <code className="font-mono text-[13px] text-indigo-600">src/</code>
                    </h3>
                    <p className="text-xs text-zinc-500 mt-0.5">
                      {promoteCopied
                        ? '已自动复制到剪贴板，请直接粘贴到 DeepSeek Harness 对话框发送执行'
                        : '请点击下方按钮复制指令，粘贴到 DeepSeek Harness 对话框发送执行'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPromotePromptText(null)}
                  className="p-1.5 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <textarea
                readOnly
                rows={11}
                value={promotePromptText}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full rounded-xl bg-black/[0.03] border border-black/[0.08] p-3 text-[12px] font-mono leading-relaxed text-zinc-800 focus:outline-none focus:border-[#0D99FF] resize-none thin-scroll select-text"
              />

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-zinc-400">
                  落地完成后，点底部「+ 添加 URL」挂载真实路由继续精修
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPromotePromptText(null)}
                    className="px-3.5 py-1.5 text-xs font-medium rounded-xl text-zinc-600 hover:bg-black/[0.05] transition"
                  >
                    关闭
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyToClipboard(promotePromptText);
                      setPromoteCopied(ok);
                      if (ok) showToast('已重新复制到剪贴板');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-xl btn-obsidian transition"
                  >
                    {promoteCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> 已复制指令
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> 复制移交指令
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
