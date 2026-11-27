import type { DispatchPayload, HarnessConnectionStatus } from '@pinsight/shared/browser';
import { ApiHttpError, dispatchToHarness } from './api.js';
import { useCanvasStore } from '../store/canvas-store.js';

export interface ExecuteDispatchOptions {
  payload: DispatchPayload;
  label: string;
  onFallbackCopy?: () => Promise<void> | void;
}

export async function executeHarnessDispatch(
  options: ExecuteDispatchOptions,
): Promise<boolean> {
  const store = useCanvasStore.getState();
  const { payload, label } = options;

  store.upsertPendingDispatch({
    requestId: payload.requestId,
    payload,
    label,
    status: 'sending',
    updatedAt: Date.now(),
  });

  try {
    const res = await dispatchToHarness(payload);
    useCanvasStore.getState().upsertPendingDispatch({
      requestId: payload.requestId,
      payload,
      label,
      status: res.ok ? 'succeeded' : 'failed',
      sessionId: res.sessionId,
      queued: res.queued,
      error: res.error,
      updatedAt: Date.now(),
    });
    if (res.ok) {
      useCanvasStore
        .getState()
        .showToast(
          `⚡ 已直投至 DSH${res.sessionId ? `（${res.sessionId}）` : ''}${res.queued ? ' · 会话忙碌已排队' : ''}`,
        );
      // Auto-clear succeeded indicator after brief period
      if (typeof window !== 'undefined') {
        window.setTimeout(() => {
          const cur = useCanvasStore.getState().pendingDispatches[payload.requestId];
          if (cur?.status === 'succeeded') {
            useCanvasStore.getState().dismissPendingDispatch(payload.requestId);
          }
        }, 4000);
      }
      return true;
    }
    useCanvasStore.getState().showToast(`直投失败：${res.error ?? '未知错误'}`);
    return false;
  } catch (err) {
    if (err instanceof ApiHttpError) {
      if (err.status === 409 && Array.isArray(err.body.candidates)) {
        // Multi-candidate disambiguation: reuse the exact same requestId on selection
        useCanvasStore.getState().dismissPendingDispatch(payload.requestId);
        useCanvasStore.getState().setAmbiguousDispatch({
          payload,
          label,
          candidates: err.body.candidates as HarnessConnectionStatus[],
        });
        return false;
      }

      if (err.status === 504 || err.code === 'DISPATCH_TIMEOUT') {
        useCanvasStore.getState().upsertPendingDispatch({
          requestId: payload.requestId,
          payload,
          label,
          status: 'unknown',
          error: '等待 DSH 回执超时（状态未知），可等待自动更新或安全重试',
          updatedAt: Date.now(),
        });
        useCanvasStore
          .getState()
          .showToast('⏱️ 直投确认超时，状态未知；收到回执将自动更新或可点击重试');
        return false;
      }

      useCanvasStore.getState().upsertPendingDispatch({
        requestId: payload.requestId,
        payload,
        label,
        status: 'failed',
        error: err.message,
        updatedAt: Date.now(),
      });
      useCanvasStore.getState().showToast(`直投未完成：${err.message}`);
      if (
        options.onFallbackCopy &&
        (err.status === 502 || err.status === 503 || err.status === 422)
      ) {
        await options.onFallbackCopy();
      }
      return false;
    }

    const message = err instanceof Error ? err.message : '直投请求异常';
    useCanvasStore.getState().upsertPendingDispatch({
      requestId: payload.requestId,
      payload,
      label,
      status: 'failed',
      error: message,
      updatedAt: Date.now(),
    });
    useCanvasStore.getState().showToast(`直投失败：${message}`);
    return false;
  }
}
