import type {
  CanvasNode,
  CanvasState,
  DispatchPayload,
  HarnessBridgeStatus,
  HarnessConnectionStatus,
  HarnessDispatchResult,
  NodeMode,
  PinAnchor,
  PinViewportRect,
  SpatialPin,
  VariantMeta,
} from '@pinsight/shared';
import { create } from 'zustand';

export interface PendingDispatchRecord {
  requestId: string;
  payload: DispatchPayload;
  label: string;
  status: 'sending' | 'unknown' | 'succeeded' | 'failed';
  sessionId?: string;
  queued?: boolean;
  error?: string;
  updatedAt: number;
}

export interface AmbiguousDispatchState {
  payload: DispatchPayload;
  label: string;
  candidates: HarnessConnectionStatus[];
}

export interface NodeErrorSummary {
  nodeId: string;
  compileErrors: Array<{ message: string; stale: boolean }>;
  runtimeErrors: Array<{ message: string; stale: boolean }>;
  warnings: Array<{ code: string; message: string }>;
  runtimeVerification: string;
  hint: string;
}

export type ActivePopover =
  | {
      kind: 'pin';
      pinId: string;
      nodeId: string;
      clientX: number;
      clientY: number;
    }
  | {
      kind: 'draft';
      nodeId: string;
      url: string;
      anchor: PinAnchor;
      clientX: number;
      clientY: number;
    };

export interface CanvasStoreState {
  workspaceRoot: string;
  viteOrigin: string;
  canvasOrigin: string;
  canvas: CanvasState;
  variantMetas: Record<string, VariantMeta>;
  pins: SpatialPin[];
  errorsByNode: Record<string, NodeErrorSummary>;
  warnings: Array<{ code: string; message: string }>;
  hasPreviewTsx: boolean;
  connected: boolean;
  authError: string | null;
  isDragging: boolean;
  hasUserMovedCamera: boolean;

  nodeModes: Record<string, NodeMode>;
  nodeCurrentUrls: Record<string, string>;
  nodeReady: Record<string, boolean>;
  pinRectsByNode: Record<string, PinViewportRect[]>;
  pendingScrollPinIdByNode: Record<string, string | null>;
  activePopover: ActivePopover | null;
  toast: string | null;
  harness: HarnessBridgeStatus;
  pendingDispatches: Record<string, PendingDispatchRecord>;
  ambiguousDispatch: AmbiguousDispatchState | null;

  hydrateInit: (payload: {
    workspaceRoot: string;
    viteOrigin: string;
    canvasOrigin: string;
    canvas: CanvasState;
    variantMetas: Record<string, VariantMeta>;
    pins: SpatialPin[];
    harness?: HarnessBridgeStatus;
    hasPreviewTsx: boolean;
    errors?: NodeErrorSummary[];
    warnings?: Array<{ code: string; message: string }>;
  }) => void;
  upsertNode: (node: CanvasNode, meta?: VariantMeta) => void;
  removeNode: (nodeId: string) => void;
  setPins: (pins: SpatialPin[]) => void;
  setCamera: (camera: { x: number; y: number; zoom: number }, userInitiated?: boolean) => void;
  updateNodeGeometry: (
    nodeId: string,
    patch: { position?: { x: number; y: number }; size?: { width: number; height: number } },
  ) => void;
  setNodeMode: (nodeId: string, mode: NodeMode) => void;
  exitAllModes: () => void;
  setNodeCurrentUrl: (nodeId: string, url: string) => void;
  setNodeReady: (nodeId: string, ready: boolean) => void;
  setPinRects: (nodeId: string, rects: PinViewportRect[]) => void;
  setPendingScrollPin: (nodeId: string, pinId: string | null) => void;
  setActivePopover: (popover: ActivePopover | null) => void;
  setIsDragging: (dragging: boolean) => void;
  setConnection: (connected: boolean, authError?: string | null) => void;
  updateErrors: (payload: {
    nodeId?: string;
    report?: NodeErrorSummary;
    errors?: NodeErrorSummary[];
    warnings?: Array<{ code: string; message: string }>;
    hasPreviewTsx?: boolean;
  }) => void;
  showToast: (msg: string | null) => void;
  setHarnessStatus: (harness: HarnessBridgeStatus) => void;
  upsertPendingDispatch: (record: PendingDispatchRecord) => void;
  applyDispatchResult: (result: HarnessDispatchResult) => void;
  dismissPendingDispatch: (requestId: string) => void;
  setAmbiguousDispatch: (choice: AmbiguousDispatchState | null) => void;
}

