import React, { useState } from 'react';
import { CheckCircle2, Code2, Copy, RotateCcw, Send, Trash2, X, Zap } from 'lucide-react';
import { apiFetch, createDispatchRequestId } from '../lib/api.js';
import { copyToClipboard } from '../lib/clipboard.js';
import { executeHarnessDispatch } from '../lib/dispatch.js';
import { formatPinsMarkdown } from '../prompts/templates.js';
import { useCanvasStore } from '../store/canvas-store.js';

export interface PinPopoverProps {
  popoverRef: React.RefObject<HTMLDivElement | null>;
  initialScreenPos: { x: number; y: number };
}

export function clampPopoverPosition(
  rawX: number,
  rawY: number,
  popoverW = 344,
  popoverH = 330,
): { x: number; y: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const x = rawX + popoverW + 18 > vw ? Math.max(16, rawX - popoverW - 18) : Math.max(16, rawX + 18);
  const y = rawY + popoverH + 18 > vh ? Math.max(64, vh - popoverH - 24) : Math.max(64, rawY - 14);
  return { x, y };
}

const STATUS_STYLE: Record<'open' | 'fixed' | 'resolved', { pill: string; dot: string; label: string }> = {
  open: {
    pill: 'bg-red-50/90 text-red-700 ring-1 ring-inset ring-red-500/20',
    dot: 'bg-red-500',
    label: 'open',
  },
  fixed: {
    pill: 'bg-amber-50/90 text-amber-700 ring-1 ring-inset ring-amber-500/20',
    dot: 'bg-amber-500',
    label: 'fixed',
  },
  resolved: {
    pill: 'bg-emerald-50/90 text-emerald-700 ring-1 ring-inset ring-emerald-500/20',
    dot: 'bg-emerald-500',
    label: 'resolved',
  },
};

