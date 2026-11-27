export const PROMOTE_REQUIREMENTS: readonly string[] = [
  '复用该方案的 UI 结构与样式规范，按当前项目 `src/` 目录约定与路由配置正式注册页面；',
  '将方案中的 `mock.ts` 模拟数据替换为项目真实 API Service / 数据源与状态管理；',
  '保留组件库主题与已有交互细节，确保无编译与类型错误；',
  '完成后请直接告知新注册的本地访问路由 URL（如 `/orders/new`），我将添加到画布中继续做 1→100 精修。',
];

export interface PinsDispatchInstructionInput {
  pinIds: string[];
  nodeId?: string;
}

export interface PromoteDispatchInstructionInput {
  nodeId: string;
  entryPath: string;
  title?: string;
  openPinCount: number;
}

function sanitizeInlineLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/[\r\n`]+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > 80 ? `${cleaned.slice(0, 77)}...` : cleaned;
}

export function buildPinsDispatchInstruction(input: PinsDispatchInstructionInput): string {
  const idList = input.pinIds.map((id) => `\`${id}\``).join('、');
  const scope = input.nodeId ? `（限定节点 \`${input.nodeId}\`）` : '';
  return [
    `请处理 Pinsight 画布中的 ${input.pinIds.length} 项待修复 UI 图钉${scope}：${idList}。`,
    '请先调用 `pinsight_get_pins` 获取完整图钉详情与定位信息，按要求完成修改并通过 `pinsight_get_errors` 确认无编译/运行时错误后，调用 `pinsight_mark_pins_fixed` 标记对应图钉已修复。',
  ].join('\n');
}

export function buildPromoteDispatchInstruction(input: PromoteDispatchInstructionInput): string {
  const safeTitle = sanitizeInlineLabel(input.title);
  const label = safeTitle ? `「${safeTitle}」（\`${input.nodeId}\`）` : `\`${input.nodeId}\``;
  const pinHint =
    input.openPinCount > 0
      ? `该方案当前还有 ${input.openPinCount} 项未关闭图钉，请一并调用 \`pinsight_get_pins\`（nodeId=\`${input.nodeId}\`）读取并在落盘时同步处理。`
      : '当前无未关闭图钉。';

  return [
    `请将 Pinsight 探索方案 ${label} 正式移交落入真实工程 \`src/\`（入口文件：\`${input.entryPath}\`）。`,
    `请先调用 \`pinsight_get_overview\` 查看方案元信息；${pinHint}`,
    '',
    '### 落地要求',
    ...PROMOTE_REQUIREMENTS.map((req, idx) => `${idx + 1}. ${req}`),
  ].join('\n');
}
