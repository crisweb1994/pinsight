import React, { useState } from 'react';
import { type CanvasToBridgeMessage, normalizeUrl } from '@pinsight/shared/browser';
import type { PinStatus } from '@pinsight/shared';
import { MapPin, MessageSquare, PanelRightClose } from 'lucide-react';
import { useCanvasStore } from '../store/canvas-store.js';

export interface PinSidebarProps {
  open: boolean;
  onClose: () => void;
  sendToBridge: (nodeId: string, msg: CanvasToBridgeMessage) => void;
}

const DOT_COLOR: Record<PinStatus, string> = {
  open: 'bg-red-500',
  fixed: 'bg-amber-500',
  resolved: 'bg-emerald-500',
};

export function PinSidebar({ open, onClose, sendToBridge }: PinSidebarProps) {
  const pins = useCanvasStore((s) => s.pins);
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const variantMetas = useCanvasStore((s) => s.variantMetas);
  const viteOrigin = useCanvasStore((s) => s.viteOrigin);
  const nodeCurrentUrls = useCanvasStore((s) => s.nodeCurrentUrls);
  const setPendingScrollPin = useCanvasStore((s) => s.setPendingScrollPin);
  const [filter, setFilter] = useState<PinStatus | 'all'>('open');

  if (!open) return null;

  const visiblePins = pins.filter((p) => filter === 'all' || p.status === filter);
  const counts = {
    open: pins.filter((p) => p.status === 'open').length,
    fixed: pins.filter((p) => p.status === 'fixed').length,
    resolved: pins.filter((p) => p.status === 'resolved').length,
  };

  const getNodeUrl = (nodeId: string): string => {
    if (nodeCurrentUrls[nodeId]) return nodeCurrentUrls[nodeId];
    const node = nodes[nodeId];
    if (!node) return '';
    return node.source.type === 'file'
      ? `${viteOrigin}/__pinsight/${node.source.topic}/${node.source.variant}`
      : node.source.startUrl;
  };

  const getNodeLabel = (nodeId: string): string => {
    const node = nodes[nodeId];
    if (!node) return nodeId;
    if (node.source.type === 'file') {
      return variantMetas[nodeId]?.title ?? `${node.source.topic}/${node.source.variant}`;
    }
    return node.source.title ?? node.source.startUrl;
  };

  const handlePinSelect = (pin: (typeof pins)[number]) => {
    const curUrl = getNodeUrl(pin.nodeId);
    if (normalizeUrl(curUrl) !== normalizeUrl(pin.url)) {
      setPendingScrollPin(pin.nodeId, pin.id);
      sendToBridge(pin.nodeId, { type: 'pinsight:navigate', url: pin.url });
    } else {
      sendToBridge(pin.nodeId, { type: 'pinsight:scroll-to-pin', pinId: pin.id });
    }
  };

  const formatRouteBadge = (rawUrl: string): string => {
    try {
      const u = new URL(rawUrl);
      return `${u.pathname}${u.search}`;
    } catch {
      return rawUrl;
    }
  };

  return (
    /* Compact adaptive-height frosted-glass inspector — never a giant empty white slab */
    <aside className="fixed top-4 right-4 w-[296px] max-h-[calc(100vh-32px)] z-30 rounded-2xl glass-surface flex flex-col overflow-hidden">
      {/* Header + Segmented Filter */}
      <div className="px-3.5 pt-3 pb-2.5 border-b border-black/[0.06]">
        <div className="flex items-center justify-between mb-2.5">
          <div className="flex items-center gap-1.5">
            <MessageSquare className="w-3.5 h-3.5 text-zinc-500" />
            <h2 className="text-[12.5px] font-semibold text-zinc-900 tracking-[-0.01em]">
              图钉批注
            </h2>
            <span className="text-[10.5px] font-mono font-medium px-1.5 py-0.5 rounded-full bg-black/[0.05] text-zinc-600 tabular-nums leading-none">
              {visiblePins.length}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-zinc-400 hover:text-zinc-700 hover:bg-black/[0.05] rounded-lg transition"
            title="收起图钉抽屉"
          >
            <PanelRightClose className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Crisp Segmented Control with Live Counts */}
        <div className="grid grid-cols-4 gap-0.5 bg-black/[0.045] p-0.5 rounded-xl">
          {(['open', 'fixed', 'resolved', 'all'] as const).map((tab) => {
            const count = tab === 'all' ? pins.length : counts[tab];
            return (
              <button
                key={tab}
                type="button"
                onClick={() => setFilter(tab)}
                className={`py-1 text-[11px] rounded-[9px] font-medium capitalize transition flex items-center justify-center gap-1 ${
                  filter === tab
                    ? 'bg-white text-zinc-900 shadow-[0_1px_2px_rgba(15,23,42,0.08)]'
                    : 'text-zinc-500 hover:text-zinc-800'
                }`}
              >
                <span>{tab}</span>
                {count > 0 && tab !== 'all' && (
                  <span className="text-[9.5px] font-mono opacity-60 tabular-nums">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Recessed Inner List Well */}
      <div className="flex-1 min-h-[160px] overflow-y-auto thin-scroll p-2 space-y-1.5 bg-black/[0.015]">
        {visiblePins.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-9 text-center px-4">
            <div className="w-8 h-8 rounded-xl bg-white shadow-xs ring-1 ring-black/[0.06] flex items-center justify-center mb-2">
              <MessageSquare className="w-3.5 h-3.5 text-zinc-400" />
            </div>
            <div className="text-[12px] font-medium text-zinc-700">
              暂无 {filter === 'all' ? '' : filter} 图钉
            </div>
            <div className="text-[11px] text-zinc-400 mt-0.5">
              按 <span className="kbd-cap mx-0.5">C</span> 在画板任意元素落钉
            </div>
          </div>
        ) : (
          visiblePins.map((pin, idx) => {
            const curUrl = getNodeUrl(pin.nodeId);
            const isDifferentRoute =
              Boolean(curUrl) && normalizeUrl(curUrl) !== normalizeUrl(pin.url);
            const firstMsg = pin.messages[0]?.content ?? '';
            return (
              <button
                key={pin.id}
                type="button"
                onClick={() => handlePinSelect(pin)}
                className="w-full text-left p-2.5 rounded-xl bg-white/85 hover:bg-white ring-1 ring-black/[0.055] hover:ring-black/[0.12] shadow-[0_1px_2px_rgba(15,23,42,0.03)] hover:shadow-[0_4px_12px_rgba(15,23,42,0.06)] transition space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${DOT_COLOR[pin.status]}`} />
                    <span className="text-[11px] font-medium text-zinc-500 truncate">
                      {getNodeLabel(pin.nodeId)}
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-zinc-400 shrink-0 tabular-nums">
                    #{idx + 1} · {pin.status}
                  </span>
                </div>

                <div className="text-[12.5px] text-zinc-800 leading-snug line-clamp-2">
                  {firstMsg}
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  {isDifferentRoute ? (
                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-sky-50 text-sky-700 ring-1 ring-inset ring-sky-500/20 font-mono">
                      <MapPin className="w-2.5 h-2.5" /> {formatRouteBadge(pin.url)}
                    </span>
                  ) : (
                    <span className="text-[10px] text-zinc-400">
                      {pin.messages.length} 条对话
                    </span>
                  )}
                  {pin.reopenCount > 0 && (
                    <span className="text-[10px] font-medium text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded-full">
                      打回 {pin.reopenCount}
                    </span>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Subtle Keyboard Shortcut Hint Footer */}
      <div className="px-3 py-2 border-t border-black/[0.06] bg-white/60 flex items-center justify-between text-[10.5px] text-zinc-400">
        <span className="inline-flex items-center gap-1">
          <span className="kbd-cap">C</span> 打点
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="kbd-cap">⇧Esc</span> 退出交互
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="kbd-cap">Space</span> 平移
        </span>
      </div>
    </aside>
  );
}
