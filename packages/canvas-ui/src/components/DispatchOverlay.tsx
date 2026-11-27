import React from 'react';
import { AlertCircle, CheckCircle2, Clock, RefreshCw, X, Zap } from 'lucide-react';
import { executeHarnessDispatch } from '../lib/dispatch.js';
import { useCanvasStore } from '../store/canvas-store.js';

export function DispatchOverlay() {
  const pendingDispatches = useCanvasStore((s) => s.pendingDispatches);
  const ambiguousDispatch = useCanvasStore((s) => s.ambiguousDispatch);
  const dismissPendingDispatch = useCanvasStore((s) => s.dismissPendingDispatch);
  const setAmbiguousDispatch = useCanvasStore((s) => s.setAmbiguousDispatch);

  const visiblePending = Object.values(pendingDispatches).filter(
    (d) => d.status === 'unknown' || d.status === 'failed' || d.status === 'sending',
  );

  return (
    <>
      {/* Pending / Unknown Timeout Status Banner (Top-Center) */}
      {visiblePending.length > 0 && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-40 flex flex-col gap-1.5 max-w-md w-[calc(100vw-32px)]">
          {visiblePending.map((item) => (
            <div
              key={item.requestId}
              className={`px-3 py-2 rounded-xl backdrop-blur-xl shadow-md ring-1 flex items-center justify-between gap-2 text-xs ${
                item.status === 'unknown'
                  ? 'bg-amber-50/95 text-amber-900 ring-amber-400/40'
                  : item.status === 'failed'
                    ? 'bg-rose-50/95 text-rose-900 ring-rose-400/40'
                    : 'bg-zinc-900/90 text-white ring-white/15'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {item.status === 'unknown' ? (
                  <Clock className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                ) : item.status === 'failed' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-600" />
                ) : (
                  <Zap className="w-3.5 h-3.5 shrink-0 text-amber-300 animate-pulse" />
                )}
                <div className="min-w-0">
                  <div className="font-medium truncate">{item.label}</div>
                  {item.error && (
                    <div className="text-[11px] opacity-80 truncate" title={item.error}>
                      {item.error}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {item.status === 'unknown' && (
                  <button
                    type="button"
                    onClick={() =>
                      void executeHarnessDispatch({
                        // Reuse the exact same requestId for safe idempotent retry
                        payload: item.payload,
                        label: item.label,
                      })
                    }
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-medium transition"
                  >
                    <RefreshCw className="w-3 h-3" /> 重试
                  </button>
                )}
                {item.status !== 'sending' && (
                  <button
                    type="button"
                    aria-label="关闭提示"
                    onClick={() => dismissPendingDispatch(item.requestId)}
                    className="p-1 rounded-lg hover:bg-black/[0.06] transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 409 Multi-Candidate Target Picker Modal */}
      {ambiguousDispatch && (
        <div
          className="fixed inset-0 z-50 bg-zinc-950/25 backdrop-blur-[3px] flex items-center justify-center p-4"
          onClick={() => setAmbiguousDispatch(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl glass-popover p-5 space-y-3.5 popover-enter"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold text-zinc-900">
                  选择直投目标 DSH 实例
                </h3>
                <p className="text-xs text-zinc-500 mt-0.5">
                  检测到多个可用的 DeepSeek Harness 连接，请选择要接收「{ambiguousDispatch.label}」的实例：
                </p>
              </div>
              <button
                type="button"
                aria-label="取消选择"
                onClick={() => setAmbiguousDispatch(null)}
                className="p-1 text-zinc-400 hover:text-zinc-800 hover:bg-black/[0.05] rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 max-h-64 overflow-y-auto thin-scroll">
              {ambiguousDispatch.candidates.map((conn) => (
                <button
                  key={conn.clientId}
                  type="button"
                  onClick={() => {
                    const nextPayload = {
                      ...ambiguousDispatch.payload,
                      targetClientId: conn.clientId,
                    };
                    const label = ambiguousDispatch.label;
                    setAmbiguousDispatch(null);
                    void executeHarnessDispatch({ payload: nextPayload, label });
                  }}
                  className="w-full text-left p-3 rounded-xl border border-black/[0.08] bg-white/80 hover:bg-indigo-50/70 hover:border-indigo-400/50 transition space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900">
                      <CheckCircle2 className="w-3.5 h-3.5 text-indigo-600" />
                      DSH ({conn.mode})
                    </span>
                    <span className="text-[10.5px] font-mono text-zinc-400">
                      {conn.clientId.slice(0, 8)}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-600">
                    {conn.sessions.length > 0
                      ? `已匹配 ${conn.sessions.length} 个会话：${conn.sessions
                          .slice(0, 2)
                          .map((s) => s.title || s.sessionId.slice(0, 8))
                          .join('、')}`
                      : conn.canCreateSession
                        ? '当前无匹配会话（将在该实例中自动新建）'
                        : '当前无匹配会话'}
                  </div>
                </button>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setAmbiguousDispatch(null)}
                className="px-3.5 py-1.5 text-xs font-medium rounded-xl text-zinc-600 hover:bg-black/[0.05] transition"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
