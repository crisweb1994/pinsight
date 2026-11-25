import type { PinAnchor } from '@pinsight/shared/browser';
import { buildPinAnchor, snapInteractiveTarget } from './anchor.js';

export interface InspectorPickResult {
  anchor: PinAnchor;
  clientX: number;
  clientY: number;
}

export class ElementInspector {
  private readonly shieldEl: HTMLDivElement;
  private readonly highlightEl: HTMLDivElement;
  private readonly pillEl: HTMLDivElement;
  private enabled = false;
  private hoveredEl: Element | null = null;

  constructor(
    private readonly overlayHost: HTMLElement,
    private readonly shadowRoot: ShadowRoot,
    private readonly onPick: (result: InspectorPickResult) => void,
  ) {
    this.shieldEl = document.createElement('div');
    this.shieldEl.setAttribute('data-pinsight-inspect-shield', 'true');
    this.shieldEl.style.cssText =
      'position:fixed;inset:0;cursor:crosshair;pointer-events:auto;display:none;z-index:10;';

    this.highlightEl = document.createElement('div');
    this.highlightEl.style.cssText =
      'position:fixed;top:0;left:0;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:3px;box-sizing:border-box;display:none;z-index:9;';

    this.pillEl = document.createElement('div');
    this.pillEl.style.cssText =
      'position:fixed;top:0;left:0;pointer-events:none;background:#1e3a8a;color:#fff;font:600 11px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;display:none;z-index:11;box-shadow:0 2px 8px rgba(0,0,0,0.2);';

    this.shadowRoot.append(this.highlightEl, this.shieldEl, this.pillEl);

    this.shieldEl.addEventListener('pointermove', this.handlePointerMove);
    this.shieldEl.addEventListener('pointerdown', this.blockEvent, true);
    this.shieldEl.addEventListener('mousedown', this.blockEvent, true);
    this.shieldEl.addEventListener('click', this.handleClick, true);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.shieldEl.style.display = enabled ? 'block' : 'none';
    if (!enabled) {
      this.hoveredEl = null;
      this.highlightEl.style.display = 'none';
      this.pillEl.style.display = 'none';
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private pickTargetAt(clientX: number, clientY: number): Element | null {
    if (typeof document.elementsFromPoint !== 'function') return null;
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      if (el === this.overlayHost || this.overlayHost.contains(el)) continue;
      if (el === document.documentElement || el === document.body) continue;
      return snapInteractiveTarget(el);
    }
    return null;
  }

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.enabled) return;
    const target = this.pickTargetAt(e.clientX, e.clientY);
    this.hoveredEl = target;
    if (!target) {
      this.highlightEl.style.display = 'none';
      this.pillEl.style.display = 'none';
      return;
    }

    const rect = target.getBoundingClientRect();
    this.highlightEl.style.display = 'block';
    this.highlightEl.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    this.highlightEl.style.width = `${rect.width}px`;
    this.highlightEl.style.height = `${rect.height}px`;

    const tag = target.tagName.toLowerCase();
    this.pillEl.textContent = `<${tag}> ${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    this.pillEl.style.display = 'block';
    const pillTop = rect.top > 26 ? rect.top - 24 : rect.bottom + 4;
    const pillLeft = Math.max(4, Math.min(rect.left, (window.innerWidth || 1280) - 180));
    this.pillEl.style.transform = `translate3d(${pillLeft}px, ${pillTop}px, 0)`;
  };

  private blockEvent = (e: Event): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
  };

  private handleClick = (e: MouseEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    const target = this.pickTargetAt(e.clientX, e.clientY) ?? this.hoveredEl;
    if (!target) return;
    const anchor = buildPinAnchor(target, e.clientX, e.clientY);
    this.onPick({ anchor, clientX: e.clientX, clientY: e.clientY });
  };

  destroy(): void {
    this.shieldEl.removeEventListener('pointermove', this.handlePointerMove);
    this.shieldEl.removeEventListener('pointerdown', this.blockEvent, true);
    this.shieldEl.removeEventListener('mousedown', this.blockEvent, true);
    this.shieldEl.removeEventListener('click', this.handleClick, true);
    this.shieldEl.remove();
    this.highlightEl.remove();
    this.pillEl.remove();
  }
}
