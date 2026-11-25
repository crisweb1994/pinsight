import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { type ServerWsMessage } from '@pinsight/shared';
import { WebSocket, WebSocketServer } from 'ws';
import { isHostAllowed, isOriginAllowedForWs, verifyWsSubprotocols } from './security.js';

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<WebSocket>();

  constructor(
    private readonly getSecurityConfig: () => {
      allowedHosts: Set<string>;
      canvasOrigin: string;
      token: string;
    },
    private readonly getInitState: () => unknown,
  ) {
    this.wss = new WebSocketServer({
      noServer: true,
      // RFC 6455: echo ONLY 'pinsight-v1', NEVER echo 'token.<token>'
      handleProtocols: (protocols) => (protocols.has('pinsight-v1') ? 'pinsight-v1' : false),
    });

    this.wss.on('connection', (ws) => {
      this.clients.add(ws);
      const initMsg: ServerWsMessage = {
        type: 'state:init',
        payload: this.getInitState(),
      };
      ws.send(JSON.stringify(initMsg));

      ws.on('close', () => {
        this.clients.delete(ws);
      });
      ws.on('error', () => {
        this.clients.delete(ws);
      });
    });
  }

  get isCanvasOnline(): boolean {
    return this.clients.size > 0;
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const { allowedHosts, canvasOrigin, token } = this.getSecurityConfig();

    if (!isHostAllowed(req.headers.host, allowedHosts)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isOriginAllowedForWs(req.headers.origin, canvasOrigin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!verifyWsSubprotocols(req.headers['sec-websocket-protocol'], token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  broadcast(message: ServerWsMessage): void {
    const payload = JSON.stringify(message);
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  async close(): Promise<void> {
    for (const client of this.clients) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
