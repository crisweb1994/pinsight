import type { Order } from './types';

/** 把当前看板数据导出为 CSV（前端本地导出，无后端依赖） */
export function downloadOrdersCsv(orders: Order[]): void {
  const header = ['订单号', '客户', '联系人', '金额', '件数', '状态', '渠道', '发货仓', '承运商', '更新时间'];
  const rows = orders.map((order) => [
    order.id,
    order.customer,
    order.contact,
    String(order.amount),
    String(order.items),
    order.status,
    order.channel,
    order.warehouse,
    order.carrier,
    order.updatedAt,
  ]);

  const csv = [header, ...rows]
    .map((cells) => cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  const blob = new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `orders-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
