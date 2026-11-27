import fs from 'node:fs/promises';
import path from 'node:path';
import { type ArtifactEvent, ArtifactEventSchema, pathExists } from '@pinsight/shared';

export interface StatsSummary {
  totalEvents: number;
  fixedCount: number;
  reopenFromFixedCount: number;
  reopenRate: number | null;
  deliveryFrictionSamplesMs: number[];
  deliveryFrictionMedianMs: number | null;
  explorePromoteCount: number;
  comboMatchedCount: number;
  comboUsageRate: number | null;
  trialLogEntries: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export async function computeStats(workspaceRoot: string): Promise<StatsSummary> {
  const artifactsDir = path.join(workspaceRoot, '.pinsight');
  const eventsPath = path.join(artifactsDir, '.events.jsonl');
  const trialLogPath = path.join(artifactsDir, 'trial-log.md');

  const events: ArtifactEvent[] = [];
  if (await pathExists(eventsPath)) {
    const raw = await fs.readFile(eventsPath, 'utf8');
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = ArtifactEventSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) events.push(parsed.data);
      } catch {
        // skip malformed line
      }
    }
  }
  events.sort((a, b) => a.ts - b.ts);

  const fixedCount = events.filter((e) => e.type === 'pin_fixed').length;
  const reopenFromFixedCount = events.filter(
    (e) => e.type === 'pin_reopened' && e.fromStatus === 'fixed',
  ).length;
  const reopenRate = fixedCount > 0 ? reopenFromFixedCount / fixedCount : null;

  // Delivery friction: last pin_created in each batch -> immediately following mcp_get_pins, pin_copied, or dsh_dispatched
  const deliveryFrictionSamplesMs: number[] = [];
  let lastPinCreatedTs: number | null = null;
  for (const ev of events) {
    if (ev.type === 'pin_created') {
      lastPinCreatedTs = ev.ts;
    } else if (
      (ev.type === 'mcp_get_pins' || ev.type === 'pin_copied' || ev.type === 'dsh_dispatched') &&
      lastPinCreatedTs !== null
    ) {
      const delta = ev.ts - lastPinCreatedTs;
      if (delta >= 0 && delta <= 30 * 60 * 1000) {
        deliveryFrictionSamplesMs.push(delta);
      }
      lastPinCreatedTs = null;
    }
  }

  // Combo usage rate: promotes followed by a URL-node pin_created within 24h (supplemented by trial-log.md)
  const promotes = events.filter(
    (e) => e.type === 'promote_copied' || (e.type === 'dsh_dispatched' && e.kind === 'promote'),
  );
  const urlPinCreates = events.filter(
    (e) => e.type === 'pin_created' && e.nodeId.startsWith('url:'),
  );
  let comboMatchedCount = 0;
  for (const p of promotes) {
    const matched = urlPinCreates.some(
      (u) => u.ts >= p.ts && u.ts - p.ts <= 24 * 60 * 60 * 1000,
    );
    if (matched) comboMatchedCount++;
  }

  let trialLogEntries = 0;
  if (await pathExists(trialLogPath)) {
    const raw = await fs.readFile(trialLogPath, 'utf8');
    trialLogEntries = raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => {
        if (!line || line.startsWith('<!--')) return false;
        if (/^-\s+/.test(line)) return true;
        if (/^\|/.test(line)) {
          // Exclude markdown table separator lines (| :--- | --- |) and header rows
          if (/^\|[\s|:-]+$/.test(line)) return false;
          if (/^\|\s*(?:日期|需求名?|Date|Task)\s*\|/i.test(line)) return false;
          return true;
        }
        return false;
      }).length;
  }

  const comboUsageRate = promotes.length > 0 ? comboMatchedCount / promotes.length : null;

  return {
    totalEvents: events.length,
    fixedCount,
    reopenFromFixedCount,
    reopenRate,
    deliveryFrictionSamplesMs,
    deliveryFrictionMedianMs: median(deliveryFrictionSamplesMs),
    explorePromoteCount: promotes.length,
    comboMatchedCount,
    comboUsageRate,
    trialLogEntries,
  };
}

export function formatStatsReport(summary: StatsSummary): string {
  const pct = (v: number | null) => (v === null ? 'N/A' : `${(v * 100).toFixed(1)}%`);
  const sec = (ms: number | null) => (ms === null ? 'N/A' : `${(ms / 1000).toFixed(2)}s`);

  const lines = [
    '=== Pinsight M0 验证看板 ===',
    `事件总数: ${summary.totalEvents} | trial-log.md 登记条目: ${summary.trialLogEntries}`,
    `1. 打回率 (门槛 <= 30%): ${pct(summary.reopenRate)} (${summary.reopenFromFixedCount}/${summary.fixedCount})`,
    `2. 投递摩擦中位数 (门槛 < 15s): ${sec(summary.deliveryFrictionMedianMs)} (样本 ${summary.deliveryFrictionSamplesMs.length} 批)`,
    `3. 组合使用率近似统计 (门槛 >= 50%): ${pct(summary.comboUsageRate)} (${summary.comboMatchedCount}/${summary.explorePromoteCount}，建议结合 trial-log.md 人工复核)`,
  ];
  return lines.join('\n');
}
