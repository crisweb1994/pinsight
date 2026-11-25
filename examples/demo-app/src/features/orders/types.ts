export type OrderStatus = '待发货' | '已签收' | '退款中';

export interface TimelineStep {
  at: string;
  label: string;
  actor: string;
  done: boolean;
}

export interface Order {
  id: string;
  customer: string;
  contact: string;
  amount: number;
  items: number;
  status: OrderStatus;
  channel: string;
  warehouse: string;
  carrier: string;
  expedited: boolean;
  updatedAt: string;
  note: string;
  timeline: TimelineStep[];
}

export interface OrderListResponse {
  items: Order[];
}

export interface BatchResult {
  affected: number;
}
