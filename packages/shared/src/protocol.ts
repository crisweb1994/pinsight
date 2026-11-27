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

export const HARNESS_WS_CLOSE_SUPERSEDED = 4009;

export type HarnessClientMode = 'web' | 'desktop' | 'other';

export interface HarnessSessionSummary {
  sessionId: string;
  title?: string;
  cwd: string;
  busy: boolean;
  lastActiveAt: number;
}

export interface HarnessConnectionStatus {
  clientId: string;
  harness: 'dsh';
  mode: HarnessClientMode;
  dispatchable: boolean;
  canCreateSession: boolean;
  activeSession?: HarnessSessionSummary;
  sessions: HarnessSessionSummary[];
}

export interface HarnessBridgeStatus {
  connected: boolean;
  connections: HarnessConnectionStatus[];
}

export interface HarnessDispatchResult {
  requestId: string;
  ok: boolean;
  sessionId?: string;
  queued?: boolean;
  deduplicated?: boolean;
  error?: string;
}

export type DispatchPayload =
  | {
      requestId: string;
      sessionId?: string;
      targetClientId?: string;
      kind: 'pins';
      pinIds: string[];
      nodeId?: string;
    }
  | {
      requestId: string;
      sessionId?: string;
      targetClientId?: string;
      kind: 'promote';
      nodeId: string;
    };

export interface HarnessWorkspaceStateMessage {
  type: 'harness:workspace-state';
  workspaceRoot: string;
  canvasUrl: string;
  viteOrigin: string;
  openPinCount: number;
  fixedPinCount: number;
  isCanvasOnline: boolean;
}

export type HarnessWsMessage =
  // Harness -> Server
  | {
      type: 'harness:hello';
      clientId: string;
      harness: 'dsh';
      mode: HarnessClientMode;
      dispatchable: boolean;
      canCreateSession: boolean;
      activeSession?: HarnessSessionSummary;
      sessions: HarnessSessionSummary[];
    }
  | {
      type: 'harness:state';
      clientId: string;
      dispatchable: boolean;
      canCreateSession: boolean;
      activeSession?: HarnessSessionSummary;
      sessions: HarnessSessionSummary[];
    }
  | {
      type: 'harness:dispatch-ack';
      requestId: string;
      ok: boolean;
      sessionId?: string;
      queued?: boolean;
      deduplicated?: boolean;
      error?: string;
    }
  // Server -> Harness
  | HarnessWorkspaceStateMessage
  | {
      type: 'harness:dispatch';
      requestId: string;
      workspaceRoot: string;
      payload: DispatchPayload;
      instruction: string;
    };

export type ServerWsMessage =
  | { type: 'state:init'; payload: unknown }
  | { type: 'node:upserted'; payload: unknown }
  | { type: 'node:removed'; payload: { nodeId: string } }
  | { type: 'pin:updated'; payload: { pins: SpatialPin[] } }
  | { type: 'error:updated'; payload: unknown }
  | { type: 'harness:status'; payload: HarnessBridgeStatus }
  | { type: 'harness:dispatch-result'; payload: HarnessDispatchResult };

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
