import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import type { Order } from '../src/features/orders/types';
import { createSeedOrders } from './orders-seed';

/**
 * 开发环境订单 API 数据源（仅 `vite dev` 生效）。
 * 客户端始终通过 `src/features/orders/api.ts` 发起真实 HTTP 请求；
 * 生产环境用 VITE_API_BASE_URL 指向后端，本插件不会参与构建。
 */

interface OrdersApiOptions {
  latencyMs?: number;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        resolve(parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function readIds(payload: Record<string, unknown>): string[] {
  const value = payload.ids;
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function ordersApiPlugin(options: OrdersApiOptions = {}): Plugin {
  const latency = options.latencyMs ?? 280;
  const orders: Order[] = createSeedOrders();

  return {
    name: 'demo-orders-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api', (req, res) => {
        void (async () => {
          const method = req.method ?? 'GET';
          const path = new URL(req.url ?? '/', 'http://localhost').pathname;

          try {
            await delay(latency);

            if (method === 'GET' && path === '/orders') {
              sendJson(res, 200, { items: orders });
              return;
            }

            if (method === 'POST' && path === '/orders/ship') {
              const ids = readIds(await readJsonBody(req));
              let affected = 0;
              for (const order of orders) {
                if (!ids.includes(order.id) || order.status !== '待发货') continue;
                const step = order.timeline[order.timeline.length - 1];
                if (step) {
                  step.done = true;
                  step.at = '刚刚';
                  step.actor = '已出库';
                }
                order.updatedAt = '刚刚';
                affected += 1;
              }
              sendJson(res, 200, { affected });
              return;
            }

            if (method === 'POST' && path === '/orders/labels') {
              const ids = readIds(await readJsonBody(req));
              const affected = orders.filter((order) => ids.includes(order.id)).length;
              sendJson(res, 200, { affected });
              return;
            }

            const refundMatch = /^\/orders\/([^/]+)\/refund\/(approve|reject)$/.exec(path);
            if (method === 'POST' && refundMatch) {
              const id = decodeURIComponent(refundMatch[1] ?? '');
              const action = refundMatch[2];
              const order = orders.find((item) => item.id === id);
              if (!order) {
                sendJson(res, 404, { message: '订单不存在' });
                return;
              }
              if (order.status !== '退款中') {
                sendJson(res, 409, { message: '该订单不在退款流程中' });
                return;
              }
              const step = order.timeline[order.timeline.length - 1];
              if (step) {
                step.done = true;
                step.at = '刚刚';
                step.actor = action === 'approve' ? '财务已通过' : '财务已驳回';
                if (action === 'reject') step.label = '退款被拒';
              }
              order.updatedAt = '刚刚';
              sendJson(res, 200, { affected: 1 });
              return;
            }

            sendJson(res, 404, { message: `未实现的接口：${method} ${path}` });
          } catch (error) {
            sendJson(res, 500, {
              message: error instanceof Error ? error.message : '服务异常',
            });
          }
        })();
      });
    },
  };
}
