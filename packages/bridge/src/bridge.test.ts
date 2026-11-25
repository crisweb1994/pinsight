// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ElementInspector,
  PinOverlayLayer,
  buildPinAnchor,
  buildSemanticSelector,
  compactOuterHtml,
  initBridge,
  installErrorTap,
  installNavAndKeyTap,
  isTailwindUtility,
  resolvePinElement,
  snapInteractiveTarget,
} from './index.js';

describe('@pinsight/bridge', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.querySelectorAll('pinsight-overlay').forEach((el) => el.remove());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('accurately filters Tailwind utilities without false-positives on p*/m* semantic classes', () => {
    // Must KEEP semantic classes (regression test for v1.0 regex bug)
    expect(isTailwindUtility('page-header')).toBe(false);
    expect(isTailwindUtility('modal-footer')).toBe(false);
    expect(isTailwindUtility('product-card')).toBe(false);
    expect(isTailwindUtility('main-nav')).toBe(false);
    expect(isTailwindUtility('menu-item')).toBe(false);
    expect(isTailwindUtility('ant-btn')).toBe(false);
    expect(isTailwindUtility('order-card')).toBe(false);
    expect(isTailwindUtility('grid-container')).toBe(false);

    // Must STRIP Tailwind v3 & v4 utilities, chained variants, and arbitrary props
    expect(isTailwindUtility('px-4')).toBe(true);
    expect(isTailwindUtility('py-2')).toBe(true);
    expect(isTailwindUtility('-mt-2')).toBe(true);
    expect(isTailwindUtility('!bg-blue-600')).toBe(true);
    expect(isTailwindUtility('bg-red-500!')).toBe(true);
    expect(isTailwindUtility('dark:hover:bg-slate-800')).toBe(true);
    expect(isTailwindUtility('md:focus-visible:ring-2')).toBe(true);
    expect(isTailwindUtility('flex')).toBe(true);
    expect(isTailwindUtility('hidden')).toBe(true);
    expect(isTailwindUtility('relative')).toBe(true);
    expect(isTailwindUtility('sticky')).toBe(true);
    expect(isTailwindUtility('truncate')).toBe(true);
    expect(isTailwindUtility('[mask-type:alpha]')).toBe(true);
  });

  it('builds Tailwind-resilient selectors and survives Tailwind refactoring + L2 text fallback', () => {
    document.body.innerHTML = `
      <main>
        <div class="page-header flex items-center justify-between px-4 py-2">
          <h1>订单详情</h1>
          <button id=":r1a:" class="submit-order-btn bg-blue-600 text-white px-4 py-2 rounded">提交订单</button>
        </div>
      </main>
    `;

    const btn = document.querySelector('button')!;
    const anchor = buildPinAnchor(btn, 50, 20);
    expect(anchor.cssSelector).toContain('submit-order-btn');
    expect(anchor.cssSelector).not.toContain('bg-blue-600');
    expect(anchor.cssSelector).not.toContain(':r1a:');

    // 1. Agent edits Tailwind classes -> L1 selector still matches directly
    btn.className = 'submit-order-btn bg-emerald-600 text-lg px-6 py-3 rounded-lg';
    expect(resolvePinElement(anchor)).toBe(btn);

    // 2. Agent refactors wrapper DOM and drops semantic class -> L2 text fingerprint re-attaches (score >= 50 even without aria-label!)
    document.body.innerHTML = `
      <div class="new-wrapper">
        <button class="bg-emerald-600 text-white">提交订单</button>
      </div>
    `;
    const newBtn = document.querySelector('button')!;
    expect(resolvePinElement(anchor)).toBe(newBtn);
  });

  it('does not award L2 score for empty ariaLabel on unrelated unlabeled elements', () => {
    document.body.innerHTML = `<div class="box"></div>`;
    const div = document.querySelector('div')!;
    const anchor = buildPinAnchor(div, 10, 10);

    document.body.innerHTML = `<section><div class="totally-other"></div></section>`;
    expect(resolvePinElement(anchor)).toBeNull();
  });

  it('snaps SVG child elements up to enclosing button or svg', () => {
    document.body.innerHTML = `
      <button class="icon-btn">
        <svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z"></path></svg>
      </button>
      <div class="standalone">
        <svg id="chart" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"></circle></svg>
      </div>
    `;
    const pathEl = document.querySelector('path')!;
    const btnEl = document.querySelector('button')!;
    expect(snapInteractiveTarget(pathEl)).toBe(btnEl);

    const circleEl = document.querySelector('circle')!;
    const chartSvg = document.querySelector('#chart')!;
    expect(snapInteractiveTarget(circleEl)).toBe(chartSvg);
  });

  it('compacts outerHtml by masking data URLs, folding SVGs, and adding parent context', () => {
    document.body.innerHTML = `
      <div class="order-footer flex justify-end gap-3">
        <button class="a b c d e f g h i j k l m n o p q r s">
          <img src="data:image/png;base64,AAAA" />
          <svg><path d="M1 1" /></svg>
          <span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span>
        </button>
      </div>
    `;
    const btn = document.querySelector('button')!;
    const snippet = compactOuterHtml(btn);
    expect(snippet).toContain('<!-- parent: <div class="order-footer');
    expect(snippet).toContain('src="[data-url]"');
    expect(snippet).toContain('<!-- svg -->');
    expect(snippet).toContain('<!-- +3 children -->');
  });

  it('mounts Shadow DOM overlay on documentElement and separates doc vs fixed/sticky layers', () => {
    document.body.innerHTML = `
      <header style="position: fixed; top: 0;">Fixed Header</header>
      <article class="content">Normal Article</article>
    `;
    const header = document.querySelector('header')!;
    const article = document.querySelector('article')!;

    const clicked: string[] = [];
    const layer = new PinOverlayLayer(
      (id) => clicked.push(id),
      () => undefined,
    );

    expect(layer.host.parentElement).toBe(document.documentElement);

    layer.syncPins([
      {
        id: 'pin_doc',
        url: window.location.href,
        status: 'open',
        index: 1,
        anchor: buildPinAnchor(article, 10, 10),
      },
      {
        id: 'pin_fixed',
        url: window.location.href,
        status: 'fixed',
        index: 2,
        anchor: buildPinAnchor(header, 10, 10),
      },
      {
        id: 'pin_other_route',
        url: 'http://localhost:5173/other-page',
        status: 'open',
        index: 3,
        anchor: buildPinAnchor(article, 10, 10),
      },
    ]);

    const docLayer = layer.shadowRoot.querySelector('[data-layer="doc"]')!;
    const fixedLayer = layer.shadowRoot.querySelector('[data-layer="fixed"]')!;
    expect(docLayer.querySelector('[data-pin-id="pin_doc"]')).not.toBeNull();
    expect(fixedLayer.querySelector('[data-pin-id="pin_fixed"]')).not.toBeNull();
    // Other route pin must NOT be mounted on current route
    expect(layer.shadowRoot.querySelector('[data-pin-id="pin_other_route"]')).toBeNull();

    // Clicking pin dot triggers callback
    (docLayer.querySelector('[data-pin-id="pin_doc"]') as HTMLButtonElement).click();
    expect(clicked).toEqual(['pin_doc']);

    const inspector = new ElementInspector(layer.host, layer.shadowRoot, () => undefined);
    inspector.setEnabled(true);
    const shield = layer.shadowRoot.querySelector('[data-pinsight-inspect-shield]') as HTMLElement;
    expect(shield.style.position).toBe('fixed');
    expect(shield.style.display).toBe('block');

    inspector.destroy();
    layer.destroy();
  });

  it('forwards Shift+Esc and C shortcuts without breaking plain Esc or input typing, and tracks pushState', () => {
    const shortcuts: string[] = [];
    const urls: string[] = [];
    const cleanup = installNavAndKeyTap({
      onUrlChanged: (u) => urls.push(u),
      onShortcut: (s) => shortcuts.push(s),
    });

    // Plain Escape must NOT be intercepted
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(shortcuts).toEqual([]);

    // Shift+Escape exits mode
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, bubbles: true }),
    );
    expect(shortcuts).toEqual(['exit-mode']);

    // C when focused on body toggles inspect
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(shortcuts).toEqual(['exit-mode', 'toggle-inspect']);

    // C when focused inside <input> must NOT toggle inspect
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
    expect(shortcuts).toEqual(['exit-mode', 'toggle-inspect']);

    // pushState notifies URL change
    history.pushState({}, '', '/orders/99');
    expect(urls.some((u) => u.endsWith('/orders/99'))).toBe(true);

    cleanup();
  });

  it('reports page-boot and rate-limits console.error via HMR channel', () => {
    const sent: Array<{ event: string; payload: unknown }> = [];
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cleanup = installErrorTap({
      getNodeId: () => 'file:order/v1',
      hot: {
        send: (event, payload) => sent.push({ event, payload }),
      },
    });

    // Initial page-boot sent immediately
    expect(sent[0].event).toBe('pinsight:page-boot');

    // Burst 15 console errors -> capped at 10 per second
    for (let i = 0; i < 15; i++) {
      console.error(`Boom ${i}`);
    }
    const errEvents = sent.filter((s) => s.event === 'pinsight:runtime-error');
    expect(errEvents.length).toBe(10);

    cleanup();
  });

  it('enforces strict postMessage origin whitelist in initBridge', () => {
    window.name = 'pinsight-node:file:checkout/v1';
    const handle = initBridge({ canvasOrigin: 'http://localhost:4310' });
    expect(handle.getNodeId()).toBe('file:checkout/v1');

    // Message from rogue origin must be ignored
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'http://evil.com:4310',
        source: window.parent,
        data: { type: 'pinsight:set-mode', mode: 'inspect' },
      }),
    );
    const host = document.querySelector('pinsight-overlay')!;
    const shield = host.shadowRoot!.querySelector('[data-pinsight-inspect-shield]') as HTMLElement;
    expect(shield.style.display).toBe('none');

    // Valid origin enables inspect mode
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'http://localhost:4310',
        source: window.parent,
        data: { type: 'pinsight:set-mode', mode: 'inspect' },
      }),
    );
    expect(shield.style.display).toBe('block');

    handle.destroy();
  });
});
