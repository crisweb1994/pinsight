import type { ServerWsMessage } from '@pinsight/shared/browser';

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
    throw new Error(data.error ?? `Request failed with status ${res.status}`);
  }
  return data;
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