export const useCanvasStore = create<CanvasStoreState>((set) => ({
  workspaceRoot: '',
  viteOrigin: '',
  canvasOrigin: '',
  canvas: {
    schemaVersion: 1,
    camera: { x: 0, y: 0, zoom: 1 },
    nodes: {},
    updatedAt: 0,
  },
  variantMetas: {},
  pins: [],
  errorsByNode: {},
  warnings: [],
  hasPreviewTsx: true,
  connected: false,
  authError: null,
  isDragging: false,
  hasUserMovedCamera: false,

  nodeModes: {},
  nodeCurrentUrls: {},
  nodeReady: {},
  pinRectsByNode: {},
  pendingScrollPinIdByNode: {},
  activePopover: null,
  toast: null,
  harness: { connected: false, connections: [] },
  pendingDispatches: {},
  ambiguousDispatch: null,

  hydrateInit: (payload) =>
    set((state) => {
      const errorsByNode: Record<string, NodeErrorSummary> = {};
      for (const rep of payload.errors ?? []) {
        errorsByNode[rep.nodeId] = rep;
      }
      return {
        workspaceRoot: payload.workspaceRoot,
        viteOrigin: payload.viteOrigin,
        canvasOrigin: payload.canvasOrigin,
        canvas: payload.canvas,
        variantMetas: payload.variantMetas ?? {},
        pins: payload.pins ?? [],
        harness: payload.harness ?? state.harness,
        hasPreviewTsx: payload.hasPreviewTsx,
        errorsByNode,
        warnings: payload.warnings ?? [],
        authError: null,
        hasUserMovedCamera:
          state.hasUserMovedCamera ||
          payload.canvas.camera.x !== 0 ||
          payload.canvas.camera.y !== 0 ||
          payload.canvas.camera.zoom !== 1,
      };
    }),

  upsertNode: (node, meta) =>
    set((state) => ({
      canvas: {
        ...state.canvas,
        nodes: { ...state.canvas.nodes, [node.id]: node },
      },
      variantMetas: meta ? { ...state.variantMetas, [node.id]: meta } : state.variantMetas,
    })),

  removeNode: (nodeId) =>
    set((state) => {
      const nextNodes = { ...state.canvas.nodes };
      delete nextNodes[nodeId];
      const nextPopover =
        state.activePopover?.nodeId === nodeId ? null : state.activePopover;
      return {
        canvas: { ...state.canvas, nodes: nextNodes },
        activePopover: nextPopover,
      };
    }),

  setPins: (pins) => set({ pins }),

  setCamera: (camera, userInitiated = false) =>
    set((state) => ({
      canvas: { ...state.canvas, camera },
      hasUserMovedCamera: state.hasUserMovedCamera || userInitiated,
    })),

  updateNodeGeometry: (nodeId, patch) =>
    set((state) => {
      const existing = state.canvas.nodes[nodeId];
      if (!existing) return state;
      return {
        canvas: {
          ...state.canvas,
          nodes: {
            ...state.canvas.nodes,
            [nodeId]: {
              ...existing,
              position: patch.position ?? existing.position,
              size: patch.size ?? existing.size,
            },
          },
        },
      };
    }),

  setNodeMode: (nodeId, mode) =>
    set((state) => {
      const nextModes: Record<string, NodeMode> = {};
      for (const id of Object.keys(state.canvas.nodes)) {
        nextModes[id] = id === nodeId ? mode : 'canvas';
      }
      return {
        nodeModes: nextModes,
        activePopover: mode === 'interactive' || mode === 'inspect' ? null : state.activePopover,
      };
    }),

  exitAllModes: () => set({ nodeModes: {} }),

  setNodeCurrentUrl: (nodeId, url) =>
    set((state) => ({
      nodeCurrentUrls: { ...state.nodeCurrentUrls, [nodeId]: url },
    })),

  setNodeReady: (nodeId, ready) =>
    set((state) => ({
      nodeReady: { ...state.nodeReady, [nodeId]: ready },
    })),

  setPinRects: (nodeId, rects) =>
    set((state) => ({
      pinRectsByNode: { ...state.pinRectsByNode, [nodeId]: rects },
    })),

  setPendingScrollPin: (nodeId, pinId) =>
    set((state) => ({
      pendingScrollPinIdByNode: { ...state.pendingScrollPinIdByNode, [nodeId]: pinId },
    })),

  setActivePopover: (activePopover) => set({ activePopover }),

  setIsDragging: (isDragging) => set({ isDragging }),

  setConnection: (connected, authError) =>
    set((state) => ({
      connected,
      authError: authError !== undefined ? authError : state.authError,
    })),

  updateErrors: (payload) =>
    set((state) => {
      const next = { ...state.errorsByNode };
      if (payload.nodeId && payload.report) {
        next[payload.nodeId] = payload.report;
      }
      if (payload.errors) {
        for (const rep of payload.errors) {
          next[rep.nodeId] = rep;
        }
      }
      return {
        errorsByNode: next,
        warnings: payload.warnings ?? state.warnings,
        hasPreviewTsx:
          payload.hasPreviewTsx !== undefined ? payload.hasPreviewTsx : state.hasPreviewTsx,
      };
    }),

  showToast: (toast) => set({ toast }),

  setHarnessStatus: (harness) => set({ harness }),

  upsertPendingDispatch: (record) =>
    set((state) => ({
      pendingDispatches: {
        ...state.pendingDispatches,
        [record.requestId]: record,
      },
    })),

  applyDispatchResult: (result) =>
    set((state) => {
      const existing = state.pendingDispatches[result.requestId];
      const nextPending = { ...state.pendingDispatches };
      if (existing) {
        nextPending[result.requestId] = {
          ...existing,
          status: result.ok ? 'succeeded' : 'failed',
          sessionId: result.sessionId ?? existing.sessionId,
          queued: result.queued ?? existing.queued,
          error: result.error,
          updatedAt: Date.now(),
        };
      }
      const toastMsg = result.ok
        ? `⚡ 直投已送达 DSH${result.sessionId ? `（${result.sessionId}）` : ''}${result.queued ? ' · 已排队' : ''}`
        : `直投失败：${result.error ?? '未知错误'}`;
      return {
        pendingDispatches: nextPending,
        toast: toastMsg,
      };
    }),

  dismissPendingDispatch: (requestId) =>
    set((state) => {
      const next = { ...state.pendingDispatches };
      delete next[requestId];
      return { pendingDispatches: next };
    }),

  setAmbiguousDispatch: (ambiguousDispatch) => set({ ambiguousDispatch }),
}));
