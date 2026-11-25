export type PinStatus = 'open' | 'fixed' | 'resolved';
export type AnchorState = 'active' | 'hidden' | 'detached';
export type NodeMode = 'canvas' | 'interactive' | 'inspect';

export interface PinAnchor {
  cssSelector: string;
  textSignature?: string;
  relX: number;
  relY: number;
  viewport: { width: number; height: number };
  outerHtmlSnippet: string;
  pinId?: string;
  thumbnailPath?: string;
}

export interface PinMessage {
  id: string;
  role: 'human' | 'agent';
  content: string;
  createdAt: number;
}

export interface SpatialPin {
  id: string;
  nodeId: string;
  url: string;
  capturedAt: number;
  snapshotId?: string;
  status: PinStatus;
  reopenCount: number;
  anchorState: AnchorState;
  anchor: PinAnchor;
  messages: PinMessage[];
  createdAt: number;
  updatedAt: number;
}

export interface PinViewportRect {
  pinId: string;
  clientX: number;
  clientY: number;
  anchorState: AnchorState;
  status: PinStatus;
  index: number;
}

export interface BridgePinSyncItem {
  id: string;
  url: string;
  status: PinStatus;
  index: number;
  anchor: PinAnchor;
}

export type BridgeToCanvasMessage =
  | { type: 'pinsight:ready'; nodeId?: string; url: string }
  | { type: 'pinsight:url-changed'; nodeId?: string; url: string }
  | { type: 'pinsight:shortcut'; shortcut: 'exit-mode' | 'toggle-inspect' }
  | {
      type: 'pinsight:element-picked';
      nodeId?: string;
      url: string;
      anchor: PinAnchor;
      clientX: number;
      clientY: number;
    }
  | {
      type: 'pinsight:pin-clicked';
      pinId: string;
      clientX: number;
      clientY: number;
    }
  | {
      type: 'pinsight:pin-rects';
      url: string;
      rects: PinViewportRect[];
    };

export type CanvasToBridgeMessage =
  | { type: 'pinsight:set-mode'; mode: NodeMode }
  | { type: 'pinsight:sync-pins'; pins: BridgePinSyncItem[]; activePinId?: string | null }
  | { type: 'pinsight:navigate'; url: string }
  | { type: 'pinsight:history-back' }
  | { type: 'pinsight:reload' }
  | { type: 'pinsight:scroll-to-pin'; pinId: string }
  | { type: 'pinsight:highlight-pin'; pinId: string | null };

export interface HmrRuntimeErrorPayload {
  nodeId?: string;
  url: string;
  kind: 'runtime' | 'console_error';
  message: string;
  stack?: string;
  capturedAt: number;
}

export interface HmrPageBootPayload {
  nodeId?: string;
  url: string;
  bootedAt: number;
}

export type ServerWsMessage =
  | { type: 'state:init'; payload: unknown }
  | { type: 'node:upserted'; payload: unknown }
  | { type: 'node:removed'; payload: { nodeId: string } }
  | { type: 'pin:updated'; payload: { pins: SpatialPin[] } }
  | { type: 'error:updated'; payload: unknown };

export type IpcParentToServerMessage =
  | {
      type: 'init';
      workspaceRoot: string;
      viteOrigin: string;
      port?: number;
      https?: { key: string; cert: string };
    }
  | {
      type: 'register-vite';
      viteOrigin: string;
    }
  | {
      type: 'compile-check-result';
      requestId: string;
      ok: boolean;
      errors: Array<{
        message: string;
        frame?: string;
        loc?: { file: string; line: number; column: number };
      }>;
    };

export type IpcServerToParentMessage =
  | {
      type: 'ready';
      port: number;
      token: string;
      canvasOrigin: string;
      canvasUrl: string;
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      type: 'compile-check-request';
      requestId: string;
      nodeId?: string;
    };
