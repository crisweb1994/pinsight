import type {
  BridgeToCanvasMessage,
  CanvasToBridgeMessage,
} from '@pinsight/shared/browser';
import { installErrorTap, type ViteHotLike } from './error-tap.js';
import { ElementInspector } from './inspector.js';
import { installNavAndKeyTap } from './nav-key-tap.js';
import { PinOverlayLayer } from './pin-layer.js';

export * from './anchor.js';
export * from './inspector.js';
export * from './pin-layer.js';
export * from './error-tap.js';
export * from './nav-key-tap.js';

declare const __PINSIGHT_BRIDGE_CONFIG__: { canvasOrigin: string } | undefined;

export function resolveCurrentNodeId(): string | undefined {
  const nameMatch = /^pinsight-node:(.+)$/.exec(window.name ?? '');
  if (nameMatch) return nameMatch[1];
  const pathMatch = /\/__pinsight\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)/.exec(
    window.location.pathname,
  );
  if (pathMatch) return `file:${pathMatch[1]}/${pathMatch[2]}`;
  return undefined;
}

export interface BridgeHandle {
  destroy: () => void;
  getNodeId: () => string | undefined;
}

export function initBridge(options?: {
  canvasOrigin?: string;
  hot?: ViteHotLike;
}): BridgeHandle {
  const injectedOrigin =
    typeof __PINSIGHT_BRIDGE_CONFIG__ !== 'undefined' ? __PINSIGHT_BRIDGE_CONFIG__?.canvasOrigin : undefined;
  const canvasOrigin = options?.canvasOrigin ?? injectedOrigin;
  const hot =
    options?.hot ??
    ((import.meta as unknown as { hot?: ViteHotLike }).hot ?? undefined);

  const getNodeId = () => resolveCurrentNodeId();

  const postToCanvas = (msg: BridgeToCanvasMessage): void => {
    if (!canvasOrigin || window.parent === window) return;
    window.parent.postMessage(msg, canvasOrigin);
  };

  const cleanupErrorTap = installErrorTap({ getNodeId, hot });

  let pinLayer: PinOverlayLayer | null = null;
  let inspector: ElementInspector | null = null;

  const ensureUiMounted = () => {
    if (pinLayer) return;
    pinLayer = new PinOverlayLayer(
      (pinId, clientX, clientY) => {
        postToCanvas({ type: 'pinsight:pin-clicked', pinId, clientX, clientY });
      },
      (rects) => {
        postToCanvas({ type: 'pinsight:pin-rects', url: window.location.href, rects });
      },
    );
    inspector = new ElementInspector(pinLayer.host, pinLayer.shadowRoot, (picked) => {
      postToCanvas({
        type: 'pinsight:element-picked',
        nodeId: getNodeId(),
        url: window.location.href,
        anchor: picked.anchor,
        clientX: picked.clientX,
        clientY: picked.clientY,
      });
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', ensureUiMounted, { once: true });
  } else {
    ensureUiMounted();
  }

  const cleanupNavKey = installNavAndKeyTap({
    onUrlChanged: (url) => {
      pinLayer?.rebuildVisiblePins();
      postToCanvas({ type: 'pinsight:url-changed', nodeId: getNodeId(), url });
    },
    onShortcut: (shortcut) => {
      postToCanvas({ type: 'pinsight:shortcut', shortcut });
    },
  });

  const handleMessage = (event: MessageEvent) => {
    if (!canvasOrigin) return;
    if (event.source !== window.parent || event.origin !== canvasOrigin) return;
    const msg = event.data as CanvasToBridgeMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    ensureUiMounted();

    switch (msg.type) {
      case 'pinsight:set-mode':
        inspector?.setEnabled(msg.mode === 'inspect');
        break;
      case 'pinsight:sync-pins':
        pinLayer?.syncPins(msg.pins, msg.activePinId);
        break;
      case 'pinsight:highlight-pin':
        pinLayer?.setActivePin(msg.pinId);
        break;
      case 'pinsight:navigate':
        if (msg.url) {
          window.location.assign(msg.url);
        }
        break;
      case 'pinsight:history-back':
        window.history.back();
        break;
      case 'pinsight:reload':
        window.location.reload();
        break;
      case 'pinsight:scroll-to-pin':
        pinLayer?.scrollToPinWithRetry(msg.pinId);
        break;
    }
  };

  window.addEventListener('message', handleMessage);
  postToCanvas({ type: 'pinsight:ready', nodeId: getNodeId(), url: window.location.href });

  return {
    getNodeId,
    destroy: () => {
      window.removeEventListener('message', handleMessage);
      cleanupNavKey();
      cleanupErrorTap();
      inspector?.destroy();
      pinLayer?.destroy();
    },
  };
}

// Auto-initialize when loaded as virtual script in a real browser environment
if (
  typeof window !== 'undefined' &&
  typeof __PINSIGHT_BRIDGE_CONFIG__ !== 'undefined' &&
  __PINSIGHT_BRIDGE_CONFIG__?.canvasOrigin
) {
  initBridge();
}
