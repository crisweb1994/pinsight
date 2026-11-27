import type {
  DispatchPayload,
  HarnessDispatchResult,
  ServerWsMessage,
} from '@pinsight/shared/browser';

const TOKEN_STORAGE_KEY = 'pinsight_token';

export function getStoredToken(): string {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export class ApiAuthError extends Error {
  constructor(message = '画布服务已重启或 Token 失效，请从终端或 Agent 返回的最新链接重新打开') {
    super(message);
    this.name = 'ApiAuthError';
  }
}

export class ApiHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly body: Record<string, unknown>;

  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = typeof body.code === 'string' ? body.code : undefined;
    this.body = body;
  }
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (res.status === 401) {
    throw new ApiAuthError();
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new ApiHttpError(
      res.status,
      data.error ?? `Request failed with status ${res.status}`,
      data as Record<string, unknown>,
    );
  }
  return data;
}

export function createDispatchRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function dispatchToHarness(
  payload: DispatchPayload,
): Promise<HarnessDispatchResult> {
  return await apiFetch<HarnessDispatchResult>('/api/v1/dispatch', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function connectCanvasWs(
  onMessage: (msg: ServerWsMessage) => void,
  onStatusChange: (connected: boolean, authFailed?: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let disposed = false;

  const connect = () => {
    if (disposed) return;
    const token = getStoredToken();
    if (!token) {
      onStatusChange(false, true);
      return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(wsUrl, ['pinsight-v1', `token.${token}`]);

    ws.addEventListener('open', () => {
      onStatusChange(true, false);
    });

    ws.addEventListener('message', (event) => {
      try {
        const parsed = JSON.parse(String(event.data)) as ServerWsMessage;
        onMessage(parsed);
      } catch {
        // ignore malformed frames
      }
    });

    ws.addEventListener('close', () => {
      onStatusChange(false, false);
      if (!disposed) {
        reconnectTimer = window.setTimeout(connect, 1500);
      }
    });

    ws.addEventListener('error', () => {
      ws?.close();
    });
  };

  connect();

  return () => {
    disposed = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
