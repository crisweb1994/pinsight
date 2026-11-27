import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { type CanvasServerHandle, startCanvasServer } from '@pinsight/server';
import { appendJsonLine } from '@pinsight/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeStats,
  createArtifactsMcpServer,
  ensureTrialLogTemplate,
  formatStatsReport,
  handleGetErrors,
  handleGetOverview,
  handleGetPins,
  handleMarkPinsFixed,
  installUiExploreSkill,
  truncatePinMessages,
} from './index.js';

const tempDirs: string[] = [];
const handles: CanvasServerHandle[] = [];

async function makeTempDir(prefix = 'dsh-cli-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return await fs.realpath(dir);
}

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()!.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('pinsight', () => {
  it('truncates long pin threads keeping first message + omission notice + last 4 messages', () => {
    const msgs = Array.from({ length: 8 }, (_, i) => ({
      id: `m${i}`,
      role: (i % 2 === 0 ? 'human' : 'agent') as 'human' | 'agent',
      content: `Message ${i}`,
      createdAt: i,
    }));
    const truncated = truncatePinMessages(msgs);
    expect(truncated).toHaveLength(6);
    expect(truncated[0].content).toBe('Message 0');
    expect(truncated[1].role).toBe('system');
    expect(truncated[5].content).toBe('Message 7');
  });

  it('returns clear offline hint quickly when canvas server is not running', async () => {
    const emptyWs = await makeTempDir();
    const emptyHome = await makeTempDir('dsh-home-');
    const started = Date.now();
    const text = await handleGetOverview({}, { cwd: emptyWs, overrideHome: emptyHome });
    expect(Date.now() - started).toBeLessThan(500);
    expect(text).toContain('npm run dev');
  });

  it('executes all 4 MCP tools end-to-end over MCP protocol against a live canvas server', async () => {
    const wsRoot = await makeTempDir();
    const home = await makeTempDir('dsh-home-');

    const v1Dir = path.join(wsRoot, '.pinsight', 'pricing', 'v1');
    await fs.mkdir(v1Dir, { recursive: true });
    await fs.writeFile(path.join(v1Dir, 'index.tsx'), 'export default () => null;', 'utf8');
    await fs.writeFile(
      path.join(v1Dir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        title: 'Pricing Table',
        summary: 'A'.repeat(200),
        entry: 'index.tsx',
        dimensions: { layout: 'grid', interaction: 'toggle', density: 'comfortable' },
      }),
      'utf8',
    );

    const srv = await startCanvasServer({
      workspaceRoot: wsRoot,
      viteOrigin: 'http://localhost:5173',
      port: 0,
      overrideHome: home,
      watch: false,
      compileCheck: async () => ({ ok: true, errors: [] }),
    });
    handles.push(srv);

    // Seed a pin
    const pin = await srv.storage.createPin({
      nodeId: 'file:pricing/v1',
      url: 'http://localhost:5173/__pinsight/pricing/v1',
      anchor: {
        cssSelector: 'button.upgrade-btn',
        relX: 0.5,
        relY: 0.5,
        viewport: { width: 1280, height: 800 },
        outerHtmlSnippet: '<button class="upgrade-btn">Upgrade</button>',
      },
      message: 'Increase button contrast',
    });

    // Wire MCP Client <-> Server via InMemoryTransport
    const mcpServer = createArtifactsMcpServer({ cwd: wsRoot, overrideHome: home });
    const client = new Client({ name: 'test-agent', version: '0.1.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'pinsight_get_errors',
      'pinsight_get_overview',
      'pinsight_get_pins',
      'pinsight_mark_pins_fixed',
    ]);
    for (const n of names) {
      expect(n).toMatch(/^[a-z0-9_]{1,32}$/);
    }

    // 1. pinsight_get_overview (summary truncated to 120 chars, includes canvasUrl)
    const ovRaw = await handleGetOverview({}, { cwd: wsRoot, overrideHome: home });
    const ov = JSON.parse(ovRaw) as { canvasUrl: string; nodes: Array<{ summary: string }> };
    expect(ov.canvasUrl).toContain('?token=');
    expect(ov.nodes[0].summary.length).toBe(120);

    // 2. pinsight_get_pins
    const pinsCall = await client.callTool({
      name: 'pinsight_get_pins',
      arguments: { nodeId: 'file:pricing/v1', status: 'open' },
    });
    const pinsText = (pinsCall.content as Array<{ text: string }>)[0].text;
    const pinsData = JSON.parse(pinsText) as { count: number; pins: Array<{ id: string }> };
    expect(pinsData.count).toBe(1);
    expect(pinsData.pins[0].id).toBe(pin.id);

    // 3. pinsight_mark_pins_fixed
    const fixedRaw = await handleMarkPinsFixed(
      { fixes: [{ pinId: pin.id, summary: 'Changed button to bg-blue-700' }] },
      { cwd: wsRoot, overrideHome: home },
    );
    expect(JSON.parse(fixedRaw)).toEqual({ updated: [pin.id], skipped: [] });

    // 4. pinsight_get_errors
    const errRaw = await handleGetErrors(
      { nodeId: 'file:pricing/v1' },
      { cwd: wsRoot, overrideHome: home },
    );
    const errData = JSON.parse(errRaw) as {
      node: { compileErrors: unknown[]; runtimeVerification: string; warnings: Array<{ code: string }> };
    };
    expect(errData.node.compileErrors).toHaveLength(0);
    expect(errData.node.warnings.some((w) => w.code === 'missing_preview')).toBe(true);

    await client.close();
  });

  it('installs ui-explore SKILL.md for dsh, claude, and cursor targets', async () => {
    const ws = await makeTempDir();
    const dshPath = await installUiExploreSkill(ws, 'dsh');
    const claudePath = await installUiExploreSkill(ws, 'claude');
    const cursorPath = await installUiExploreSkill(ws, 'cursor');

    expect(dshPath).toContain('.dsh/skills/ui-explore/SKILL.md');
    expect(claudePath).toContain('.claude/skills/ui-explore/SKILL.md');
    expect(cursorPath).toContain('.cursor/rules/ui-explore.mdc');

    const content = await fs.readFile(dshPath, 'utf8');
    expect(content).toContain('MemoryRouter');
    expect(content).toContain('plan.json');
    expect(content).toContain('meta.json');

    const first = await ensureTrialLogTemplate(ws);
    expect(first.created).toBe(true);
    const second = await ensureTrialLogTemplate(ws);
    expect(second.created).toBe(false);
    // Template header + HTML comment example should count as 0 entries
    const emptyStats = await computeStats(ws);
    expect(emptyStats.trialLogEntries).toBe(0);
  });

  it('computes M0 validation metrics from .events.jsonl and trial-log.md', async () => {
    const ws = await makeTempDir();
    const eventsPath = path.join(ws, '.pinsight', '.events.jsonl');
    const baseTs = 1_700_000_000_000;

    await appendJsonLine(eventsPath, {
      ts: baseTs,
      type: 'promote_copied',
      nodeId: 'file:order/v1',
      pinCount: 1,
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 1000,
      type: 'pin_created',
      pinId: 'pin_1',
      nodeId: 'url:abc12345',
      url: 'http://localhost:5173/orders',
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 7000,
      type: 'mcp_get_pins',
      openCount: 1,
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 20000,
      type: 'pin_fixed',
      pinId: 'pin_1',
      nodeId: 'url:abc12345',
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 30000,
      type: 'pin_reopened',
      pinId: 'pin_1',
      nodeId: 'url:abc12345',
      fromStatus: 'fixed',
      reopenCount: 1,
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 40000,
      type: 'pin_fixed',
      pinId: 'pin_1',
      nodeId: 'url:abc12345',
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 50000,
      type: 'pin_fixed',
      pinId: 'pin_2',
      nodeId: 'url:abc12345',
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 60000,
      type: 'pin_fixed',
      pinId: 'pin_3',
      nodeId: 'url:abc12345',
    });

    await fs.writeFile(
      path.join(ws, '.pinsight', 'trial-log.md'),
      '- 订单改版 | 新页面 | 用了画布\n- 详情精修 | 精修 | 用了画布\n',
      'utf8',
    );

    const stats = await computeStats(ws);
    expect(stats.reopenRate).toBe(0.25); // 1/4 <= 30%
    expect(stats.deliveryFrictionMedianMs).toBe(6000); // 6s < 15s
    expect(stats.comboUsageRate).toBe(1); // 1/1 >= 50%
    expect(stats.trialLogEntries).toBe(2);

    const report = formatStatsReport(stats);
    expect(report).toContain('25.0%');
    expect(report).toContain('6.00s');
  });

  it('includes dsh_dispatched events in delivery friction and promote combo usage rate', async () => {
    const ws = await makeTempDir();
    const eventsPath = path.join(ws, '.pinsight', '.events.jsonl');
    const baseTs = 1_700_000_100_000;

    await appendJsonLine(eventsPath, {
      ts: baseTs,
      type: 'dsh_dispatched',
      kind: 'promote',
      pinIds: [],
      nodeId: 'file:checkout/v1',
      sessionId: 'sess_1',
      latencyMs: 90,
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 2000,
      type: 'pin_created',
      pinId: 'pin_dsh_1',
      nodeId: 'url:checkout',
      url: 'http://localhost:5173/checkout',
    });
    await appendJsonLine(eventsPath, {
      ts: baseTs + 5000,
      type: 'dsh_dispatched',
      kind: 'pins',
      pinIds: ['pin_dsh_1'],
      nodeId: 'url:checkout',
      sessionId: 'sess_1',
      latencyMs: 110,
    });

    const stats = await computeStats(ws);
    expect(stats.deliveryFrictionSamplesMs).toEqual([3000]);
    expect(stats.deliveryFrictionMedianMs).toBe(3000);
    expect(stats.explorePromoteCount).toBe(1);
    expect(stats.comboMatchedCount).toBe(1);
    expect(stats.comboUsageRate).toBe(1);
  });
});
