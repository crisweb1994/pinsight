import { useState } from 'react';
import { navigate } from '../router/navigation';

interface OrderItem {
  id: string;
  customer: string;
  amount: string;
  status: '待发货' | '已签收' | '退款中';
  updatedAt: string;
}

const INITIAL_ORDERS: OrderItem[] = [
  { id: 'ORD-2026-0891', customer: '星辰科技', amount: '¥12,800', status: '待发货', updatedAt: '10 分钟前' },
  { id: 'ORD-2026-0892', customer: '云帆电商', amount: '¥4,560', status: '已签收', updatedAt: '1 小时前' },
  { id: 'ORD-2026-0893', customer: '极光设计', amount: '¥8,920', status: '退款中', updatedAt: '3 小时前' },
];

export default function DashboardPage() {
  const [selected, setSelected] = useState<OrderItem>(INITIAL_ORDERS[0]);
  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="sticky top-0 z-20 bg-white/90 backdrop-blur border-b border-slate-200 px-6 h-14 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="w-7 h-7 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center justify-center">
            OS
          </span>
          <span className="font-semibold text-sm text-slate-900">Order Studio</span>
          <span className="text-xs text-slate-400">/ 订单中心</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/orders/kanban')}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 transition hover:bg-slate-100"
          >
            订单看板 →
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="order-create-btn px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium shadow-xs transition"
          >
            新建订单
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto p-6 space-y-5">
        <div className="grid grid-cols-3 gap-4">
          {[
            { label: '今日成交额', value: '¥26,280', trend: '+12.4%' },
            { label: '待处理订单', value: '18', trend: '3 笔加急' },
            { label: '平均履约时长', value: '4.2h', trend: '-18%' },
          ].map((kpi) => (
            <div
              key={kpi.label}
              className="kpi-card bg-white rounded-xl border border-slate-200/80 p-4 shadow-2xs"
            >
              <div className="text-xs text-slate-500">{kpi.label}</div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="text-2xl font-semibold text-slate-900">{kpi.value}</span>
                <span className="text-xs font-medium text-emerald-600">{kpi.trend}</span>
              </div>
            </div>
          ))}
        </div>

        <div className="bg-white rounded-xl border border-slate-200/80 shadow-2xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">最近订单</h2>
            <span className="text-xs text-slate-400">共 {INITIAL_ORDERS.length} 条</span>
          </div>
          <div className="divide-y divide-slate-100">
            {INITIAL_ORDERS.map((item) => (
              <div
                key={item.id}
                onClick={() => setSelected(item)}
                className={`px-5 py-3.5 flex items-center justify-between cursor-pointer transition ${
                  selected.id === item.id ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                }`}
              >
                <div>
                  <div className="text-sm font-medium text-slate-900">{item.customer}</div>
                  <div className="text-xs font-mono text-slate-400 mt-0.5">{item.id}</div>
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-sm font-semibold text-slate-900">{item.amount}</span>
                  <span className="px-2 py-0.5 text-xs rounded-full bg-slate-100 text-slate-700">
                    {item.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </main>

      {drawerOpen && (
        <div
          className="fixed inset-0 bg-black/25 flex items-center justify-center z-30"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="bg-white rounded-2xl p-6 w-96 shadow-xl space-y-3"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="text-base font-semibold text-slate-900">快速创建订单</h3>
            <p className="text-xs text-slate-500">当前选中客户：{selected.customer}</p>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="w-full py-2 rounded-lg bg-slate-900 text-white text-xs font-medium"
            >
              关闭弹窗
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
