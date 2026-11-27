import crypto from 'node:crypto';
import type { HarnessClientMode, HarnessSessionSummary } from '@pinsight/shared';
import type {
  DispatchOutcome,
  HarnessDispatchMessage,
  PinsightBridgeClient,
  WorkspaceHarnessState,
  WorkspaceStateSnapshot,
} from './bridge-client.js';
import type {
  Disposer,
  DshAgent,
  DshAgentsService,
  DshConnectionService,
  DshContext,
  DshLoaderService,
  DshSessionControllerService,
  DshSessionsService,
  DshSkillsService,
  DshUserMessage,
  DshWorkingDirectoryService,
} from './dsh-types.js';
import {
  canonicalizePath,
  matchPathRelation,
  rankSessionsForWorkspace,
  selectBestSessionForWorkspace,
} from './path-routing.js';
import {
  UI_EXPLORE_SKILL_CONTENT,
  UI_EXPLORE_SKILL_DESCRIPTION,
  UI_EXPLORE_SKILL_NAME,
} from './skill-content.js';

export type DetectedRuntimeMode = HarnessClientMode | 'headless';

export interface PinsightDispatchPolicyConfig {
  dispatchWhenBusy: 'queue' | 'new_session' | 'reject';
  dispatchWhenNoSession: 'create' | 'reject';
}

export interface DshHostAdapter {
  detectRuntimeMode: () => DetectedRuntimeMode;
  warnIfLegacyMcpDetected: () => boolean;
  getSessionCwd: (agent?: DshAgent) => string | undefined;
  canCreateSession: (subCtx?: DshContext) => boolean;
  getWorkspaceSessionState: (workspaceRoot: string) => Promise<WorkspaceHarnessState>;
  attachAgentServices: (
    subCtx: DshContext,
    callbacks: { onReady: () => void; onChange: () => void },
  ) => Disposer;
  dispatchToSession: (
    msg: HarnessDispatchMessage,
    config: PinsightDispatchPolicyConfig,
  ) => Promise<DispatchOutcome>;
  registerBundledSkill: (subCtx: DshContext) => Disposer;
  mountClientRpcChannel: (subCtx: DshContext, bridge: PinsightBridgeClient) => Disposer;
}

type CreateUserMessageFn = (input: {
  source: { kind: 'user' };
  content: Array<{ type: 'text'; text: string }>;
}) => DshUserMessage;

let cachedCreateUserMessage: CreateUserMessageFn | null | undefined;

async function buildUserMessage(text: string): Promise<DshUserMessage> {
  if (cachedCreateUserMessage === undefined) {
    try {
      const modId = '@deepseek-ai/dsh-llm';
      const mod = (await import(modId)) as { createUserMessage?: CreateUserMessageFn };
      cachedCreateUserMessage =
        typeof mod.createUserMessage === 'function' ? mod.createUserMessage : null;
    } catch {
      cachedCreateUserMessage = null;
    }
  }

  if (cachedCreateUserMessage) {
    return cachedCreateUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    });
  }

  return Object.freeze({
    id: crypto.randomUUID(),
    role: 'user' as const,
    source: { kind: 'user' },
    content: [{ type: 'text' as const, text }],
    createdAt: Date.now(),
  });
}

export function isLoopbackHostHeader(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  try {
    const url = new URL(`http://${hostHeader.trim()}`);
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '[::1]') return true;
    const parts = hostname.split('.');
    return (
      parts.length === 4 &&
      parts[0] === '127' &&
      parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
    );
  } catch {
    return false;
  }
}

function projectWorkspaceStatesForClient(
  states: WorkspaceStateSnapshot[],
  allowTokenUrl: boolean,
): Array<Omit<WorkspaceStateSnapshot, 'canvasUrl'> & { canvasUrl?: string; remoteBlocked: boolean }> {
  return states.map((s) => ({
    workspaceRoot: s.workspaceRoot,
    viteOrigin: s.viteOrigin,
    openPinCount: s.openPinCount,
    fixedPinCount: s.fixedPinCount,
    isCanvasOnline: s.isCanvasOnline,
    updatedAt: s.updatedAt,
    remoteBlocked: !allowTokenUrl,
    ...(allowTokenUrl ? { canvasUrl: s.canvasUrl } : {}),
  }));
}

function getService<T>(targetCtx: DshContext, serviceName: string): T | undefined {
  if (typeof targetCtx.get === 'function') {
    return targetCtx.get<T>(serviceName);
  }
  return undefined;
}

