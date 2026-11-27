import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BridgeToCanvasMessage,
  CanvasToBridgeMessage,
} from '@pinsight/shared/browser';
import { DispatchOverlay } from './components/DispatchOverlay.js';
import { NodeFrame } from './components/NodeFrame.js';
import { PinPopover, clampPopoverPosition } from './components/PinPopover.js';
import { PinSidebar } from './components/PinSidebar.js';
import { Toolbar } from './components/Toolbar.js';
import { connectCanvasWs } from './lib/api.js';
import { useCanvasStore } from './store/canvas-store.js';
import { InfiniteViewport } from './viewport/InfiniteViewport.js';

export function App() {
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const variantMetas = useCanvasStore((s) => s.variantMetas);
  const pins = useCanvasStore((s) => s.pins);
  const nodeModes = useCanvasStore((s) => s.nodeModes);
  const activePopover = useCanvasStore((s) => s.activePopover);
  const isDragging = useCanvasStore((s) => s.isDragging);
  const authError = useCanvasStore((s) => s.authError);
  const toast = useCanvasStore((s) => s.toast);

  const hydrateInit = useCanvasStore((s) => s.hydrateInit);
  const upsertNode = useCanvasStore((s) => s.upsertNode);
  const removeNode = useCanvasStore((s) => s.removeNode);
  const setPins = useCanvasStore((s) => s.setPins);
  const setConnection = useCanvasStore((s) => s.setConnection);
  const updateErrors = useCanvasStore((s) => s.updateErrors);
  const setNodeMode = useCanvasStore((s) => s.setNodeMode);
  const exitAllModes = useCanvasStore((s) => s.exitAllModes);
  const setNodeCurrentUrl = useCanvasStore((s) => s.setNodeCurrentUrl);
  const setNodeReady = useCanvasStore((s) => s.setNodeReady);
  const setPinRects = useCanvasStore((s) => s.setPinRects);
  const setPendingScrollPin = useCanvasStore((s) => s.setPendingScrollPin);
  const setActivePopover = useCanvasStore((s) => s.setActivePopover);
  const showToast = useCanvasStore((s) => s.showToast);
  const setHarnessStatus = useCanvasStore((s) => s.setHarnessStatus);
  const applyDispatchResult = useCanvasStore((s) => s.applyDispatchResult);

  const iframeMapRef = useRef(new Map<string, HTMLIFrameElement>());
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const liveZoomRef = useRef(1);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [zoomCommand, setZoomCommand] = useState<{
    seq: number;
    targetZoom?: number;
    delta?: number;
  }>({ seq: 0 });
  const [drawerOpen, setDrawerOpen] = useState(true);

  const registerIframe = useCallback((nodeId: string, el: HTMLIFrameElement | null) => {
    if (el) {
      iframeMapRef.current.set(nodeId, el);
    } else {
      iframeMapRef.current.delete(nodeId);
    }
  }, []);

  const getExpectedOrigin = useCallback((nodeId: string): string | null => {
    const state = useCanvasStore.getState();
    const node = state.canvas.nodes[nodeId];
    if (!node) return null;
    try {
      const url =
        node.source.type === 'file'
          ? state.viteOrigin
          : new URL(node.source.startUrl).origin;
      return url || null;
    } catch {
      return null;
    }
  }, []);

  const sendToBridge = useCallback(
    (nodeId: string, msg: CanvasToBridgeMessage) => {
      const iframe = iframeMapRef.current.get(nodeId);
      const targetOrigin = getExpectedOrigin(nodeId);
      if (!iframe?.contentWindow || !targetOrigin) return;
      iframe.contentWindow.postMessage(msg, targetOrigin);
    },
    [getExpectedOrigin],
  );

  // Sync WebSocket connection
  useEffect(() => {
    return connectCanvasWs(
      (msg) => {
        if (msg.type === 'state:init') {
          hydrateInit(msg.payload as Parameters<typeof hydrateInit>[0]);
        } else if (msg.type === 'node:upserted') {
          const p = msg.payload as {
            node: (typeof nodes)[string];
            meta?: (typeof variantMetas)[string];
          };
          upsertNode(p.node, p.meta);
        } else if (msg.type === 'node:removed') {
          removeNode(msg.payload.nodeId);
        } else if (msg.type === 'pin:updated') {
          setPins(msg.payload.pins);
        } else if (msg.type === 'error:updated') {
          updateErrors(msg.payload as Parameters<typeof updateErrors>[0]);
        } else if (msg.type === 'harness:status') {
          setHarnessStatus(msg.payload);
        } else if (msg.type === 'harness:dispatch-result') {
          applyDispatchResult(msg.payload);
        }
      },
      (connected, authFailed) => {
        setConnection(
          connected,
          authFailed ? '画布服务已重启或缺少 Token，请从终端或 Agent 返回的最新链接重新打开。' : null,
        );
      },
    );
  }, [
    hydrateInit,
    upsertNode,
    removeNode,
    setPins,
    setConnection,
    updateErrors,
    setHarnessStatus,
    applyDispatchResult,
  ]);

  // Auto-dismiss toast
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => showToast(null), 3000);
    return () => clearTimeout(t);
  }, [toast, showToast]);

  // Push pins & mode changes to each node's Bridge
  useEffect(() => {
    const activePinId = activePopover?.kind === 'pin' ? activePopover.pinId : null;
    for (const nodeId of Object.keys(nodes)) {
      const nodePins = pins
        .filter((p) => p.nodeId === nodeId)
        .map((p, idx) => ({
          id: p.id,
          url: p.url,
          status: p.status,
          index: idx + 1,
          anchor: p.anchor,
        }));
      sendToBridge(nodeId, { type: 'pinsight:sync-pins', pins: nodePins, activePinId });
      sendToBridge(nodeId, { type: 'pinsight:set-mode', mode: nodeModes[nodeId] ?? 'canvas' });
    }
  }, [nodes, pins, nodeModes, activePopover, sendToBridge]);

  // Listen to Bridge postMessage with strict event.source + event.origin verification
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      let matchedNodeId: string | null = null;
      for (const [nodeId, iframeEl] of iframeMapRef.current.entries()) {
        if (iframeEl.contentWindow === event.source) {
          const expectedOrigin = getExpectedOrigin(nodeId);
          if (expectedOrigin && event.origin === expectedOrigin) {
            matchedNodeId = nodeId;
          }
          break;
        }
      }
      if (!matchedNodeId) return;

      const msg = event.data as BridgeToCanvasMessage | null;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'pinsight:ready': {
          setNodeReady(matchedNodeId, true);
          setNodeCurrentUrl(matchedNodeId, msg.url);
          const state = useCanvasStore.getState();
          const nodePins = state.pins
            .filter((p) => p.nodeId === matchedNodeId)
            .map((p, idx) => ({
              id: p.id,
              url: p.url,
              status: p.status,
              index: idx + 1,
              anchor: p.anchor,
            }));
          sendToBridge(matchedNodeId, { type: 'pinsight:sync-pins', pins: nodePins });
          sendToBridge(matchedNodeId, {
            type: 'pinsight:set-mode',
            mode: state.nodeModes[matchedNodeId] ?? 'canvas',
          });
          const pendingPin = state.pendingScrollPinIdByNode[matchedNodeId];
          if (pendingPin) {
            setPendingScrollPin(matchedNodeId, null);
            sendToBridge(matchedNodeId, { type: 'pinsight:scroll-to-pin', pinId: pendingPin });
          }
          break;
        }
        case 'pinsight:url-changed':
          setNodeCurrentUrl(matchedNodeId, msg.url);
          break;
        case 'pinsight:shortcut': {
          if (msg.shortcut === 'exit-mode') {
            exitAllModes();
          } else if (msg.shortcut === 'toggle-inspect') {
            const cur = useCanvasStore.getState().nodeModes[matchedNodeId] ?? 'canvas';
            setNodeMode(matchedNodeId, cur === 'inspect' ? 'interactive' : 'inspect');
          }
          break;
        }
        case 'pinsight:element-picked':
          setActivePopover({
            kind: 'draft',
            nodeId: matchedNodeId,
            url: msg.url,
            anchor: msg.anchor,
            clientX: msg.clientX,
            clientY: msg.clientY,
          });
          break;
        case 'pinsight:pin-clicked':
          setActivePopover({
            kind: 'pin',
            pinId: msg.pinId,
            nodeId: matchedNodeId,
            clientX: msg.clientX,
            clientY: msg.clientY,
          });
          break;
        case 'pinsight:pin-rects': {
          setPinRects(matchedNodeId, msg.rects);
          const pop = useCanvasStore.getState().activePopover;
          if (pop && pop.kind === 'pin' && pop.nodeId === matchedNodeId) {
            const found = msg.rects.find((r) => r.pinId === pop.pinId);
            if (found && found.anchorState === 'active') {
              const iframeEl = iframeMapRef.current.get(matchedNodeId);
              if (iframeEl && popoverRef.current) {
                const r = iframeEl.getBoundingClientRect();
                const pos = clampPopoverPosition(
                  r.left + found.clientX * liveZoomRef.current,
                  r.top + found.clientY * liveZoomRef.current,
                );
                popoverRef.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
              }
            }
          }
          break;
        }
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [
    getExpectedOrigin,
    sendToBridge,
    setNodeReady,
    setNodeCurrentUrl,
    exitAllModes,
    setNodeMode,
    setActivePopover,
    setPinRects,
    setPendingScrollPin,
  ]);

  // Canvas-side keyboard shortcuts (guarding editable inputs)
  useEffect(() => {
    const isEditable = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const t = el.tagName.toUpperCase();
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && e.shiftKey) {
        exitAllModes();
        return;
      }
      if (isEditable()) return;
      if ((e.key === 'c' || e.key === 'C') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const nodeIds = Object.keys(useCanvasStore.getState().canvas.nodes);
        if (nodeIds.length === 1) {
          const id = nodeIds[0];
          const cur = useCanvasStore.getState().nodeModes[id] ?? 'canvas';
          setNodeMode(id, cur === 'inspect' ? 'canvas' : 'inspect');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [exitAllModes, setNodeMode]);

  // Reposition active outer popover on 60FPS camera transform
  const handleCameraTransform = useCallback((cam: { x: number; y: number; zoom: number }) => {
    liveZoomRef.current = cam.zoom;
    const pop = useCanvasStore.getState().activePopover;
    if (!pop || !popoverRef.current) return;
    const iframeEl = iframeMapRef.current.get(pop.nodeId);
    if (!iframeEl) return;
    const rect = iframeEl.getBoundingClientRect();
    const pos = clampPopoverPosition(
      rect.left + pop.clientX * cam.zoom,
      rect.top + pop.clientY * cam.zoom,
    );
    popoverRef.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
  }, []);

  const getInitialPopoverScreenPos = () => {
    if (!activePopover) return { x: 100, y: 100 };
    const iframeEl = iframeMapRef.current.get(activePopover.nodeId);
    if (!iframeEl) return { x: 100, y: 100 };
    const rect = iframeEl.getBoundingClientRect();
    return {
      x: rect.left + activePopover.clientX * liveZoomRef.current,
      y: rect.top + activePopover.clientY * liveZoomRef.current,
    };
  };

  return (
    <div className={`relative w-full h-full overflow-hidden bg-[#ECEEF2] ${isDragging ? 'is-dragging' : ''}`}>
      {/* Full-bleed 100vw x 100vh Infinite Studio Canvas */}
      <InfiniteViewport
        onCameraTransform={handleCameraTransform}
        fitTrigger={fitTrigger}
        zoomCommand={zoomCommand}
      >
        {Object.values(nodes).map((node) => (
          <NodeFrame
            key={node.id}
            node={node}
            meta={variantMetas[node.id]}
            registerIframe={registerIframe}
            sendToBridge={sendToBridge}
          />
        ))}
      </InfiniteViewport>

      {/* Top-left floating pill + Bottom-center floating Dock */}
      <Toolbar
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((v) => !v)}
        onFitAll={() => setFitTrigger((v) => v + 1)}
        onZoomDelta={(delta) => setZoomCommand((c) => ({ seq: c.seq + 1, delta }))}
        onResetZoom={() => setZoomCommand((c) => ({ seq: c.seq + 1, targetZoom: 1 }))}
      />

      {/* Right Floating Frosted-Glass Pin Drawer */}
      <PinSidebar
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        sendToBridge={sendToBridge}
      />

      {authError && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-medium shadow-lg">
          {authError}
        </div>
      )}

      {activePopover && (
        <PinPopover
          popoverRef={popoverRef}
          initialScreenPos={getInitialPopoverScreenPos()}
        />
      )}

      <DispatchOverlay />

      {toast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-zinc-900/92 backdrop-blur-md text-xs font-medium text-white shadow-xl border border-white/10">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
