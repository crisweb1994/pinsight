import type { HmrPageBootPayload, HmrRuntimeErrorPayload } from '@pinsight/shared/browser';

export interface ViteHotLike {
  send: (event: string, payload: unknown) => void;
  on?: (event: string, cb: () => void) => void;
}

export function installErrorTap(options: {
  getNodeId: () => string | undefined;
  hot?: ViteHotLike;
}): () => void {
  const { getNodeId, hot } = options;
  let errorCountInWindow = 0;
  let windowStart = Date.now();
  const MAX_ERRORS_PER_SECOND = 10;

  const sendError = (
    kind: 'runtime' | 'console_error',
    message: string,
    stack?: string,
  ): void => {
    if (!hot) return;
    const now = Date.now();
    if (now - windowStart > 1000) {
      windowStart = now;
      errorCountInWindow = 0;
    }
    if (++errorCountInWindow > MAX_ERRORS_PER_SECOND) return;

    const payload: HmrRuntimeErrorPayload = {
      nodeId: getNodeId(),
      url: window.location.href,
      kind,
      message: message.slice(0, 1000),
      stack: stack?.slice(0, 2000),
      capturedAt: now,
    };
    hot.send('pinsight:runtime-error', payload);
  };

  const sendPageBoot = (): void => {
    if (!hot) return;
    const payload: HmrPageBootPayload = {
      nodeId: getNodeId(),
      url: window.location.href,
      bootedAt: Date.now(),
    };
    hot.send('pinsight:page-boot', payload);
  };

  const onError = (event: ErrorEvent): void => {
    const msg = event.message || (event.error instanceof Error ? event.error.message : 'Uncaught error');
    const stack = event.error instanceof Error ? event.error.stack : undefined;
    sendError('runtime', msg, stack);
  };

  const onRejection = (event: PromiseRejectionEvent): void => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    const stack = reason instanceof Error ? reason.stack : undefined;
    sendError('runtime', msg, stack);
  };

  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    originalConsoleError.apply(console, args);
    const msg = args
      .map((a) => (a instanceof Error ? a.message : typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ');
    const errObj = args.find((a) => a instanceof Error) as Error | undefined;
    sendError('console_error', msg, errObj?.stack);
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  hot?.on?.('vite:afterUpdate', sendPageBoot);
  sendPageBoot();

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    console.error = originalConsoleError;
  };
}
