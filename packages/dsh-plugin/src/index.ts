import crypto from 'node:crypto';
import { z } from 'zod';
import { PinsightBridgeClient } from './bridge-client.js';
import type { CordisEffectHandle, Disposer, DshContext } from './dsh-types.js';
import { createDshHostAdapter } from './host-adapter.js';
import { registerPinsightTools } from './tools.js';

function toDisposer(handle: CordisEffectHandle): Disposer {
  if (typeof handle === 'function') return handle;
  if (handle && typeof handle === 'object' && typeof handle.dispose === 'function') {
    return () => {
      void handle.dispose();
    };
  }
  return () => {};
}

export const name = 'pinsight';

/**
 * Cordis 4.1 `inject` accepts an array of required service names; optional services
 * (`skills`, `agents`, `sessions`, `connection`, `webServer`) are bound dynamically
 * via `ctx.inject([...], ...)` inside `apply()`.
 */
export const inject = ['tools'];

export const PinsightConfigObjectSchema = z.object({
  workspace: z.string().min(1).optional(),
  autoRegisterSkill: z.boolean().default(true),
  dispatchWhenBusy: z.enum(['queue', 'new_session', 'reject']).default('queue'),
  dispatchWhenNoSession: z.enum(['create', 'reject']).default('create'),
  autoStartStandalone: z.boolean().default(false),
});

/**
 * Cordis 4.1 validates plugin Config via @standard-schema/spec (`Config["~standard"].validate`).
 * Zod ^3.24 implements Standard Schema v1 natively while keeping zero hard runtime dependency
 * on internal @deepseek-ai/schemastery outside the DSH host.
 */
export const Config = PinsightConfigObjectSchema.default({});

export type Config = z.infer<typeof PinsightConfigObjectSchema>;

export interface ApplyRuntimeHooks {
  overrideHome?: string;
  pollIntervalMs?: number;
}

export const apply = (
  ctx: DshContext,
  rawConfig?: Partial<Config>,
  hooks?: ApplyRuntimeHooks,
): Disposer => {
  const config = PinsightConfigObjectSchema.parse(rawConfig ?? {});
  const host = createDshHostAdapter(ctx);
  const runtimeMode = host.detectRuntimeMode();
  const clientId = crypto.randomUUID();
  const disposers: Disposer[] = [];

  // 1. Detect legacy MCP configuration (mcp-pinsight / mcp-dsh-artifacts) and warn
  host.warnIfLegacyMcpDetected();

  // 2. Register 4 native DSH tools (available in all profiles including headless)
  disposers.push(
    registerPinsightTools(ctx, host, {
      defaultWorkspace: config.workspace,
      overrideHome: hooks?.overrideHome,
    }),
  );

  // 3. Optionally register bundled ui-explore Design Skill via ctx.skills
  if (config.autoRegisterSkill) {
    disposers.push(
      toDisposer(
        ctx.inject(['skills'], (subCtx) => {
          const disposeSkill = host.registerBundledSkill(subCtx);
          let skillDisposed = false;
          const cleanupSkill = () => {
            if (skillDisposed) return;
            skillDisposed = true;
            disposeSkill();
          };
          subCtx.on('dispose', cleanupSkill);
          return cleanupSkill;
        }),
      ),
    );
  }

  let cleanedUp = false;
  const runCleanup = (stopBridge?: () => void) => {
    if (cleanedUp) return;
    cleanedUp = true;
    stopBridge?.();
    for (const dispose of disposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
  };

  // 4. Headless profile never connects to /ws/harness (prevents canvas button flicker)
  if (runtimeMode === 'headless') {
    const cleanup = () => runCleanup();
    ctx.on('dispose', cleanup);
    return cleanup;
  }

  const bridge = new PinsightBridgeClient({
    clientId,
    mode: runtimeMode,
    defaultWorkspace: config.workspace,
    overrideHome: hooks?.overrideHome,
    pollIntervalMs: hooks?.pollIntervalMs,
    getWorkspaceHarnessState: (workspaceRoot) => host.getWorkspaceSessionState(workspaceRoot),
    onDispatch: (req) => host.dispatchToSession(req, config),
    onLogWarn: (msg) => ctx.logger.warn(msg),
  });

  // 5. Dynamically track agents + sessions lifecycle to update dispatchable / canCreateSession
  disposers.push(
    toDisposer(
      ctx.inject(['agents', 'sessions'], (subCtx) => {
        const disposeWatch = host.attachAgentServices(subCtx, {
          onReady: () => bridge.setAgentsAvailable(true, host.canCreateSession(subCtx)),
          onChange: () => {
            bridge.setAgentsAvailable(true, host.canCreateSession(subCtx));
          },
        });
        let agentsDisposed = false;
        const cleanupAgents = () => {
          if (agentsDisposed) return;
          agentsDisposed = true;
          disposeWatch();
          bridge.setAgentsAvailable(false, false);
        };
        subCtx.on('dispose', cleanupAgents);
        return cleanupAgents;
      }),
    ),
  );

  // 6. Mount loopback-protected client channel (/api/pinsight/state + RPC /pinsight)
  disposers.push(
    toDisposer(
      ctx.inject(['connection', 'webServer'], (subCtx) => {
        const disposeChannel = host.mountClientRpcChannel(subCtx, bridge);
        let channelDisposed = false;
        const cleanupChannel = () => {
          if (channelDisposed) return;
          channelDisposed = true;
          disposeChannel();
        };
        subCtx.on('dispose', cleanupChannel);
        return cleanupChannel;
      }),
    ),
  );

  // 7. Start multi-workspace instances.json watcher & /ws/harness connections
  void bridge.start().catch((err) => {
    ctx.logger.warn(`[pinsight] bridge start failed: ${String(err)}`);
  });

  const cleanup = () => runCleanup(() => bridge.stop());

  ctx.on('dispose', cleanup);
  return cleanup;
};

export * from './dsh-types.js';
export * from './path-routing.js';
export * from './skill-content.js';
export * from './tools.js';
export * from './bridge-client.js';
export * from './host-adapter.js';
