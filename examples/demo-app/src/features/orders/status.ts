import type { Order } from './types';

/**
 * 待发货订单的「出库发货」是时间轴最后一步：
 * 服务端完成发货后该步标记为 done，据此派生「已出库，待揽收」状态。
 */
export function isAwaitingShipment(order: Order): boolean {
  if (order.status !== '待发货') return false;
  const lastStep = order.timeline[order.timeline.length - 1];
  return !(lastStep?.done ?? false);
}
