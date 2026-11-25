import type { Order, OrderStatus, TimelineStep } from '../src/features/orders/types';

/**
 * 仅开发环境使用的数据源：`dev/orders-api-plugin.ts` 用它初始化内存订单库。
 * 生产环境请通过 VITE_API_BASE_URL 指向真实后端，本文件不会进入客户端包。
 */

const TIMELINE_TEMPLATES: Record<OrderStatus, Omit<TimelineStep, 'at'>[]> = {
  待发货: [
    { label: '提交订单', actor: '客户', done: true },
    { label: '支付完成', actor: '在线支付', done: true },
    { label: '仓库拣货', actor: '华东仓', done: true },
    { label: '出库发货', actor: '待执行', done: false },
  ],
  已签收: [
    { label: '提交订单', actor: '客户', done: true },
    { label: '支付完成', actor: '在线支付', done: true },
    { label: '仓库出库', actor: '华南仓', done: true },
    { label: '签收完成', actor: '客户本人', done: true },
  ],
  退款中: [
    { label: '提交订单', actor: '客户', done: true },
    { label: '支付完成', actor: '在线支付', done: true },
    { label: '退款申请', actor: '客户', done: true },
    { label: '退款审核', actor: '财务中台', done: false },
  ],
};

const TIMES = ['11-25 20:12', '11-25 20:14', '11-25 21:06', '11-25 21:40'];

function buildTimeline(status: OrderStatus): TimelineStep[] {
  return TIMELINE_TEMPLATES[status].map((step, index) => ({
    ...step,
    at: step.done ? TIMES[index] : '待处理',
  }));
}

interface Seed {
  id: string;
  customer: string;
  contact: string;
  amount: number;
  items: number;
  status: OrderStatus;
  channel: string;
  warehouse: string;
  carrier: string;
  expedited?: boolean;
  updatedAt: string;
  note: string;
}

const SEEDS: Seed[] = [
  {
    id: 'ORD-2026-0901',
    customer: '星辰科技',
    contact: '李维',
    amount: 12800,
    items: 4,
    status: '待发货',
    channel: '官网',
    warehouse: '华东仓',
    carrier: '顺丰速运',
    expedited: true,
    updatedAt: '10 分钟前',
    note: '客户要求今日 18:00 前发出，已加盖加急章。',
  },
  {
    id: 'ORD-2026-0902',
    customer: '云帆电商',
    contact: '周芹',
    amount: 4560,
    items: 2,
    status: '已签收',
    channel: '天猫',
    warehouse: '华南仓',
    carrier: '中通快递',
    updatedAt: '1 小时前',
    note: '已签收，回访评价 5 星。',
  },
  {
    id: 'ORD-2026-0903',
    customer: '极光设计',
    contact: '陈默',
    amount: 8920,
    items: 3,
    status: '退款中',
    channel: '官网',
    warehouse: '华东仓',
    carrier: '顺丰速运',
    updatedAt: '3 小时前',
    note: '客户反馈外包装破损，申请整单退款。',
  },
  {
    id: 'ORD-2026-0904',
    customer: '澜图文创',
    contact: '赵一凡',
    amount: 2380,
    items: 1,
    status: '待发货',
    channel: '抖音',
    warehouse: '华北仓',
    carrier: '圆通速递',
    updatedAt: '25 分钟前',
    note: '直播间专享款，需附赠限量贴纸。',
  },
  {
    id: 'ORD-2026-0905',
    customer: '海屿生鲜',
    contact: '孙澜',
    amount: 15600,
    items: 12,
    status: '待发货',
    channel: '京东',
    warehouse: '华东仓',
    carrier: '京东物流',
    expedited: true,
    updatedAt: '5 分钟前',
    note: '冷链订单，需在 4 小时内完成出库。',
  },
  {
    id: 'ORD-2026-0906',
    customer: '墨白家居',
    contact: '吴桐',
    amount: 6740,
    items: 6,
    status: '已签收',
    channel: '小程序',
    warehouse: '华南仓',
    carrier: '德邦物流',
    updatedAt: '2 小时前',
    note: '大件家具，已完成上门安装。',
  },
  {
    id: 'ORD-2026-0907',
    customer: '青柠互娱',
    contact: '黄旭',
    amount: 3200,
    items: 2,
    status: '已签收',
    channel: '官网',
    warehouse: '华北仓',
    carrier: '中通快递',
    updatedAt: '昨天',
    note: '企业采购，发票已随货寄出。',
  },
  {
    id: 'ORD-2026-0908',
    customer: '远山服饰',
    contact: '林曼',
    amount: 9800,
    items: 8,
    status: '待发货',
    channel: '天猫',
    warehouse: '华东仓',
    carrier: '顺丰速运',
    updatedAt: '40 分钟前',
    note: '双十一尾款单，需按 SKU 分箱。',
  },
  {
    id: 'ORD-2026-0909',
    customer: '拾光咖啡',
    contact: '郑南',
    amount: 1980,
    items: 3,
    status: '退款中',
    channel: '小程序',
    warehouse: '华南仓',
    carrier: '圆通速递',
    updatedAt: '昨天',
    note: '口味不符申请部分退款，等待客服确认。',
  },
];

/** 每次调用返回新的深拷贝，避免请求间共享可变引用 */
export function createSeedOrders(): Order[] {
  return SEEDS.map((seed) => ({
    ...seed,
    expedited: seed.expedited ?? false,
    timeline: buildTimeline(seed.status),
  }));
}
