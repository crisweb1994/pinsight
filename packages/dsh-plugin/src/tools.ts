import {
  type DiscoveryResult,
  type PinMessage,
  type SpatialPin,
  discoverActiveInstance,
} from '@pinsight/shared';
import { z } from 'zod';
import type { Disposer, DshAgent, DshContext, DshToolDefinition, DshToolExecContext } from './dsh-types.js';

export interface PinsightToolsHost {
  getSessionCwd: (agent?: DshAgent) => string | undefined;
}

export interface PinsightToolsOptions {
  defaultWorkspace?: string;
  overrideHome?: string;
}

function truncatePinMessages(
  messages: PinMessage[],
): Array<PinMessage | { role: 'system'; content: string }> {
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

async function callServerApi<T>(
  host: PinsightToolsHost,
  options: PinsightToolsOptions,
  exec: DshToolExecContext,
  explicitWorkspace: string | undefined,
  apiPath: string,
  init?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const sessionCwd = host.getSessionCwd(exec.agent);
  const workspace = explicitWorkspace ?? options.defaultWorkspace;
  const discovery = await discoverActiveInstance({
    workspace,
    cwd: sessionCwd,
    overrideHome: options.overrideHome,
    // Prevent cross-project leak: when the calling session has a known cwd, never fall back to an unrelated project
    allowGlobalFallback: sessionCwd ? false : true,
  });

  if (discovery.status !== 'found') {
    return { ok: false, error: formatDiscoveryError(discovery) };
  }

  const { instance } = discovery;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  timer.unref?.();

  const onExecAbort = () => controller.abort();
  exec.signal?.addEventListener('abort', onExecAbort, { once: true });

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
        error: body.error ?? `Canvas server returned HTTP ${res.status}`,
      };
    }
    return { ok: true, data: body };
  } catch (err) {
    return {
      ok: false,
      error: `无法连接画布服务（${instance.canvasOrigin}）：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
    exec.signal?.removeEventListener('abort', onExecAbort);
  }
}

const GetOverviewArgsSchema = z.object({
  workspace: z.string().min(1).optional(),
});

const GetPinsArgsSchema = z.object({
  nodeId: z.string().min(1).optional(),
  status: z.enum(['open', 'fixed', 'resolved', 'all']).default('open'),
  workspace: z.string().min(1).optional(),
});

const MarkPinsFixedArgsSchema = z.object({
  fixes: z
    .array(
      z.object({
        pinId: z.string().min(1),
        summary: z.string().min(1).max(500),
      }),
    )
    .min(1),
  workspace: z.string().min(1).optional(),
});

const GetErrorsArgsSchema = z.object({
  nodeId: z.string().min(1).optional(),
  workspace: z.string().min(1).optional(),
});

function renderJsonOutput(_args: unknown, value: Record<string, unknown>) {
  return [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }];
}

const GENERIC_OBJECT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
};

export function createPinsightToolDefinitions(
  host: PinsightToolsHost,
  options: PinsightToolsOptions = {},
): DshToolDefinition<Record<string, unknown>, Record<string, unknown>>[] {
  const getOverviewTool: DshToolDefinition<Record<string, unknown>, Record<string, unknown>> = {
    name: 'pinsight_get_overview',
    description:
      '返回画布节点摘要（节点 ID、类型、磁盘路径 / URL、设计摘要、各状态图钉计数）、画布是否在线及带 Token 的画布访问链接。',
    parameters: {
      type: 'object',
      properties: {
        workspace: {
          type: 'string',
          description: '多前端项目并存时指定目标项目根目录绝对路径',
        },
      },
    },
    output: {
      schema: GENERIC_OBJECT_OUTPUT_SCHEMA,
      render: renderJsonOutput,
    },
    async execute(rawArgs, exec) {
      const parsed = GetOverviewArgsSchema.parse(rawArgs ?? {});
      const res = await callServerApi<OverviewApiResponse>(
        host,
        options,
        exec,
        parsed.workspace,
        '/api/v1/overview',
      );
      if (!res.ok) return { ok: false, error: res.error };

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

      return {
        workspaceRoot: data.workspaceRoot,
        canvasUrl: data.canvasUrl,
        isCanvasOnline: data.isCanvasOnline,
        hasPreviewTsx: data.hasPreviewTsx,
        ...(data.warnings.length > 0 ? { warnings: data.warnings } : {}),
        totalNodes: data.nodes.length,
        nodes: truncatedNodes,
        ...(data.nodes.length > 20
          ? { truncated: `Showing first 20 of ${data.nodes.length} nodes` }
          : {}),
      };
    },
  };

  const getPinsTool: DshToolDefinition<Record<string, unknown>, Record<string, unknown>> = {
    name: 'pinsight_get_pins',
    description:
      '拉取指定节点或全局的 DOM 图钉列表（含 CSS Selector、精简 HTML 切片、页面 URL、完整沟通线程与打回次数）。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: {
          type: 'string',
          description: '按节点 ID 过滤，如 "file:order/v2" 或 "url:k9x2m4p1"；省略则拉取全局',
        },
        status: {
          type: 'string',
          enum: ['open', 'fixed', 'resolved', 'all'],
          description: '按状态过滤，默认 open',
        },
        workspace: {
          type: 'string',
          description: '多前端项目并存时指定目标项目根目录绝对路径',
        },
      },
    },
    output: {
      schema: GENERIC_OBJECT_OUTPUT_SCHEMA,
      render: renderJsonOutput,
    },
    async execute(rawArgs, exec) {
      const parsed = GetPinsArgsSchema.parse(rawArgs ?? {});
      const params = new URLSearchParams();
      params.set('source', 'mcp');
      params.set('status', parsed.status);
      if (parsed.nodeId) params.set('nodeId', parsed.nodeId);

      const res = await callServerApi<{ pins: SpatialPin[] }>(
        host,
        options,
        exec,
        parsed.workspace,
        `/api/v1/pins?${params.toString()}`,
      );
      if (!res.ok) return { ok: false, error: res.error };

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

      return { count: compactPins.length, pins: compactPins };
    },
  };

  const markPinsFixedTool: DshToolDefinition<Record<string, unknown>, Record<string, unknown>> = {
    name: 'pinsight_mark_pins_fixed',
    description:
      '将已修复的 open 图钉批量流转为 fixed（待人类验收）并附带修改说明。Agent 无权直接将图钉标为 resolved。',
    parameters: {
      type: 'object',
      properties: {
        fixes: {
          type: 'array',
          description: '批量标记已修复的图钉列表',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              pinId: { type: 'string', description: '图钉 ID' },
              summary: {
                type: 'string',
                description: '向人类验收者说明具体修改了哪些文件与样式/逻辑（<=500字）',
              },
            },
            required: ['pinId', 'summary'],
          },
        },
        workspace: {
          type: 'string',
          description: '多前端项目并存时指定目标项目根目录绝对路径',
        },
      },
      required: ['fixes'],
    },
    output: {
      schema: GENERIC_OBJECT_OUTPUT_SCHEMA,
      render: renderJsonOutput,
    },
    async execute(rawArgs, exec) {
      const parsed = MarkPinsFixedArgsSchema.parse(rawArgs ?? {});
      const res = await callServerApi<{
        updated: string[];
        skipped: Array<{ pinId: string; reason: string }>;
      }>(host, options, exec, parsed.workspace, '/api/v1/pins/mark-fixed', {
        method: 'POST',
        body: JSON.stringify({ fixes: parsed.fixes }),
      });
      if (!res.ok) return { ok: false, error: res.error };
      return res.data;
    },
  };

  const getErrorsTool: DshToolDefinition<Record<string, unknown>, Record<string, unknown>> = {
    name: 'pinsight_get_errors',
    description:
      '读取指定节点（或全部节点）的编译报错、运行时异常栈、console.error（带 stale 新鲜度标记）与非阻塞警告。',
    parameters: {
      type: 'object',
      properties: {
        nodeId: {
          type: 'string',
          description: '指定节点 ID；省略则返回所有节点摘要',
        },
        workspace: {
          type: 'string',
          description: '多前端项目并存时指定目标项目根目录绝对路径',
        },
      },
    },
    output: {
      schema: GENERIC_OBJECT_OUTPUT_SCHEMA,
      render: renderJsonOutput,
    },
    async execute(rawArgs, exec) {
      const parsed = GetErrorsArgsSchema.parse(rawArgs ?? {});
      const qs = parsed.nodeId ? `?nodeId=${encodeURIComponent(parsed.nodeId)}` : '';
      const res = await callServerApi<Record<string, unknown>>(
        host,
        options,
        exec,
        parsed.workspace,
        `/api/v1/errors${qs}`,
      );
      if (!res.ok) return { ok: false, error: res.error };
      return res.data;
    },
  };

  return [getOverviewTool, getPinsTool, markPinsFixedTool, getErrorsTool];
}

export function registerPinsightTools(
  ctx: DshContext,
  host: PinsightToolsHost,
  options: PinsightToolsOptions = {},
): Disposer {
  const definitions = createPinsightToolDefinitions(host, options);
  const disposers = definitions.map((def) => ctx.tools.register(def));
  return () => {
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // ignore double dispose
      }
    }
  };
}
