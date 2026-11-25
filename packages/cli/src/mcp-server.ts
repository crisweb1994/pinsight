import {
  type DiscoveryResult,
  type PinMessage,
  type SpatialPin,
  discoverActiveInstance,
} from '@pinsight/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

export interface McpRuntimeOptions {
  defaultRoot?: string;
  cwd?: string;
  overrideHome?: string;
}

export function truncatePinMessages(messages: PinMessage[]): Array<
  | PinMessage
  | {
      role: 'system';
      content: string;
    }
> {
  if (messages.length <= 5) return messages;
  const omittedCount = messages.length - 5;
  return [
    messages[0],
    {
      role: 'system',
      content: `... (${omittedCount} earlier messages omitted to stay within token budget) ...`,
    },
    ...messages.slice(-4),
  ];
}

function formatDiscoveryError(result: Exclude<DiscoveryResult, { status: 'found' }>): string {
  if (result.status === 'ambiguous') {
    const list = result.candidates
      .map((c) => `- ${c.workspaceRoot} (${c.canvasUrl})`)
      .join('\n');
    return `检测到多个活跃的 pinsight 画布实例，请在工具参数中传入 workspace 指定目标项目根目录：\n${list}`;
  }
  return result.reason;
}

async function callServerApi<T>(
  options: McpRuntimeOptions,
  workspace: string | undefined,
  apiPath: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; message: string }> {
  const discovery = await discoverActiveInstance({
    workspace: workspace ?? options.defaultRoot,
    cwd: options.cwd,
    overrideHome: options.overrideHome,
  });
  if (discovery.status !== 'found') {
    return { ok: false, message: formatDiscoveryError(discovery) };
  }

  const { instance } = discovery;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${instance.canvasOrigin}${apiPath}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${instance.token}`,
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) {
      return {
        ok: false,
        message: body.error ?? `Canvas server returned HTTP ${res.status}`,
      };
    }
    return { ok: true, data: body };
  } catch (err) {
    return {
      ok: false,
      message: `无法连接画布服务（${instance.canvasOrigin}）：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

interface OverviewApiResponse {
  workspaceRoot: string;
  viteOrigin: string;
  canvasOrigin: string;
  canvasUrl: string;
  isCanvasOnline: boolean;
  hasPreviewTsx: boolean;
  warnings: Array<{ code: string; message: string }>;
  nodes: Array<{
    id: string;
    type: 'file' | 'url';
    title: string;
    summary?: string;
    entryPath?: string;
    startUrl?: string;
    previewUrl: string;
    dimensions?: { layout: string; interaction: string; density: string };
    parentIds?: string[];
    pinCounts: { open: number; fixed: number; resolved: number };
  }>;
}

export async function handleGetOverview(
  input: { workspace?: string },
  options: McpRuntimeOptions = {},
): Promise<string> {
  const res = await callServerApi<OverviewApiResponse>(options, input.workspace, '/api/v1/overview');
  if (!res.ok) return res.message;

  const data = res.data;
  const truncatedNodes = data.nodes.slice(0, 20).map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    ...(n.summary ? { summary: n.summary.slice(0, 120) } : {}),
    ...(n.entryPath ? { entryPath: n.entryPath } : {}),
    ...(n.startUrl ? { startUrl: n.startUrl } : {}),
    previewUrl: n.previewUrl,
    ...(n.parentIds && n.parentIds.length > 0 ? { parentIds: n.parentIds } : {}),
    pinCounts: n.pinCounts,
  }));

  const payload = {
    workspaceRoot: data.workspaceRoot,
    canvasUrl: data.canvasUrl,
    isCanvasOnline: data.isCanvasOnline,
    hasPreviewTsx: data.hasPreviewTsx,
    ...(data.warnings.length > 0 ? { warnings: data.warnings } : {}),
    totalNodes: data.nodes.length,
    nodes: truncatedNodes,
    ...(data.nodes.length > 20 ? { truncated: `Showing first 20 of ${data.nodes.length} nodes` } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export async function handleGetPins(
  input: { nodeId?: string; status?: 'open' | 'fixed' | 'resolved' | 'all'; workspace?: string },
  options: McpRuntimeOptions = {},
): Promise<string> {
  const params = new URLSearchParams();
  params.set('source', 'mcp');
  params.set('status', input.status ?? 'open');
  if (input.nodeId) params.set('nodeId', input.nodeId);

  const res = await callServerApi<{ pins: SpatialPin[] }>(
    options,
    input.workspace,
    `/api/v1/pins?${params.toString()}`,
  );
  if (!res.ok) return res.message;

  const compactPins = res.data.pins.map((pin) => ({
    id: pin.id,
    nodeId: pin.nodeId,
    url: pin.url,
    status: pin.status,
    reopenCount: pin.reopenCount,
    viewport: pin.anchor.viewport,
    cssSelector: pin.anchor.cssSelector,
    outerHtmlSnippet:
      pin.anchor.outerHtmlSnippet.length > 600
        ? `${pin.anchor.outerHtmlSnippet.slice(0, 597)}...`
        : pin.anchor.outerHtmlSnippet,
    messages: truncatePinMessages(pin.messages).map((m) => ({
      role: m.role,
      content: m.content.length > 400 ? `${m.content.slice(0, 397)}...` : m.content,
    })),
  }));

  return JSON.stringify({ count: compactPins.length, pins: compactPins }, null, 2);
}

export async function handleMarkPinsFixed(
  input: { fixes: Array<{ pinId: string; summary: string }>; workspace?: string },
  options: McpRuntimeOptions = {},
): Promise<string> {
  const res = await callServerApi<{
    updated: string[];
    skipped: Array<{ pinId: string; reason: string }>;
  }>(options, input.workspace, '/api/v1/pins/mark-fixed', {
    method: 'POST',
    body: JSON.stringify({ fixes: input.fixes }),
  });
  if (!res.ok) return res.message;
  return JSON.stringify(res.data, null, 2);
}

export async function handleGetErrors(
  input: { nodeId?: string; workspace?: string },
  options: McpRuntimeOptions = {},
): Promise<string> {
  const qs = input.nodeId ? `?nodeId=${encodeURIComponent(input.nodeId)}` : '';
  const res = await callServerApi<Record<string, unknown>>(
    options,
    input.workspace,
    `/api/v1/errors${qs}`,
  );
  if (!res.ok) return res.message;
  return JSON.stringify(res.data, null, 2);
}

export function createArtifactsMcpServer(options: McpRuntimeOptions = {}): McpServer {
  const server = new McpServer({
    name: 'pinsight',
    version: '0.1.0',
  });

  server.tool(
    'pinsight_get_overview',
    '返回画布节点摘要（节点 ID、类型、磁盘路径 / URL、设计摘要、各状态图钉计数）、画布是否在线及带 Token 的画布访问链接。',
    {
      workspace: z.string().optional().describe('多前端项目并存时指定目标项目根目录绝对路径'),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handleGetOverview(args, options) }],
    }),
  );

  server.tool(
    'pinsight_get_pins',
    '拉取指定节点或全局的 DOM 图钉列表（含 CSS Selector、精简 HTML 切片、页面 URL、完整沟通线程与打回次数）。',
    {
      nodeId: z
        .string()
        .optional()
        .describe('按节点 ID 过滤，如 "file:order/v2" 或 "url:k9x2m4p1"；省略则拉取全局'),
      status: z.enum(['open', 'fixed', 'resolved', 'all']).default('open'),
      workspace: z.string().optional().describe('多前端项目并存时指定目标项目根目录绝对路径'),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handleGetPins(args, options) }],
    }),
  );

  server.tool(
    'pinsight_mark_pins_fixed',
    '将已修复的 open 图钉批量流转为 fixed（待人类验收）并附带修改说明。Agent 无权直接将图钉标为 resolved。',
    {
      fixes: z
        .array(
          z.object({
            pinId: z.string().describe('图钉 ID'),
            summary: z.string().max(500).describe('向人类验收者说明具体修改了哪些文件与样式/逻辑'),
          }),
        )
        .min(1),
      workspace: z.string().optional().describe('多前端项目并存时指定目标项目根目录绝对路径'),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handleMarkPinsFixed(args, options) }],
    }),
  );

  server.tool(
    'pinsight_get_errors',
    '读取指定节点（或全部节点）的编译报错、运行时异常栈、console.error（带 stale 新鲜度标记）与非阻塞警告。',
    {
      nodeId: z.string().optional().describe('指定节点 ID；省略则返回所有节点摘要'),
      workspace: z.string().optional().describe('多前端项目并存时指定目标项目根目录绝对路径'),
    },
    async (args) => ({
      content: [{ type: 'text', text: await handleGetErrors(args, options) }],
    }),
  );

  return server;
}

export async function runStdioMcpServer(options: McpRuntimeOptions = {}): Promise<void> {
  const server = createArtifactsMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
