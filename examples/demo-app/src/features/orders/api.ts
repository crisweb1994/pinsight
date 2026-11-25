import { request } from '../../services/http';
import type { BatchResult, OrderListResponse } from './types';

/** 订单域 API：真实 HTTP 调用，端点与后端约定一致 */
export const ordersApi = {
  list(): Promise<OrderListResponse> {
    return request<OrderListResponse>('/orders');
  },

  ship(ids: string[]): Promise<BatchResult> {
    return request<BatchResult>('/orders/ship', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  },

  printLabels(ids: string[]): Promise<BatchResult> {
    return request<BatchResult>('/orders/labels', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
  },

  approveRefund(id: string): Promise<BatchResult> {
    return request<BatchResult>(`/orders/${encodeURIComponent(id)}/refund/approve`, {
      method: 'POST',
    });
  },

  rejectRefund(id: string): Promise<BatchResult> {
    return request<BatchResult>(`/orders/${encodeURIComponent(id)}/refund/reject`, {
      method: 'POST',
    });
  },
};
