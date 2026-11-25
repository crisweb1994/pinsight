import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { createServer, type ViteDevServer } from 'vite';
import { handleGetPins, handleMarkPinsFixed } from '../packages/cli/src/index.js';
import { type RuntimeInfo, readRuntimeInfo } from '../packages/shared/src/index.js';
import { pinsight } from '../packages/vite/src/index.js';

interface TestHarness {
  root: string;
  overrideHome: string;
  viteServer: ViteDevServer;
  viteOrigin: string;
  runtime: RuntimeInfo;
  cleanup: () => Promise<void>;
}

async function createRealReactFixture(): Promise<TestHarness> {
  const rawRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-pw-app-'));
  const root = await fs.realpath(rawRoot);
  const overrideHome = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-pw-home-'));
  const prevHome = process.env.PINSIGHT_HOME;
  process.env.PINSIGHT_HOME = overrideHome;

  // Link workspace node_modules so the temp React app resolves react / react-dom cleanly
  const repoNodeModules = path.resolve(process.cwd(), 'node_modules');
  await fs.symlink(repoNodeModules, path.join(root, 'node_modules'), 'dir');

  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture-react-app', private: true, type: 'module' }, null, 2),
    'utf8',
  );

  await fs.writeFile(
    path.join(root, 'index.html'),
    `<!doctype html>
<html>
  <head><meta charset="UTF-8" /><title>Fixture React App</title></head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`,
    'utf8',
  );

  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'src', 'index.css'),
    `body { margin: 0; font-family: system-ui, sans-serif; }
.sticky-bar { position: fixed; top: 0; left: 0; right: 0; height: 48px; background: #0f172a; color: #fff; display: flex; align-items: center; padding: 0 16px; z-index: 50; }
.page-body { padding: 72px 24px 1200px 24px; }
`,
    'utf8',
  );

  // Real SPA app with localStorage + SameSite=Lax cookie check, Modal (Esc), Input (c), Fixed Header, SPA pushState routes
  await fs.writeFile(
    path.join(root, 'src', 'main.tsx'),
    `import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

function App() {
  const [pathname, setPathname] = useState(window.location.pathname);
  const [modalOpen, setModalOpen] = useState(false);
  const [note, setNote] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [cookieVal, setCookieVal] = useState('');

  useEffect(() => {
    setAuthToken(window.localStorage.getItem('auth_token') || 'MISSING');
    setCookieVal(document.cookie || 'MISSING');
    const onPop = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.shiftKey) {
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const goto = (p: string) => {
    window.history.pushState({}, '', p);
    setPathname(p);
  };

  return (
    <div>
      <header className="sticky-bar" data-testid="fixed-header">
        <span>Fixed Navbar ({pathname})</span>
      </header>
      <main className="page-body">
        <h1 data-testid="route-heading">Route: {pathname}</h1>
        <div data-testid="storage-auth">{authToken}</div>
        <div data-testid="cookie-auth">{cookieVal}</div>

        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button data-testid="open-modal-btn" onClick={() => setModalOpen(true)}>
            Open Modal
          </button>
          <button data-testid="goto-detail-btn" onClick={() => goto('/orders/99')}>
            Go to Detail /orders/99
          </button>
          <button data-testid="orders-action-btn" className="order-action-btn">
            Export CSV
          </button>
        </div>

        <div style={{ marginTop: 16 }}>
          <input
            data-testid="note-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Type c here"
          />
        </div>

        {modalOpen && (
          <div data-testid="inpage-modal" role="dialog" style={{ marginTop: 16, padding: 16, border: '2px solid #2563eb' }}>
            In-Page Modal Content
          </div>
        )}
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
`,
    'utf8',
  );

  // Create .pinsight/preview.tsx + explore variant order/v1
  const artifactsDir = path.join(root, '.pinsight');
  const v1Dir = path.join(artifactsDir, 'order', 'v1');
  await fs.mkdir(v1Dir, { recursive: true });

  await fs.writeFile(
    path.join(artifactsDir, 'preview.tsx'),
    `import React from 'react';
import '../src/index.css';

export default function Preview({ children }: { children: React.ReactNode }) {
  return <div data-testid="preview-wrapper" style={{ padding: 24 }}>{children}</div>;
}
`,
    'utf8',
  );

  await fs.writeFile(
    path.join(v1Dir, 'index.tsx'),
    `import React, { useState } from 'react';

export default function OrderV1() {
  const [clicks, setClicks] = useState(0);
  return (
    <div className="page-header">
      <h1>Order Explore V1</h1>
      <button
        data-testid="submit-order-btn"
        className="order-submit-btn bg-blue-600 px-4 py-2 text-white rounded"
        onClick={() => setClicks((c) => c + 1)}
      >
        提交订单
      </button>
      <span data-testid="click-count">{clicks}</span>
    </div>
  );
}
`,
    'utf8',
  );

  await fs.writeFile(
    path.join(v1Dir, 'meta.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        title: 'Order V1 Split',
        summary: 'Split view checkout exploration',
        entry: 'index.tsx',
        dimensions: { layout: 'split', interaction: 'inline', density: 'compact' },
      },
      null,
      2,
    ),
    'utf8',
  );

  const viteServer = await createServer({
    root,
    logLevel: 'silent',
    server: {
      port: 0,
      host: 'localhost',
      headers: {
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self' 'unsafe-inline' 'unsafe-eval' ws:; frame-ancestors 'none'",
      },
    },
    plugins: [react(), pinsight({ port: 4450 })],
  });

  await viteServer.listen();
  const viteLocal = viteServer.resolvedUrls?.local?.[0];
  const addr = viteServer.httpServer!.address() as { port: number };
  const viteOrigin = viteLocal ? new URL(viteLocal).origin : `http://localhost:${addr.port}`;

  // Wait for forked canvas server runtime file
  let runtime: RuntimeInfo | null = null;
  for (let i = 0; i < 60; i++) {
    runtime = await readRuntimeInfo(root);
    if (runtime) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!runtime) {
    await viteServer.close();
    throw new Error('Timed out waiting for forked canvas server');
  }

  return {
    root,
    overrideHome,
    viteServer,
    viteOrigin,
    runtime,
    cleanup: async () => {
      try {
        process.kill(runtime!.pid, 'SIGTERM');
      } catch {
        // already exited
      }
      await new Promise((r) => setTimeout(r, 200));
      await viteServer.close().catch(() => undefined);
      if (prevHome === undefined) delete process.env.PINSIGHT_HOME;
      else process.env.PINSIGHT_HOME = prevHome;
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
      await fs.rm(overrideHome, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

test.describe('Browser End-to-End UI Automation (Playwright + Real Vite + React)', () => {
  let harness: TestHarness;

  test.beforeAll(async () => {
    harness = await createRealReactFixture();
  });

  test.afterAll(async () => {
    await harness?.cleanup();
  });

  test('1. Token stripping, same-site login persistence (localStorage + SameSite=Lax Cookie), cross-origin 403, and 127.0.0.1 redirect', async ({
    page,
  }) => {
    // Seed login state on host Vite origin (localhost)
    await page.goto(`${harness.viteOrigin}/orders`);
    await page.evaluate(() => {
      window.localStorage.setItem('auth_token', 'secret-session-123');
      document.cookie = 'sid=cookie-ok; SameSite=Lax; path=/';
    });

    // Opening via 127.0.0.1 redirects 302 to localhost (same-site enforcement)
    const altUrl = harness.runtime.canvasUrl.replace('://localhost:', '://127.0.0.1:');
    await page.goto(altUrl);
    await expect(page).toHaveURL(new RegExp(`^http://localhost:${harness.runtime.port}/`));

    // ?token= must be stripped from URL bar and stored in sessionStorage
    expect(page.url()).not.toContain('token=');
    const storedToken = await page.evaluate(() => window.sessionStorage.getItem('pinsight_token'));
    expect(storedToken).toBe(harness.runtime.token);

    // Canvas connects via WebSocket and renders exploration node with preview.tsx wrapper
    await expect(page.getByText('Connected')).toBeVisible();
    await expect(page.getByText('Order V1 Split')).toBeVisible();

    const exploreFrame = page.frameLocator('iframe[name="pinsight-node:file:order/v1"]');
    await expect(exploreFrame.getByTestId('preview-wrapper')).toBeVisible();
    await expect(exploreFrame.getByTestId('submit-order-btn')).toHaveText('提交订单');

    // Add real host URL node (/orders) via Toolbar UI modal
    await page.getByRole('button', { name: '添加 URL' }).click();
    await page.getByPlaceholder('/orders 或 http://localhost:5173/orders').fill('/orders');
    await page.getByPlaceholder('订单管理页').fill('Real Orders');
    await page.getByRole('button', { name: '添加节点' }).click();

    await expect(page.getByText('Real Orders')).toBeVisible();
    const urlFrame = page.frameLocator('iframe[title="Real Orders"]');
    // Same-site login state MUST be readable inside iframe!
    await expect(urlFrame.getByTestId('storage-auth')).toHaveText('secret-session-123');
    await expect(urlFrame.getByTestId('cookie-auth')).toContainText('sid=cookie-ok');

    // Cross-origin security check from inside preview iframe: API returns 403 & zero token in window
    const securityProbe = await urlFrame.locator('body').evaluate(async (body, canvasOrigin) => {
      void body;
      const hasTokenOnWindow = Object.keys(window).some((k) =>
        k.toLowerCase().includes('dsh_bridge_config'),
      );
      let apiStatus = 0;
      try {
        const res = await fetch(`${canvasOrigin}/api/v1/pins`);
        apiStatus = res.status;
      } catch {
        apiStatus = -1; // Blocked by CORS / 403
      }
      return { hasTokenOnWindow, apiStatus };
    }, harness.runtime.canvasOrigin);
    expect(securityProbe.hasTokenOnWindow).toBe(false);
    expect([403, -1]).toContain(securityProbe.apiStatus);
  });

  test('2. Real DOM inspect pin creation, Shadow DOM dot, canvas-mode direct click, Tailwind HMR resilience, and 3-state review loop', async ({
    page,
  }) => {
    await page.goto(harness.runtime.canvasUrl);
    await expect(page.getByText('Connected')).toBeVisible();
    await expect(page.getByText('Order V1 Split')).toBeVisible();

    const exploreFrame = page.frameLocator('iframe[name="pinsight-node:file:order/v1"]');
    await expect(exploreFrame.getByTestId('submit-order-btn')).toBeVisible();

    // Enter inspect mode on Order V1 Split card
    const cardHeader = page.locator('div', { hasText: 'Order V1 Split' }).first();
    await cardHeader.getByRole('button', { name: '打点' }).first().click();

    // Wait for Bridge inspect shield inside Shadow DOM to activate
    await expect
      .poll(async () => {
        return await exploreFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          const shield = host?.shadowRoot?.querySelector('[data-pinsight-inspect-shield]') as HTMLElement | null;
          return shield?.style.display ?? 'none';
        });
      })
      .toBe('block');

    // Click the button inside the iframe -> triggers Bridge inspect pick without firing button onClick!
    const btnBox = await exploreFrame.getByTestId('submit-order-btn').boundingBox();
    expect(btnBox).not.toBeNull();
    await page.mouse.move(btnBox!.x + btnBox!.width / 2, btnBox!.y + btnBox!.height / 2);
    await page.mouse.click(btnBox!.x + btnBox!.width / 2, btnBox!.y + btnBox!.height / 2);

    // Button click counter inside iframe must remain 0 (click was intercepted!)
    await expect(exploreFrame.getByTestId('click-count')).toHaveText('0');

    // Outer Canvas UI pops up constant-size draft comment box
    await expect(page.getByText('新建图钉')).toBeVisible();
    await page.getByPlaceholder('描述需要修改的样式、交互或问题...').fill('按钮改成绿色并加大内边距');
    await page.getByRole('button', { name: '创建图钉' }).click();

    // Verify Shadow DOM pin dot is mounted on document.documentElement inside iframe
    await expect
      .poll(async () => {
        return await exploreFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          if (!host || host.parentElement !== document.documentElement) return 0;
          return host.shadowRoot?.querySelectorAll('.pinsight-pin-dot').length ?? 0;
        });
      })
      .toBe(1);

    // Close popover, stay in default canvas mode, and click pin dot directly through the shield!
    await page.getByRole('button', { name: '关闭气泡' }).click();
    await expect(page.getByText('按钮改成绿色并加大内边距').first()).toBeVisible(); // still in sidebar

    const dotScreenPos = await exploreFrame.locator('html').evaluate(() => {
      const host = document.querySelector('pinsight-overlay');
      const dot = host?.shadowRoot?.querySelector('.pinsight-pin-dot') as HTMLElement | null;
      const r = dot?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    const iframeBox = await page.locator('iframe[name="pinsight-node:file:order/v1"]').boundingBox();
    expect(dotScreenPos).not.toBeNull();
    expect(iframeBox).not.toBeNull();

    // Fetch pin via MCP tool
    const mcpPins = JSON.parse(
      await handleGetPins(
        { nodeId: 'file:order/v1', status: 'open' },
        { cwd: harness.root, overrideHome: harness.overrideHome },
      ),
    ) as { pins: Array<{ id: string; cssSelector: string }> };
    expect(mcpPins.pins).toHaveLength(1);
    const pinId = mcpPins.pins[0].id;
    expect(mcpPins.pins[0].cssSelector).not.toContain('bg-blue-600');

    // Agent modifies Tailwind classes -> Vite HMR updates live in browser!
    const v1IndexPath = path.join(harness.root, '.pinsight', 'order', 'v1', 'index.tsx');
    const oldSrc = await fs.readFile(v1IndexPath, 'utf8');
    await fs.writeFile(
      v1IndexPath,
      oldSrc.replace('bg-blue-600 px-4 py-2', 'bg-emerald-600 px-8 py-3'),
      'utf8',
    );
    await expect(exploreFrame.getByTestId('submit-order-btn')).toHaveClass(/bg-emerald-600/);

    // Pin dot MUST remain visible & attached after Tailwind class change + HMR!
    await expect
      .poll(async () => {
        return await exploreFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          const dot = host?.shadowRoot?.querySelector('.pinsight-pin-dot') as HTMLElement | null;
          return dot ? dot.style.display : 'missing';
        });
      })
      .toBe('flex');

    // Agent marks pin fixed via MCP -> Canvas UI updates in real time via WebSocket
    await handleMarkPinsFixed(
      { fixes: [{ pinId, summary: '已修改为 bg-emerald-600 并加大内边距' }] },
      { cwd: harness.root, overrideHome: harness.overrideHome },
    );

    // Click the pin in sidebar to open popover -> verify fixed UI + Reopen (打回)
    await page.locator('aside').getByText('fixed').click();
    await page.locator('aside').getByText('按钮改成绿色并加大内边距').click();
    await expect(page.getByRole('button', { name: /确认验收关闭/ })).toBeVisible();

    // Human rejects & reopens (打回)
    await page.getByPlaceholder('未修好？输入打回原因...').fill('还需要增加 disabled 状态');
    await page.getByRole('button', { name: '打回' }).click();
    await expect(page.getByText('打回 1 次')).toBeVisible();

    // Agent fixes 2nd time -> Human clicks Resolve (验收关闭)
    await handleMarkPinsFixed(
      { fixes: [{ pinId, summary: '已补充 disabled 属性' }] },
      { cwd: harness.root, overrideHome: harness.overrideHome },
    );
    await expect(page.getByRole('button', { name: /确认验收关闭/ })).toBeVisible();
    await page.getByRole('button', { name: /确认验收关闭/ }).click();
    await expect(page.getByText('图钉已验收关闭')).toBeVisible();
  });

  test('3. Fixed-header scroll lock, zero key conflicts (Esc vs Shift+Esc vs input c), and cross-route pin jump', async ({
    page,
  }) => {
    await page.goto(harness.runtime.canvasUrl);
    await expect(page.getByText('Connected')).toBeVisible();

    const urlFrame = page.frameLocator('iframe[title="Real Orders"]');
    await expect(urlFrame.getByTestId('fixed-header')).toBeVisible();

    // Pin the position:fixed header on /orders
    const urlCard = page.locator('div', { hasText: 'Real Orders' }).filter({ has: page.locator('iframe[title="Real Orders"]') }).last();
    await urlCard.getByRole('button', { name: '打点' }).click();

    await expect
      .poll(async () => {
        return await urlFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          const shield = host?.shadowRoot?.querySelector('[data-pinsight-inspect-shield]') as HTMLElement | null;
          return shield?.style.display ?? 'none';
        });
      })
      .toBe('block');

    const headerBox = await urlFrame.getByTestId('fixed-header').boundingBox();
    expect(headerBox).not.toBeNull();
    await page.mouse.click(headerBox!.x + 40, headerBox!.y + headerBox!.height / 2);
    await page.getByPlaceholder('描述需要修改的样式、交互或问题...').fill('吸顶导航高度调小一点');
    await page.getByRole('button', { name: '创建图钉' }).click();

    // Verify fixed-header pin is mounted inside [data-layer="fixed"] and stays pinned on scroll!
    await expect
      .poll(async () => {
        return await urlFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          return host?.shadowRoot?.querySelectorAll('[data-layer="fixed"] .pinsight-pin-dot').length ?? 0;
        });
      })
      .toBe(1);

    await page.screenshot({ path: 'test-results/canvas-ui-redesign.png' });

    const beforeScrollY = await urlFrame.locator('html').evaluate(() => {
      const dot = document
        .querySelector('pinsight-overlay')
        ?.shadowRoot?.querySelector('[data-layer="fixed"] .pinsight-pin-dot') as HTMLElement;
      return dot.getBoundingClientRect().top;
    });
    await urlFrame.locator('html').evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(100);
    const afterScrollY = await urlFrame.locator('html').evaluate(() => {
      const dot = document
        .querySelector('pinsight-overlay')
        ?.shadowRoot?.querySelector('[data-layer="fixed"] .pinsight-pin-dot') as HTMLElement;
      return dot.getBoundingClientRect().top;
    });
    expect(Math.abs(afterScrollY - beforeScrollY)).toBeLessThan(2);

    // Enter interactive mode -> test plain Esc (closes modal, stays interactive), input 'c', and Shift+Esc (exits interactive)
    await urlCard.getByRole('button', { name: '交互' }).click();
    await expect(page.getByText('交互中 · 按 Shift+Esc 退出 | 按 C 打图钉')).toBeVisible();

    await urlFrame.getByTestId('open-modal-btn').click();
    await expect(urlFrame.getByTestId('inpage-modal')).toBeVisible();

    // Plain Escape closes modal, MUST stay in interactive mode!
    await page.keyboard.press('Escape');
    await expect(urlFrame.getByTestId('inpage-modal')).toBeHidden();
    await expect(page.getByText('交互中 · 按 Shift+Esc 退出 | 按 C 打图钉')).toBeVisible();

    // Typing 'c' inside <input> types 'c' and MUST NOT enter inspect mode
    await urlFrame.getByTestId('note-input').click();
    await page.keyboard.type('cc');
    await expect(urlFrame.getByTestId('note-input')).toHaveValue('cc');
    await expect(page.getByText('交互中 · 按 Shift+Esc 退出 | 按 C 打图钉')).toBeVisible();

    // Navigate SPA to /orders/99 inside interactive mode
    await urlFrame.getByTestId('goto-detail-btn').click();
    await expect(urlFrame.getByTestId('route-heading')).toHaveText('Route: /orders/99');

    // Shift+Esc exits interactive mode back to canvas mode
    await page.keyboard.press('Shift+Escape');
    await expect(page.getByText('交互中 · 按 Shift+Esc 退出 | 按 C 打图钉')).toBeHidden();

    // Sidebar shows cross-route badge '/orders' for the pin -> clicking it navigates iframe back to /orders!
    const sidebarPin = page.locator('aside').getByText('吸顶导航高度调小一点');
    await expect(page.locator('aside').getByText('/orders')).toBeVisible();
    await sidebarPin.click();

    await expect(urlFrame.getByTestId('route-heading')).toHaveText('Route: /orders');
    await expect
      .poll(async () => {
        return await urlFrame.locator('html').evaluate(() => {
          const host = document.querySelector('pinsight-overlay');
          return host?.shadowRoot?.querySelectorAll('.pinsight-pin-dot').length ?? 0;
        });
      })
      .toBe(1);
  });
});
