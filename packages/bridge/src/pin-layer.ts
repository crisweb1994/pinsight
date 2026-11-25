import {
  type AnchorState,
  type BridgePinSyncItem,
  type PinViewportRect,
  normalizeUrl,
} from '@pinsight/shared/browser';
import { resolvePinElement } from './anchor.js';

interface MountedPin {
  item: BridgePinSyncItem;
  el: Element | null;
  positioning: 'absolute' | 'fixed' | 'sticky';
  dot: HTMLButtonElement;
  state: AnchorState;
}

const STATUS_COLORS: Record<BridgePinSyncItem['status'], string> = {
  open: '#ef4444',
  fixed: '#f59e0b',
  resolved: '#10b981',
};

export function detectPositioningMode(el: Element): 'absolute' | 'fixed' | 'sticky' {
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    const pos = window.getComputedStyle(cur).position;
    if (pos === 'fixed') return 'fixed';
    if (pos === 'sticky') return 'sticky';
    cur = cur.parentElement;
  }
  return 'absolute';
}

export class PinOverlayLayer {
  readonly host: HTMLElement;
  readonly shadowRoot: ShadowRoot;
  private readonly docLayer: HTMLDivElement;
  private readonly fixedLayer: HTMLDivElement;

  private pins: BridgePinSyncItem[] = [];
  private activePinId: string | null = null;
  private mounted = new Map<string, MountedPin>();
  private rafId: number | null = null;
  private lastResolveAt = 0;
  private mutationObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private retryObserver: MutationObserver | null = null;
  private retryTimer: number | null = null;

  constructor(
    private readonly onPinClick: (pinId: string, clientX: number, clientY: number) => void,
    private readonly onRectsChange: (rects: PinViewportRect[]) => void,
  ) {
    const existing = document.querySelector('pinsight-overlay');
    if (existing) existing.remove();

    this.host = document.createElement('pinsight-overlay');
    this.host.style.cssText =
      'all:initial;position:absolute;top:0;left:0;width:0;height:0;overflow:visible;z-index:2147483646;pointer-events:none;';
    this.shadowRoot = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = `
      .pinsight-pin-dot {
        position: absolute;
        top: 0;
        left: 0;
        width: 24px;
        height: 24px;
        border-radius: 9999px;
        border: 2px solid #ffffff;
        color: #ffffff;
        font: 700 11px/1 system-ui, -apple-system, sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        pointer-events: auto;
        box-shadow: 0 2px 8px rgba(0,0,0,0.28);
        padding: 0;
        transition: box-shadow 120ms ease;
      }
      .pinsight-pin-dot[data-active="true"] {
        box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.45), 0 4px 12px rgba(0,0,0,0.35);
      }
    `;

    this.docLayer = document.createElement('div');
    this.docLayer.setAttribute('data-layer', 'doc');
    this.docLayer.style.cssText = 'position:absolute;top:0;left:0;width:0;height:0;overflow:visible;';

    this.fixedLayer = document.createElement('div');
    this.fixedLayer.setAttribute('data-layer', 'fixed');
    this.fixedLayer.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;overflow:visible;';

    this.shadowRoot.append(style, this.docLayer, this.fixedLayer);
    // v1.1: mount on document.documentElement (<html>) to avoid body position:relative offset bugs
    (document.documentElement ?? document.body).appendChild(this.host);

    this.attachObservers();
  }

