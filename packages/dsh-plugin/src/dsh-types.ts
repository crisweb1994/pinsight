/**
 * Structural TypeScript definitions matching the Phase 0 verified DeepSeek Harness
 * (@deepseek-ai/dsh@0.2.2-rc.3 / @deepseek-ai/cordis@4.1.0) host APIs.
 *
 * Kept dependency-free so core workspace builds and tests run without bundling
 * internal @deepseek-ai/* host packages.
 */

export type Disposer = () => void;

export type CordisEffectHandle = Disposer | { dispose: () => unknown } | void;

export interface DshLogger {
  info?: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
  debug?: (...args: unknown[]) => void;
}

export interface DshSessionHeader {
  id: string;
  cwd?: string;
  title?: string;
  origin?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface DshSession {
  id: string;
  header: DshSessionHeader;
  updatedAt?: number;
}

export interface DshUserMessage {
  id: string;
  role: 'user';
  content: Array<{ type: 'text'; text: string }>;
  source: { kind: string; [key: string]: unknown };
  createdAt?: number;
}

export interface DshAgent {
  id: string;
  status: 'idle' | 'running' | string;
  session: DshSession;
  followup: (message: DshUserMessage) => void;
  whenIdle?: () => Promise<void>;
}

export interface DshAgentsService {
  list: () => DshAgent[];
  get: (sessionId: string) => DshAgent | undefined;
}

export interface DshSessionsService {
  get?: (sessionId: string) => DshSession | undefined;
  flush: (session: DshSession) => Promise<boolean>;
}

export interface DshWorkingDirectoryService {
  get: (session: DshSession) => string | undefined;
}

export interface DshSessionControllerService {
  resolveAgent?: (
    sessionId: string,
  ) => Promise<{ agent: DshAgent } | { error: unknown } | undefined>;
  createSession?: (request: {
    cwd: string;
    sessionId?: string;
    agentPreset?: string;
  }) => Promise<{ session?: DshSession; sessionId?: string; id?: string; agent?: DshAgent }>;
}

export interface DshToolExecContext {
  callId?: string;
  name?: string;
  agent?: DshAgent;
  signal?: AbortSignal;
}

export interface DshToolDefinition<TArgs = Record<string, unknown>, TOutput = unknown> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: TArgs, value: TOutput) => Array<{ type: 'text'; text: string }>;
  };
  execute: (args: TArgs, exec: DshToolExecContext) => Promise<TOutput>;
}

export interface DshToolsService {
  register: (definition: DshToolDefinition<any, any>, options?: Record<string, unknown>) => Disposer;
}

export interface DshSkillsService {
  register: (skill: {
    name: string;
    description: string;
    content: string;
    source: string;
    whenToUse?: string;
    invocation?: {
      modelInvocable: boolean;
      userInvocable: boolean;
    };
  }) => Disposer;
}

export interface DshPeer {
  id?: string;
  principal: {
    kind: string;
    [key: string]: unknown;
  };
}

export type DshRpcResult =
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string; details: Record<string, unknown> } };

export interface DshConnectionService {
  allowsRemoteAuthorities?: boolean;
  rpc?: {
    handle: (
      channel: string,
      handler: (
        endpoint: string,
        payload: unknown,
        signal: AbortSignal,
        peer: DshPeer,
      ) => Promise<DshRpcResult> | DshRpcResult,
    ) => Disposer;
  };
  fetch?: {
    register: (route: {
      path: string;
      methods: string[];
      requestBody: 'buffered' | 'streaming';
      fetch: (request: Request) => Promise<Response> | Response;
    }) => Disposer;
  };
}

export interface DshLoaderEntry {
  id?: string;
  disabled?: boolean;
  options?: {
    name?: string;
    config?: unknown;
  };
}

export interface DshLoaderService {
  entries: () => Iterable<DshLoaderEntry>;
}

export interface DshContext {
  logger: DshLogger;
  tools: DshToolsService;
  agents?: DshAgentsService;
  sessions?: DshSessionsService;
  workingDirectory?: DshWorkingDirectoryService;
  sessionController?: DshSessionControllerService;
  skills?: DshSkillsService;
  connection?: DshConnectionService;
  webServer?: unknown;
  loader?: DshLoaderService;
  get: <T = unknown>(name: string) => T | undefined;
  inject: (
    services: string[],
    callback: (subCtx: DshContext) => void | Disposer,
  ) => CordisEffectHandle;
  on: (event: string, listener: (...args: any[]) => unknown) => Disposer;
  effect?: (callback: () => void | Disposer, label?: string) => Disposer;
}
