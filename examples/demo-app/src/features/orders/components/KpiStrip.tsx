import { formatAmount } from '../format';
import type { Order } from '../types';

interface Kpi {
  label: string;
  value: string;
  trend: string;
  tone: string;
}

export default function KpiStrip({ orders }: { orders: Order[] }) {
  const total = orders.reduce((sum, order) => sum + order.amount, 0);
  const pending = orders.filter((order) => order.status === '待发货');
  const refunding = orders.filter((order) => order.status === '退款中');
  const expedited = pending.filter((order) => order.expedited).length;
  const average = orders.length > 0 ? Math.round(total / orders.length) : 0;

  const kpis: Kpi[] = [
    { label: '订单总额', value: formatAmount(total), trend: `共 ${orders.length} 单`, tone: 'text-emerald-600' },
    { label: '待发货', value: String(pending.length), trend: `含 ${expedited} 笔加急`, tone: 'text-amber-600' },
    { label: '退款中', value: String(refunding.length), trend: '待财务审核', tone: 'text-rose-600' },
    { label: '平均客单价', value: formatAmount(average), trend: '当前筛选范围', tone: 'text-emerald-600' },
  ];

  return (
    <div className="grid grid-cols-4 gap-4">
      {kpis.map((kpi) => (
        <div key={kpi.label} className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="text-xs text-slate-500">{kpi.label}</div>
          <div className="mt-1.5 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tabular-nums text-slate-900">{kpi.value}</span>
            <span className={`text-[11px] font-medium ${kpi.tone}`}>{kpi.trend}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