function getLoaderPluginNames(ctx: DshContext): Array<{ name: string; rawConfig: string }> {
  const loader = getService<DshLoaderService>(ctx, 'loader');
  if (!loader || typeof loader.entries !== 'function') return [];
  const results: Array<{ name: string; rawConfig: string }> = [];
  for (const entry of loader.entries()) {
    if (entry.disabled) continue;
    const rawName = entry.options?.name ?? entry.id ?? '';
    let rawConfig = '';
    try {
      rawConfig = entry.options?.config ? JSON.stringify(entry.options.config) : '';
    } catch {
      rawConfig = '';
    }
    results.push({ name: rawName, rawConfig });
  }
  return results;
}

export function createDshHostAdapter(ctx: DshContext): DshHostAdapter {
  const detectRuntimeMode = (): DetectedRuntimeMode => {
    const entries = getLoaderPluginNames(ctx);
    const hasEntry = (needle: string) => entries.some((e) => e.name.includes(needle));

    if (getService(ctx, 'headlessStartup') !== undefined || hasEntry('dsh-headless')) {
      return 'headless';
    }
    if (getService(ctx, 'desktopHost') !== undefined || hasEntry('dsh-desktop-host')) {
      return 'desktop';
    }
    if (
      getService(ctx, 'webServer') !== undefined ||
      getService(ctx, 'webStartup') !== undefined ||
      hasEntry('dsh-web-app')
    ) {
      return 'web';
    }
    return 'other';
  };

  const warnIfLegacyMcpDetected = (): boolean => {
    const entries = getLoaderPluginNames(ctx);
    const legacyPatterns = [
      'mcp-pinsight',
      'mcp-dsh-artifacts',
      'dsh-artifacts',
      'pinsight',
    ];
    const detected = entries.find((entry) => {
      const normalizedName = entry.name.replace(/^cordis:/u, '');
      if (normalizedName === 'dsh-plugin-pinsight' || normalizedName === 'pinsight') {
        return false;
      }
      const isMcpEntry =
        normalizedName.includes('mcp') || entry.rawConfig.includes('pinsight');
      if (!isMcpEntry) return false;
      return legacyPatterns.some(
        (p) => normalizedName.includes(p) || entry.rawConfig.includes(p),
      );
    });

    if (detected) {
      ctx.logger.warn(
        `[pinsight] 检测到旧版 MCP 配置（${detected.name || 'mcp-pinsight'}），与原生插件 dsh-plugin-pinsight 提供的 4 个 pinsight_* 工具重复。请从 cordis.patch.yml / MCP 配置中移除旧条目以避免工具冲突。`,
      );
      return true;
    }
    return false;
  };

  const getSessionCwd = (agent?: DshAgent): string | undefined => {
    if (!agent?.session) return undefined;
    const wd = getService<DshWorkingDirectoryService>(ctx, 'workingDirectory');
    if (wd && typeof wd.get === 'function') {
      try {
        const current = wd.get(agent.session);
        if (current) return current;
      } catch {
        // fallback to session header
      }
    }
    return agent.session.header?.cwd;
  };

  const canCreateSession = (subCtx?: DshContext): boolean => {
    const mode = detectRuntimeMode();
    if (mode !== 'web' && mode !== 'desktop') return false;
    const targetCtx = subCtx ?? ctx;
    const controller = getService<DshSessionControllerService>(targetCtx, 'sessionController');
    return typeof controller?.createSession === 'function';
  };

  const listNonSubagentSummaries = (): HarnessSessionSummary[] => {
    const agentsSvc = getService<DshAgentsService>(ctx, 'agents');
    if (!agentsSvc || typeof agentsSvc.list !== 'function') return [];

    const summaries: HarnessSessionSummary[] = [];
    for (const agent of agentsSvc.list()) {
      if (!agent?.session) continue;
      if (agent.session.header?.origin === 'subagent') continue;
      const cwd = getSessionCwd(agent);
      if (!cwd) continue;
      summaries.push({
        sessionId: agent.id,
        title: agent.session.header?.title,
        cwd,
        busy: agent.status === 'running',
        lastActiveAt:
          agent.session.updatedAt ??
          agent.session.header?.updatedAt ??
          agent.session.header?.createdAt ??
          0,
      });
    }
    return summaries;
  };

  const getWorkspaceSessionState = async (
    workspaceRoot: string,
  ): Promise<WorkspaceHarnessState> => {
    const agentsSvc = getService<DshAgentsService>(ctx, 'agents');
    const sessionsSvc = getService<DshSessionsService>(ctx, 'sessions');
    const dispatchable = Boolean(
      agentsSvc &&
        typeof agentsSvc.list === 'function' &&
        sessionsSvc &&
        typeof sessionsSvc.flush === 'function',
    );

    if (!dispatchable) {
      return {
        dispatchable: false,
        canCreateSession: false,
        sessions: [],
      };
    }

    const allSummaries = listNonSubagentSummaries();
    const matched = await rankSessionsForWorkspace(allSummaries, workspaceRoot);

    return {
      dispatchable: true,
      canCreateSession: canCreateSession(),
      activeSession: matched[0],
      sessions: matched,
    };
  };

  const attachAgentServices = (
    subCtx: DshContext,
    callbacks: { onReady: () => void; onChange: () => void },
  ): Disposer => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const triggerChange = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        callbacks.onChange();
      }, 60);
      debounceTimer.unref?.();
    };

    const disposers: Disposer[] = [];
    if (typeof subCtx.on === 'function') {
      disposers.push(subCtx.on('agent/created', triggerChange));
      disposers.push(subCtx.on('agent/disposed', triggerChange));
      disposers.push(subCtx.on('agent/status', triggerChange));
    }

    callbacks.onReady();

    return () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          dispose();
        } catch {
          // ignore
        }
      }
    };
  };

  const deliverMessageToAgent = async (
    agent: DshAgent,
    sessionsSvc: DshSessionsService,
    instruction: string,
  ): Promise<DispatchOutcome> => {
    const wasBusy = agent.status === 'running';
    const message = await buildUserMessage(instruction);
    agent.followup(message);
    const flushed = await sessionsSvc.flush(agent.session);
    if (!flushed) {
      return {
        ok: false,
        sessionId: agent.id,
        error: 'DSH Session 持久化未确认该直投消息（sessions.flush 返回 false）',
      };
    }
    return {
      ok: true,
      sessionId: agent.id,
      queued: wasBusy,
    };
  };

  const createNewSessionAndDeliver = async (
    workspaceRoot: string,
    instruction: string,
    agentsSvc: DshAgentsService,
    sessionsSvc: DshSessionsService,
  ): Promise<DispatchOutcome> => {
    const controller = getService<DshSessionControllerService>(ctx, 'sessionController');
    if (!canCreateSession() || !controller?.createSession) {
      return {
        ok: false,
        error: '当前 DSH 运行模式不支持自动新建会话，请先在目标项目打开一个会话',
      };
    }

    const created = await controller.createSession({ cwd: workspaceRoot });
    const newSessionId = created.session?.id ?? created.sessionId ?? created.id;
    let agent = created.agent ?? (newSessionId ? agentsSvc.get(newSessionId) : undefined);

    if (!agent && newSessionId && controller.resolveAgent) {
      const resolved = await controller.resolveAgent(newSessionId);
      if (resolved && 'agent' in resolved) {
        agent = resolved.agent;
      }
    }

    if (!agent) {
      return {
        ok: false,
        error: '新建会话成功但无法解析对应的活跃 Agent 实例',
      };
    }

    return await deliverMessageToAgent(agent, sessionsSvc, instruction);
  };

  const dispatchToSession = async (
    msg: HarnessDispatchMessage,
    config: PinsightDispatchPolicyConfig,
  ): Promise<DispatchOutcome> => {
    const agentsSvc = getService<DshAgentsService>(ctx, 'agents');
    const sessionsSvc = getService<DshSessionsService>(ctx, 'sessions');
    if (!agentsSvc || !sessionsSvc) {
      return { ok: false, error: 'DSH agents/sessions 服务尚未就绪' };
    }

    const canonWorkspace = await canonicalizePath(msg.workspaceRoot);

    // 1. Explicit sessionId requested
    if (msg.payload.sessionId) {
      let agent = agentsSvc.get(msg.payload.sessionId);
      if (!agent) {
        const controller = getService<DshSessionControllerService>(ctx, 'sessionController');
        const resolved = await controller?.resolveAgent?.(msg.payload.sessionId);
        if (resolved && 'agent' in resolved) {
          agent = resolved.agent;
        }
      }
      if (!agent) {
        return {
          ok: false,
          error: `目标 Session 不存在或无法恢复：${msg.payload.sessionId}`,
        };
      }

      const agentCwd = getSessionCwd(agent);
      if (!agentCwd) {
        return { ok: false, error: `目标 Session 缺少工作目录信息：${agent.id}` };
      }
      const canonAgentCwd = await canonicalizePath(agentCwd);
      if (!matchPathRelation(canonAgentCwd, canonWorkspace)) {
        return {
          ok: false,
          error: `拒绝跨项目投递：Session(${agent.id}) 的目录 ${canonAgentCwd} 与画布工作区 ${canonWorkspace} 无包含关系`,
        };
      }

      if (agent.status === 'running') {
        if (config.dispatchWhenBusy === 'reject') {
          return { ok: false, sessionId: agent.id, error: '目标 Session 正在运行中，策略为拒绝投递' };
        }
        if (config.dispatchWhenBusy === 'new_session') {
          return await createNewSessionAndDeliver(
            canonWorkspace,
            msg.instruction,
            agentsSvc,
            sessionsSvc,
          );
        }
      }

      return await deliverMessageToAgent(agent, sessionsSvc, msg.instruction);
    }

    // 2. Auto-select best matching session by strict realpath containment
    const bestSummary = await selectBestSessionForWorkspace(
      listNonSubagentSummaries(),
      canonWorkspace,
    );
    if (bestSummary) {
      const targetAgent = agentsSvc.get(bestSummary.sessionId);
      if (targetAgent) {
        if (targetAgent.status === 'running') {
          if (config.dispatchWhenBusy === 'reject') {
            return {
              ok: false,
              sessionId: targetAgent.id,
              error: '匹配的工作区 Session 正在运行中，策略为拒绝投递',
            };
          }
          if (config.dispatchWhenBusy === 'new_session') {
            return await createNewSessionAndDeliver(
              canonWorkspace,
              msg.instruction,
              agentsSvc,
              sessionsSvc,
            );
          }
        }
        return await deliverMessageToAgent(targetAgent, sessionsSvc, msg.instruction);
      }
    }

    // 3. No matching session: only web/desktop with sessionController and policy 'create' may create one
    if (config.dispatchWhenNoSession === 'create' && canCreateSession()) {
      return await createNewSessionAndDeliver(
        canonWorkspace,
        msg.instruction,
        agentsSvc,
        sessionsSvc,
      );
    }

    return {
      ok: false,
      error: `未找到与工作区 ${canonWorkspace} 匹配的 DSH 会话，请先在该项目目录打开会话`,
    };
  };

  const registerBundledSkill = (subCtx: DshContext): Disposer => {
    const skillsSvc = getService<DshSkillsService>(subCtx, 'skills');
    if (!skillsSvc || typeof skillsSvc.register !== 'function') {
      return () => {};
    }
    return skillsSvc.register({
      name: UI_EXPLORE_SKILL_NAME,
      description: UI_EXPLORE_SKILL_DESCRIPTION,
      content: UI_EXPLORE_SKILL_CONTENT,
      source: 'dsh-plugin-pinsight',
    });
  };

  const mountClientRpcChannel = (
    subCtx: DshContext,
    bridge: PinsightBridgeClient,
  ): Disposer => {
    const connection = getService<DshConnectionService>(subCtx, 'connection');
    if (!connection) return () => {};

    const disposers: Disposer[] = [];

    // Exact Fetch route with per-request Host loopback enforcement (never leaks canvasUrl token to remote browsers)
    if (connection.fetch && typeof connection.fetch.register === 'function') {
      disposers.push(
        connection.fetch.register({
          path: '/api/pinsight/state',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: (request) => {
            const allowToken = isLoopbackHostHeader(request.headers.get('host'));
            const workspaces = projectWorkspaceStatesForClient(
              bridge.getWorkspaceStates(),
              allowToken,
            );
            return Response.json({
              clientId: bridge.clientId,
              loopback: allowToken,
              workspaces,
            });
          },
        }),
      );
    }

    // RPC channel /pinsight (owner peer required; strips canvasUrl when remote authorities are configured)
    if (connection.rpc && typeof connection.rpc.handle === 'function') {
      disposers.push(
        connection.rpc.handle('/pinsight', async (endpoint, _payload, _signal, peer) => {
          if (peer?.principal?.kind !== 'owner') {
            return {
              ok: false,
              error: {
                code: 'pinsight/forbidden',
                message: 'Pinsight panel access requires owner peer.',
                details: {},
              },
            };
          }

          const allowToken = !connection.allowsRemoteAuthorities;
          if (endpoint === 'sync') {
            await bridge.syncNow();
          }
          if (endpoint === 'state' || endpoint === 'sync') {
            return {
              ok: true,
              value: {
                clientId: bridge.clientId,
                loopback: allowToken,
                workspaces: projectWorkspaceStatesForClient(
                  bridge.getWorkspaceStates(),
                  allowToken,
                ),
              },
            };
          }

          return {
            ok: false,
            error: {
              code: 'pinsight/not-found',
              message: `Unknown pinsight RPC endpoint: ${endpoint}`,
              details: {},
            },
          };
        }),
      );
    }

    return () => {
      for (const dispose of disposers.splice(0).reverse()) {
        try {
          dispose();
        } catch {
          // ignore
        }
      }
    };
  };

  return {
    detectRuntimeMode,
    warnIfLegacyMcpDetected,
    getSessionCwd,
    canCreateSession,
    getWorkspaceSessionState,
    attachAgentServices,
    dispatchToSession,
    registerBundledSkill,
    mountClientRpcChannel,
  };
}
