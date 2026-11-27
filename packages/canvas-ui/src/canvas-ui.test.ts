import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasNode, SpatialPin, VariantMeta } from '@pinsight/shared';
import { clampPopoverPosition } from './components/PinPopover.js';
import { executeHarnessDispatch } from './lib/dispatch.js';
import { formatPinsMarkdown, formatPromotePrompt } from './prompts/templates.js';
import { useCanvasStore } from './store/canvas-store.js';
import { computeFitCamera } from './viewport/InfiniteViewport.js';

afterEach(() => {
  vi.restoreAllMocks();
  useCanvasStore.setState({
    harness: { connected: false, connections: [] },
    pendingDispatches: {},
    ambiguousDispatch: null,
    toast: null,
  });
});

describe('@pinsight/canvas-ui', () => {
  const sampleNode: CanvasNode = {
    id: 'file:order/v2',
    position: { x: 0, y: 0 },
    size: { width: 1280, height: 800 },
    source: { type: 'file', topic: 'order', variant: 'v2' },
  };

  const sampleMeta: VariantMeta = {
    schemaVersion: 1,
    title: '订单抽屉流',
    summary: '顶部 KPI + 抽屉详情流',
    entry: 'index.tsx',
    dimensions: { layout: 'single-drawer', interaction: 'drawer', density: 'comfortable' },
  };

  const samplePin: SpatialPin = {
    id: 'pin_8f3k',
    nodeId: 'file:order/v2',
    url: 'http://localhost:5173/__pinsight/order/v2',
    capturedAt: 1700000000000,
    status: 'open',
    reopenCount: 1,
    anchorState: 'active',
    anchor: {
      cssSelector: 'form > div.order-footer > button:nth-of-type(2)',
      relX: 0.5,
      relY: 0.5,
      viewport: { width: 1280, height: 800 },
      outerHtmlSnippet: '<button type="submit">提交订单</button>',
    },
    messages: [
      { id: 'm1', role: 'human', content: '需要增加 Loading 态', createdAt: 1 },
      { id: 'm2', role: 'agent', content: '已调整颜色', createdAt: 2 },
      { id: 'm3', role: 'human', content: '还没有加 Loading spinner', createdAt: 3 },
    ],
    createdAt: 1,
    updatedAt: 3,
  };

  it('formats structured Pin Markdown and Promote prompts accurately', () => {
    const md = formatPinsMarkdown(
      [samplePin],
      { 'file:order/v2': sampleNode },
      { 'file:order/v2': sampleMeta },
    );
    expect(md).toContain('## UI 修改待办图钉（共 1 项）');
    expect(md).toContain('已打回 1 次');
    expect(md).toContain('form > div.order-footer > button:nth-of-type(2)');
    expect(md).toContain('[Human · 打回]');

    const promote = formatPromotePrompt(sampleNode, sampleMeta, [samplePin]);
    expect(promote).toContain('.pinsight/order/v2/index.tsx');
    expect(promote).toContain('mock.ts');
    expect(promote).toContain('pin_8f3k');
  });

  it('computes auto-fit camera and clamps popover inside viewport edges', () => {
    const cam = computeFitCamera([sampleNode], 1440, 900, 48);
    expect(cam.zoom).toBeGreaterThanOrEqual(0.25);
    expect(cam.zoom).toBeLessThanOrEqual(1);

    // Near right/bottom edge should flip inside viewport
    const clamped = clampPopoverPosition(1250, 780, 340, 320);
    expect(clamped.x).toBeLessThan(1250 - 300);
    expect(clamped.y).toBeLessThan(780 - 200);
  });

  it('updates Zustand canvas store cleanly across mode switches and node lifecycle', () => {
    const store = useCanvasStore.getState();
    store.upsertNode(sampleNode, sampleMeta);
    expect(useCanvasStore.getState().canvas.nodes['file:order/v2']).toEqual(sampleNode);

    store.setNodeMode('file:order/v2', 'inspect');
    expect(useCanvasStore.getState().nodeModes['file:order/v2']).toBe('inspect');

    store.exitAllModes();
    expect(useCanvasStore.getState().nodeModes).toEqual({});

    store.removeNode('file:order/v2');
    expect(useCanvasStore.getState().canvas.nodes['file:order/v2']).toBeUndefined();
  });

  it('tracks DSH harness status, 409 candidates, 504 timeout -> late ack recovery, and fallback copy', async () => {
    const store = useCanvasStore.getState();
    store.setHarnessStatus({
      connected: true,
      connections: [
        {
          clientId: 'cli-web-1',
          harness: 'dsh',
          mode: 'web',
          dispatchable: true,
          canCreateSession: true,
          sessions: [],
        },
      ],
    });
    expect(useCanvasStore.getState().harness.connected).toBe(true);

    // 1. 409 ambiguous candidates -> opens ambiguousDispatch modal preserving requestId
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: 'Multiple harness connections',
          code: 'AMBIGUOUS_HARNESS',
          candidates: [
            {
              clientId: 'cli-web-1',
              harness: 'dsh',
              mode: 'web',
              dispatchable: true,
              canCreateSession: true,
              sessions: [],
            },
            {
              clientId: 'cli-web-2',
              harness: 'dsh',
              mode: 'web',
              dispatchable: true,
              canCreateSession: true,
              sessions: [],
            },
          ],
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const ok409 = await executeHarnessDispatch({
      payload: { requestId: 'req_ambig_ui_1', kind: 'pins', pinIds: ['pin_8f3k'] },
      label: '直投 1 条待修复图钉',
    });
    expect(ok409).toBe(false);
    expect(useCanvasStore.getState().ambiguousDispatch?.payload.requestId).toBe('req_ambig_ui_1');
    expect(useCanvasStore.getState().ambiguousDispatch?.candidates).toHaveLength(2);

    // 2. 504 timeout -> marks unknown; late WS harness:dispatch-result updates to succeeded
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: false,
          code: 'DISPATCH_TIMEOUT',
          requestId: 'req_timeout_ui_1',
          error: 'Timeout',
        }),
        { status: 504, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await executeHarnessDispatch({
      payload: { requestId: 'req_timeout_ui_1', kind: 'promote', nodeId: 'file:order/v2' },
      label: '直投移交方案',
    });
    expect(useCanvasStore.getState().pendingDispatches['req_timeout_ui_1']?.status).toBe('unknown');

    useCanvasStore.getState().applyDispatchResult({
      requestId: 'req_timeout_ui_1',
      ok: true,
      sessionId: 'sess_late_1',
      queued: true,
    });
    expect(useCanvasStore.getState().pendingDispatches['req_timeout_ui_1']?.status).toBe(
      'succeeded',
    );
    expect(useCanvasStore.getState().toast).toContain('sess_late_1');

    // 3. 503 offline -> triggers fallback copy callback
    const fallbackCopy = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Offline', code: 'HARNESS_OFFLINE' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await executeHarnessDispatch({
      payload: { requestId: 'req_offline_ui_1', kind: 'pins', pinIds: ['pin_8f3k'] },
      label: '直投图钉',
      onFallbackCopy: fallbackCopy,
    });
    expect(fallbackCopy).toHaveBeenCalledTimes(1);
  });
});
