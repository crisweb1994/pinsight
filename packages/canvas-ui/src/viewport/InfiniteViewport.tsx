import React, { useCallback, useEffect, useRef } from 'react';
import type { CanvasNode } from '@pinsight/shared';
import { apiFetch } from '../lib/api.js';
import { useCanvasStore } from '../store/canvas-store.js';

export function computeFitCamera(
  nodes: CanvasNode[],
  viewportWidth: number,
  viewportHeight: number,
  padding = 72,
): { x: number; y: number; zoom: number } {
  if (nodes.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const minX = Math.min(...nodes.map((n) => n.position.x));
  const minY = Math.min(...nodes.map((n) => n.position.y));
  const maxX = Math.max(...nodes.map((n) => n.position.x + n.size.width));
  const maxY = Math.max(...nodes.map((n) => n.position.y + n.size.height + 56));

  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  // Leave gentle breathing room for floating top pill, bottom dock, and right drawer
  const availW = Math.max(200, viewportWidth - padding * 2 - 220);
  const availH = Math.max(200, viewportHeight - padding * 2 - 84);
  const zoom = Math.max(0.25, Math.min(1, Math.min(availW / contentW, availH / contentH)));

  const x = (viewportWidth - 220 - contentW * zoom) / 2 - minX * zoom;
  const y = (viewportHeight - 40 - contentH * zoom) / 2 - minY * zoom + 20;
  return { x, y, zoom };
}

export interface InfiniteViewportProps {
  children: React.ReactNode;
  onCameraTransform: (camera: { x: number; y: number; zoom: number }) => void;
  fitTrigger: number;
  zoomCommand: { seq: number; targetZoom?: number; delta?: number };
}

export function InfiniteViewport({
  children,
  onCameraTransform,
  fitTrigger,
  zoomCommand,
}: InfiniteViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);

  const camera = useCanvasStore((s) => s.canvas.camera);
  const nodes = useCanvasStore((s) => s.canvas.nodes);
  const hasUserMovedCamera = useCanvasStore((s) => s.hasUserMovedCamera);
  const setCamera = useCanvasStore((s) => s.setCamera);
  const setIsDragging = useCanvasStore((s) => s.setIsDragging);
  const exitAllModes = useCanvasStore((s) => s.exitAllModes);

  const liveCameraRef = useRef(camera);
  const spacePressedRef = useRef(false);
  const panStateRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const syncStoreTimerRef = useRef<number | null>(null);
  const persistTimerRef = useRef<number | null>(null);
  const prevNodeCountRef = useRef(0);

  const applyTransformDom = useCallback(
    (cam: { x: number; y: number; zoom: number }) => {
      liveCameraRef.current = cam;
      if (worldRef.current) {
        worldRef.current.style.transform = `matrix(${cam.zoom}, 0, 0, ${cam.zoom}, ${cam.x}, ${cam.y})`;
        worldRef.current.style.setProperty('--canvas-zoom', String(cam.zoom));
      }
      onCameraTransform(cam);
    },
    [onCameraTransform],
  );

  const scheduleSyncAndPersist = useCallback(
    (cam: { x: number; y: number; zoom: number }, userInitiated: boolean) => {
      if (syncStoreTimerRef.current !== null) clearTimeout(syncStoreTimerRef.current);
      syncStoreTimerRef.current = window.setTimeout(() => {
        setCamera(cam, userInitiated);
      }, 220);

      if (persistTimerRef.current !== null) clearTimeout(persistTimerRef.current);
      persistTimerRef.current = window.setTimeout(() => {
        void apiFetch('/api/v1/canvas/layout', {
          method: 'PATCH',
          body: JSON.stringify({ camera: cam }),
        }).catch(() => undefined);
      }, 1000);
    },
    [setCamera],
  );

  useEffect(() => {
    applyTransformDom(camera);
  }, [camera, applyTransformDom]);

  // Progressive focus: auto-fit when 1st or 2nd node appears (if user hasn't manually panned)
  useEffect(() => {
    const list = Object.values(nodes);
    const el = containerRef.current;
    if (!el || list.length === 0) {
      prevNodeCountRef.current = list.length;
      return;
    }
    const countChanged = list.length !== prevNodeCountRef.current;
    prevNodeCountRef.current = list.length;

    if (countChanged && !hasUserMovedCamera && (list.length === 1 || list.length === 2)) {
      const rect = el.getBoundingClientRect();
      const fitted = computeFitCamera(list, rect.width, rect.height, 72);
      applyTransformDom(fitted);
      setCamera(fitted, false);
    }
  }, [nodes, hasUserMovedCamera, applyTransformDom, setCamera]);

  // Explicit "Fit All" trigger from bottom Dock
  useEffect(() => {
    if (fitTrigger === 0) return;
    const el = containerRef.current;
    const list = Object.values(nodes);
    if (!el || list.length === 0) return;
    const rect = el.getBoundingClientRect();
    const fitted = computeFitCamera(list, rect.width, rect.height, 72);
    applyTransformDom(fitted);
    setCamera(fitted, true);
    scheduleSyncAndPersist(fitted, true);
  }, [fitTrigger]); // eslint-disable-line react-hooks/exhaustive-deps

  // Explicit +/-/100% zoom trigger from bottom Dock
  useEffect(() => {
    if (zoomCommand.seq === 0) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cur = liveCameraRef.current;
    const nextZoom = Math.max(
      0.25,
      Math.min(2.0, zoomCommand.targetZoom ?? cur.zoom + (zoomCommand.delta ?? 0)),
    );
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const worldX = (cx - cur.x) / cur.zoom;
    const worldY = (cy - cur.y) / cur.zoom;
    const nextCam = {
      x: cx - worldX * nextZoom,
      y: cy - worldY * nextZoom,
      zoom: nextZoom,
    };
    applyTransformDom(nextCam);
    setCamera(nextCam, true);
    scheduleSyncAndPersist(nextCam, true);
  }, [zoomCommand]); // eslint-disable-line react-hooks/exhaustive-deps

  // Native non-passive wheel listener for smooth 60FPS zoom & trackpad pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const cur = liveCameraRef.current;

      if (e.ctrlKey || e.metaKey) {
        const zoomFactor = Math.exp(-e.deltaY * 0.004);
        const nextZoom = Math.max(0.25, Math.min(2.0, cur.zoom * zoomFactor));
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;
        const worldX = (cursorX - cur.x) / cur.zoom;
        const worldY = (cursorY - cur.y) / cur.zoom;
        const nextCam = {
          x: cursorX - worldX * nextZoom,
          y: cursorY - worldY * nextZoom,
          zoom: nextZoom,
        };
        applyTransformDom(nextCam);
        scheduleSyncAndPersist(nextCam, true);
      } else {
        const nextCam = {
          x: cur.x - e.deltaX,
          y: cur.y - e.deltaY,
          zoom: cur.zoom,
        };
        applyTransformDom(nextCam);
        scheduleSyncAndPersist(nextCam, true);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyTransformDom, scheduleSyncAndPersist]);

  // Space-pan keyboard listeners (ignoring editable focus)
  useEffect(() => {
    const isEditable = () => {
      const a = document.activeElement as HTMLElement | null;
      if (!a) return false;
      const t = a.tagName.toUpperCase();
      return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || a.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditable()) {
        spacePressedRef.current = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePressedRef.current = false;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const isBackground = e.target === containerRef.current || e.target === worldRef.current;
    if (isBackground) {
      exitAllModes();
    }
    if (spacePressedRef.current || e.button === 1 || (isBackground && e.button === 0)) {
      e.preventDefault();
      panStateRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: liveCameraRef.current.x,
        origY: liveCameraRef.current.y,
      };
      setIsDragging(true);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan) return;
    const nextCam = {
      x: pan.origX + (e.clientX - pan.startX),
      y: pan.origY + (e.clientY - pan.startY),
      zoom: liveCameraRef.current.zoom,
    };
    applyTransformDom(nextCam);
  };

  const handlePointerUp = () => {
    if (!panStateRef.current) return;
    panStateRef.current = null;
    setIsDragging(false);
    scheduleSyncAndPersist(liveCameraRef.current, true);
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full overflow-hidden canvas-studio-bg cursor-grab active:cursor-grabbing"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div
        ref={worldRef}
        className="absolute top-0 left-0 origin-top-left will-change-transform"
        style={
          {
            transform: `matrix(${camera.zoom}, 0, 0, ${camera.zoom}, ${camera.x}, ${camera.y})`,
            '--canvas-zoom': camera.zoom,
          } as React.CSSProperties
        }
      >
        {children}
      </div>
    </div>
  );
}