function formatTime(ts: number): string {
  try {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function PinPopover({ popoverRef, initialScreenPos }: PinPopoverProps) {
  const activePopover = useCanvasStore((s) => s.activePopover);
  const pins = useCanvasStore((s) => s.pins);
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const variantMetas = useCanvasStore((s) => s.variantMetas);
  const harness = useCanvasStore((s) => s.harness);
  const setActivePopover = useCanvasStore((s) => s.setActivePopover);
  const setNodeMode = useCanvasStore((s) => s.setNodeMode);
  const showToast = useCanvasStore((s) => s.showToast);

  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dispatching, setDispatching] = useState(false);

  if (!activePopover) return null;

  const clamped = clampPopoverPosition(initialScreenPos.x, initialScreenPos.y);

  const node = nodes[activePopover.nodeId];
  const nodeLabel =
    node?.source.type === 'file'
      ? variantMetas[node.id]?.title ?? `${node.source.topic}/${node.source.variant}`
      : node?.source.title ?? activePopover.nodeId;

  if (activePopover.kind === 'draft') {
    const handleCreate = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!text.trim() || submitting) return;
      setSubmitting(true);
      try {
        const res = await apiFetch<{ pin: (typeof pins)[number] }>('/api/v1/pins', {
          method: 'POST',
          body: JSON.stringify({
            nodeId: activePopover.nodeId,
            url: activePopover.url,
            anchor: activePopover.anchor,
            message: text.trim(),
          }),
        });
        setText('');
        setNodeMode(activePopover.nodeId, 'canvas');
        setActivePopover({
          kind: 'pin',
          pinId: res.pin.id,
          nodeId: activePopover.nodeId,
          clientX: activePopover.clientX,
          clientY: activePopover.clientY,
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : '创建图钉失败');
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div
        ref={popoverRef}
        className="fixed top-0 left-0 z-50 w-[340px] rounded-2xl glass-popover p-3.5 text-[14px] text-zinc-900 popover-enter"
        style={{ transform: `translate3d(${clamped.x}px, ${clamped.y}px, 0)` }}
      >
        <div className="flex items-center justify-between mb-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.5)]" />
            <span className="text-[12.5px] font-semibold text-zinc-900">新建图钉</span>
            <span className="text-[11px] text-zinc-400 truncate">· {nodeLabel}</span>
          </div>
          <button
            type="button"
            aria-label="关闭气泡"
            onClick={() => setActivePopover(null)}
            className="p-1 text-zinc-400 hover:text-zinc-700 hover:bg-black/[0.05] rounded-lg transition"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <form onSubmit={handleCreate} className="space-y-2.5">
          <textarea
            autoFocus
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="描述需要修改的样式、交互或问题..."
            className="w-full rounded-xl bg-black/[0.03] border border-black/[0.08] px-3 py-2 text-[13px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:bg-white focus:border-[#0D99FF] focus:ring-2 focus:ring-[#0D99FF]/15 resize-none transition"
          />
          <div className="flex items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1 text-[10.5px] font-mono text-zinc-400 truncate max-w-[165px]"
              title={activePopover.anchor.cssSelector}
            >
              <Code2 className="w-3 h-3 shrink-0" />
              {activePopover.anchor.cssSelector}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setActivePopover(null)}
                className="px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg text-zinc-600 hover:bg-black/[0.05] transition"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!text.trim() || submitting}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-[11.5px] font-medium rounded-lg btn-obsidian disabled:opacity-40 transition"
              >
                <Send className="w-3 h-3" /> 创建图钉
              </button>
            </div>
          </div>
        </form>
      </div>
    );
  }

  const pin = pins.find((p) => p.id === activePopover.pinId);
  if (!pin) return null;

  const badge = STATUS_STYLE[pin.status];

  const handleResolve = async () => {
    await apiFetch(`/api/v1/pins/${encodeURIComponent(pin.id)}/resolve`, { method: 'POST' });
    showToast('图钉已验收关闭');
  };

  const handleReopen = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || submitting) return;
    setSubmitting(true);
    try {
      await apiFetch(`/api/v1/pins/${encodeURIComponent(pin.id)}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ message: text.trim() }),
      });
      setText('');
      showToast('已打回重开，等待 Agent 继续修复');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    await apiFetch(`/api/v1/pins/${encodeURIComponent(pin.id)}`, { method: 'DELETE' });
    setActivePopover(null);
    showToast('已删除图钉');
  };

  const handleCopyOne = async () => {
    const md = formatPinsMarkdown([pin], nodes, variantMetas);
    const ok = await copyToClipboard(md);
    await apiFetch('/api/v1/events', {
      method: 'POST',
      body: JSON.stringify({
        ts: Date.now(),
        type: 'pin_copied',
        pinIds: [pin.id],
        nodeId: pin.nodeId,
      }),
    }).catch(() => undefined);
    showToast(ok ? '已复制该图钉 Markdown' : '剪贴板写入受限，请检查浏览器权限');
  };

  const handleDispatchOne = async () => {
    if (pin.status !== 'open' || dispatching) return;
    setDispatching(true);
    try {
      await executeHarnessDispatch({
        payload: {
          requestId: createDispatchRequestId(),
          kind: 'pins',
          pinIds: [pin.id],
          nodeId: pin.nodeId,
        },
        label: `直投图钉 ${pin.id}`,
        onFallbackCopy: handleCopyOne,
      });
    } finally {
      setDispatching(false);
    }
  };

  return (
    <div
      ref={popoverRef}
      className="fixed top-0 left-0 z-50 w-[348px] max-h-[450px] flex flex-col rounded-2xl glass-popover text-[14px] text-zinc-900 overflow-hidden popover-enter"
      style={{ transform: `translate3d(${clamped.x}px, ${clamped.y}px, 0)` }}
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-black/[0.06] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[10.5px] font-semibold rounded-full ${badge.pill}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${badge.dot}`} />
            {badge.label}
          </span>
          <span className="text-[11.5px] font-medium text-zinc-500 truncate">{nodeLabel}</span>
          {pin.reopenCount > 0 && (
            <span className="text-[10.5px] font-medium text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded-full shrink-0">
              打回 {pin.reopenCount} 次
            </span>
          )}
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          {harness.connected && pin.status === 'open' && (
            <button
              type="button"
              disabled={dispatching}
              onClick={handleDispatchOne}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50 transition mr-0.5"
              title="一键直投该图钉至 DeepSeek Harness"
            >
              <Zap className="w-3 h-3" />
              {dispatching ? '投递中' : '直投'}
            </button>
          )}
          <button
            type="button"
            onClick={handleCopyOne}
            className="p-1.5 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
            title="复制 Markdown"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
          {pin.status !== 'fixed' && (
            <button
              type="button"
              onClick={handleDelete}
              className="p-1.5 text-zinc-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
              title="删除图钉"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-label="关闭气泡"
            onClick={() => setActivePopover(null)}
            className="p-1.5 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg transition"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Thread */}
      <div className="p-3.5 overflow-y-auto thin-scroll space-y-3 flex-1">
        {pin.messages.map((m) => (
          <div key={m.id} className="flex items-start gap-2.5">
            <div
              className={`w-6 h-6 rounded-full flex items-center justify-center text-[9.5px] font-bold shrink-0 mt-0.5 shadow-xs ${
                m.role === 'agent'
                  ? 'bg-gradient-to-b from-indigo-500 to-violet-600 text-white'
                  : 'bg-gradient-to-b from-zinc-700 to-zinc-900 text-white'
              }`}
            >
              {m.role === 'agent' ? 'AI' : 'ME'}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="font-semibold text-zinc-700">
                  {m.role === 'agent' ? 'Agent' : 'Human'}
                </span>
                <span className="text-[10px] font-mono text-zinc-400 tabular-nums">
                  {formatTime(m.createdAt)}
                </span>
              </div>
              <div
                className={`text-[13px] leading-relaxed whitespace-pre-wrap break-words rounded-xl px-3 py-2 ${
                  m.role === 'agent'
                    ? 'bg-indigo-50/75 text-zinc-800 ring-1 ring-inset ring-indigo-500/15'
                    : 'bg-black/[0.035] text-zinc-800'
                }`}
              >
                {m.content}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Review Actions */}
      {(pin.status === 'fixed' || pin.status === 'resolved') && (
        <div className="px-3.5 py-3 border-t border-black/[0.06] bg-black/[0.015] space-y-2">
          {pin.status === 'fixed' && (
            <button
              type="button"
              onClick={handleResolve}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-600 hover:from-emerald-600 hover:to-emerald-700 text-white shadow-[0_1px_2px_rgba(16,185,129,0.3),inset_0_1px_0_rgba(255,255,255,0.2)] transition"
            >
              <CheckCircle2 className="w-4 h-4" /> 确认验收关闭 (Resolved)
            </button>
          )}

          <form onSubmit={handleReopen} className="flex gap-1.5">
            <input
              type="text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={pin.status === 'fixed' ? '未修好？输入打回原因...' : '输入原因重开...'}
              className="flex-1 px-3 py-1.5 text-xs rounded-xl bg-white border border-black/[0.1] text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:border-[#0D99FF] focus:ring-2 focus:ring-[#0D99FF]/15"
            />
            <button
              type="submit"
              disabled={!text.trim() || submitting}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 ring-1 ring-inset ring-rose-500/20 disabled:opacity-40 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> 打回
            </button>
          </form>
        </div>
      )}

      {/* Subtle Secondary Selector Footer */}
      <div className="px-3.5 py-1.5 bg-black/[0.02] border-t border-black/[0.05] flex items-center justify-between gap-2 text-[10.5px] font-mono text-zinc-400">
        <span className="inline-flex items-center gap-1 truncate" title={pin.anchor.cssSelector}>
          <Code2 className="w-3 h-3 shrink-0" />
          {pin.anchor.cssSelector}
        </span>
        <span className="shrink-0 opacity-75">{pin.id}</span>
      </div>
    </div>
  );
}