  private attachObservers(): void {
    window.addEventListener('scroll', this.handleScrollCapture, { capture: true, passive: true });
    window.addEventListener('resize', this.scheduleLayout, { passive: true });

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.scheduleLayout());
      if (document.body) this.resizeObserver.observe(document.body);
    }

    if (typeof MutationObserver !== 'undefined' && document.body) {
      this.mutationObserver = new MutationObserver(() => {
        const now = Date.now();
        const hasDisconnected = Array.from(this.mounted.values()).some(
          (m) => !m.el || !m.el.isConnected,
        );
        if (hasDisconnected || now - this.lastResolveAt >= 250) {
          this.lastResolveAt = now;
          this.reconcileElements();
        } else {
          this.scheduleLayout();
        }
      });
      this.mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'open'],
      });
    }
  }

  private handleScrollCapture = (e: Event): void => {
    const isWindowScroll = e.target === document || e.target === window || e.target === document.documentElement;
    if (isWindowScroll) {
      // Regular absolute pins move at 0-frame lag with GPU compositor; only recompute if sticky/fixed pins exist or active popover needs viewport sync
      const hasStickyOrActive =
        this.activePinId !== null ||
        Array.from(this.mounted.values()).some((m) => m.positioning === 'sticky');
      if (hasStickyOrActive) {
        this.scheduleLayout();
      }
      return;
    }
    this.scheduleLayout();
  };

  syncPins(pins: BridgePinSyncItem[], activePinId?: string | null): void {
    this.pins = pins;
    if (activePinId !== undefined) {
      this.activePinId = activePinId;
    }
    this.rebuildVisiblePins();
  }

  setActivePin(pinId: string | null): void {
    this.activePinId = pinId;
    for (const [id, entry] of this.mounted.entries()) {
      entry.dot.setAttribute('data-active', String(id === pinId));
    }
    this.scheduleLayout();
  }

  rebuildVisiblePins(): void {
    const currentUrl = normalizeUrl(window.location.href);
    const matching = this.pins.filter((p) => normalizeUrl(p.url) === currentUrl);
    const keepIds = new Set(matching.map((p) => p.id));

    for (const [id, entry] of this.mounted.entries()) {
      if (!keepIds.has(id)) {
        entry.dot.remove();
        this.mounted.delete(id);
      }
    }

    for (const item of matching) {
      let entry = this.mounted.get(item.id);
      if (!entry) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'pinsight-pin-dot';
        dot.setAttribute('data-pin-id', item.id);
        dot.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const r = dot.getBoundingClientRect();
          this.onPinClick(item.id, r.left + r.width / 2, r.top + r.height / 2);
        });
        entry = {
          item,
          el: null,
          positioning: 'absolute',
          dot,
          state: 'hidden',
        };
        this.docLayer.appendChild(dot);
        this.mounted.set(item.id, entry);
      } else {
        entry.item = item;
      }

      entry.dot.textContent = String(item.index);
      entry.dot.style.background = STATUS_COLORS[item.status] ?? '#ef4444';
      entry.dot.setAttribute('data-active', String(item.id === this.activePinId));
    }

    this.reconcileElements();
  }

  reconcileElements(): void {
    for (const entry of this.mounted.values()) {
      if (!entry.el || !entry.el.isConnected) {
        entry.el = resolvePinElement(entry.item.anchor);
      }
      if (entry.el) {
        entry.state = 'active';
        const nextPos = detectPositioningMode(entry.el);
        if (nextPos !== entry.positioning) {
          entry.positioning = nextPos;
          const targetContainer = nextPos === 'absolute' ? this.docLayer : this.fixedLayer;
          if (entry.dot.parentElement !== targetContainer) {
            targetContainer.appendChild(entry.dot);
          }
        }
        entry.dot.style.display = 'flex';
      } else {
        entry.state = 'hidden';
        entry.dot.style.display = 'none';
      }
    }
    this.updatePositions();
  }

  private scheduleLayout = (): void => {
    if (this.rafId !== null) return;
    this.rafId = window.requestAnimationFrame(() => {
      this.rafId = null;
      this.updatePositions();
    });
  };

  updatePositions(): void {
    const rects: PinViewportRect[] = [];
    for (const entry of this.mounted.values()) {
      if (!entry.el || !entry.el.isConnected) {
        entry.state = 'hidden';
        entry.dot.style.display = 'none';
        rects.push({
          pinId: entry.item.id,
          clientX: 0,
          clientY: 0,
          anchorState: 'hidden',
          status: entry.item.status,
          index: entry.item.index,
        });
        continue;
      }

      const rect = entry.el.getBoundingClientRect();
      const clientX = rect.left + rect.width * entry.item.anchor.relX;
      const clientY = rect.top + rect.height * entry.item.anchor.relY;

      if (entry.positioning === 'absolute') {
        const docX = clientX + window.scrollX;
        const docY = clientY + window.scrollY;
        entry.dot.style.transform = `translate3d(${docX}px, ${docY}px, 0) translate(-50%, -50%)`;
      } else {
        entry.dot.style.transform = `translate3d(${clientX}px, ${clientY}px, 0) translate(-50%, -50%)`;
      }

      entry.dot.style.display = 'flex';
      rects.push({
        pinId: entry.item.id,
        clientX,
        clientY,
        anchorState: 'active',
        status: entry.item.status,
        index: entry.item.index,
      });
    }

    this.onRectsChange(rects);
  }

  scrollToPinWithRetry(pinId: string, timeoutMs = 2500): void {
    this.clearRetry();

    const tryFocus = (): boolean => {
      this.reconcileElements();
      const entry = this.mounted.get(pinId);
      if (!entry || !entry.el || !entry.el.isConnected) return false;
      if (typeof entry.el.scrollIntoView === 'function') {
        entry.el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      }
      this.setActivePin(pinId);
      this.updatePositions();
      const rect = entry.el.getBoundingClientRect();
      const cx = rect.left + rect.width * entry.item.anchor.relX;
      const cy = rect.top + rect.height * entry.item.anchor.relY;
      this.onPinClick(pinId, cx, cy);
      return true;
    };

    if (tryFocus()) return;

    if (typeof MutationObserver !== 'undefined' && document.body) {
      this.retryObserver = new MutationObserver(() => {
        if (tryFocus()) {
          this.clearRetry();
        }
      });
      this.retryObserver.observe(document.body, { childList: true, subtree: true });
      this.retryTimer = window.setTimeout(() => this.clearRetry(), timeoutMs);
    }
  }

  private clearRetry(): void {
    if (this.retryObserver) {
      this.retryObserver.disconnect();
      this.retryObserver = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  destroy(): void {
    this.clearRetry();
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('scroll', this.handleScrollCapture, true);
    window.removeEventListener('resize', this.scheduleLayout);
    this.mutationObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.host.remove();
  }
}
