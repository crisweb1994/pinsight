import type { CanvasNode, SpatialPin, VariantMeta } from '@pinsight/shared';

const STATUS_LABELS: Record<SpatialPin['status'], string> = {
  open: '待修复',
  fixed: '待验收',
  resolved: '已关闭',
};

export function formatPinsMarkdown(
  pins: SpatialPin[],
  nodes: Record<string, CanvasNode>,
  variantMetas: Record<string, VariantMeta>,
): string {
  if (pins.length === 0) return '当前没有可投递的图钉。';

  const lines: string[] = [`## UI 修改待办图钉（共 ${pins.length} 项）`, ''];

  pins.forEach((pin, idx) => {
    const node = nodes[pin.nodeId];
    const meta = variantMetas[pin.nodeId];
    const reopenSuffix = pin.reopenCount > 0 ? `（已打回 ${pin.reopenCount} 次）` : '';
    const locationDetail =
      node?.source.type === 'file'
        ? `\`${pin.nodeId}\`（\`.pinsight/${node.source.topic}/${node.source.variant}/${meta?.entry ?? 'index.tsx'}\`）`
        : `\`${pin.nodeId}\`（${node?.source.type === 'url' ? node.source.startUrl : pin.url}）`;

    lines.push(`### Pin #${idx + 1} [\`${pin.id}\`] · ${STATUS_LABELS[pin.status]}${reopenSuffix}`);
    lines.push(`- **归属节点**：${locationDetail}`);
    lines.push(
      `- **页面地址**：\`${pin.url}\`（视口 \`${pin.anchor.viewport.width}×${pin.anchor.viewport.height}\`）`,
    );
    lines.push(`- **DOM 选择器**：\`${pin.anchor.cssSelector}\``);
    lines.push('- **HTML 上下文切片**：');
    lines.push('  ```html');
    for (const htmlLine of pin.anchor.outerHtmlSnippet.split('\n')) {
      lines.push(`  ${htmlLine}`);
    }
    lines.push('  ```');
    lines.push('- **沟通线程**：');
    pin.messages.forEach((msg, mIdx) => {
      const roleLabel =
        msg.role === 'agent'
          ? 'Agent'
          : mIdx > 0 && pin.reopenCount > 0
            ? 'Human · 打回'
            : 'Human';
      lines.push(`  ${mIdx + 1}. [${roleLabel}] ${msg.content}`);
    });
    lines.push('');
  });

  return lines.join('\n').trim();
}

export function formatPromotePrompt(
  node: CanvasNode,
  meta: VariantMeta | undefined,
  openPins: SpatialPin[],
): string {
  if (node.source.type !== 'file') {
    return `请针对页面节点 ${node.id}（${node.source.startUrl}）继续优化。`;
  }

  const dirPath = `.pinsight/${node.source.topic}/${node.source.variant}`;
  const entryFile = `${dirPath}/${meta?.entry ?? 'index.tsx'}`;
  const lines: string[] = [
    `请将探索方案 **${meta?.title ?? node.id}** 正式移交落入真实工程 \`src/\`：`,
    '',
    `- **方案节点 ID**：\`${node.id}\``,
    `- **方案源码目录**：\`${dirPath}/\``,
    `- **方案入口文件**：\`${entryFile}\``,
  ];

  if (meta?.summary) {
    lines.push(`- **设计摘要**：${meta.summary}`);
  }
  if (meta?.dimensions) {
    lines.push(
      `- **设计维度**：布局=${meta.dimensions.layout}｜交互=${meta.dimensions.interaction}｜密度=${meta.dimensions.density}`,
    );
  }

  lines.push('');
  lines.push('### 落地要求');
  lines.push('1. 复用该方案的 UI 结构与样式规范，按当前项目 `src/` 目录约定与路由配置正式注册页面；');
  lines.push('2. 将方案中的 `mock.ts` 模拟数据替换为项目真实 API Service / 数据源与状态管理；');
  lines.push('3. 保留组件库主题与已有交互细节，确保无编译与类型错误；');
  lines.push('4. 完成后请直接告知新注册的本地访问路由 URL（如 `/orders/new`），我将添加到画布中继续做 1→100 精修。');

  if (openPins.length > 0) {
    lines.push('');
    lines.push(`### 同步带入的未关闭图钉（${openPins.length} 项）`);
    openPins.forEach((pin, idx) => {
      const latest = pin.messages[pin.messages.length - 1]?.content ?? '';
      lines.push(`${idx + 1}. [\`${pin.id}\`] \`${pin.anchor.cssSelector}\` — ${latest}`);
    });
  }

  return lines.join('\n');
}
