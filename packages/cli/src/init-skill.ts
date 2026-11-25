import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathExists } from '@pinsight/shared';

export type SkillTarget = 'dsh' | 'claude' | 'cursor';

export function resolveBundledSkillPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../skills/ui-explore/SKILL.md'),
    path.resolve(here, '../../../skills/ui-explore/SKILL.md'),
  ];
  return candidates[0];
}

export async function findBundledSkillContent(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../skills/ui-explore/SKILL.md'),
    path.resolve(here, '../../../skills/ui-explore/SKILL.md'),
  ];
  for (const p of candidates) {
    if (await pathExists(p)) {
      return await fs.readFile(p, 'utf8');
    }
  }
  throw new Error('Bundled ui-explore SKILL.md not found');
}

export async function installUiExploreSkill(
  workspaceRoot: string,
  target: SkillTarget = 'dsh',
): Promise<string> {
  const content = await findBundledSkillContent();
  let destPath: string;
  if (target === 'claude') {
    destPath = path.join(workspaceRoot, '.claude', 'skills', 'ui-explore', 'SKILL.md');
  } else if (target === 'cursor') {
    destPath = path.join(workspaceRoot, '.cursor', 'rules', 'ui-explore.mdc');
  } else {
    destPath = path.join(workspaceRoot, '.dsh', 'skills', 'ui-explore', 'SKILL.md');
  }

  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, content, 'utf8');
  return destPath;
}

export const DEFAULT_TRIAL_LOG_TEMPLATE = `# Pinsight M0 试用分母登记表（trial-log）

> 每个前端页面 / UI 改版 / 精修需求开始时记录一行（无论是否打开画布），用于结算时通过 \`npx pinsight stats\` 核对使用率分母。

| 日期 | 需求名 | 类型（新页面/改版/精修） | 是否用了画布（是/否） | 备注 / 未用原因 |
| :--- | :--- | :--- | :---: | :--- |
<!-- 示例：| 2026-11-26 | 订单列表改版 | 改版 | 是 | 先比稿 3 套方案，再落入 src/ 用图钉精修 | -->
`;

export async function ensureTrialLogTemplate(
  workspaceRoot: string,
): Promise<{ path: string; created: boolean }> {
  const destPath = path.join(workspaceRoot, '.pinsight', 'trial-log.md');
  if (await pathExists(destPath)) {
    return { path: destPath, created: false };
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  await fs.writeFile(destPath, DEFAULT_TRIAL_LOG_TEMPLATE, 'utf8');
  return { path: destPath, created: true };
}
