import { formatAmount } from '../format';
import { isAwaitingShipment } from '../status';
import type { Order } from '../types';

interface Props {
  order: Order;
  checked: boolean;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
}

export default function OrderCard({ order, checked, onToggle, onOpen }: Props) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`打开订单 ${order.id} 详情`}
      onClick={() => onOpen(order.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onOpen(order.id);
        }
      }}
      className={`group cursor-pointer rounded-xl border border-slate-900/5 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_1px_3px_rgba(15,23,42,0.05)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${
        checked
          ? 'border-blue-400/60 ring-2 ring-blue-500/20 shadow-[0_2px_10px_-2px_rgba(37,99,235,0.18)]'
          : 'hover:-translate-y-0.5 hover:border-slate-900/10 hover:shadow-[0_8px_20px_-8px_rgba(15,23,42,0.25)]'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={`选择订单 ${order.id}`}
          onClick={(event) => {
            event.stopPropagation();
            onToggle(order.id);
          }}
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
            checked
              ? 'border-blue-600 bg-blue-600 text-white'
              : 'border-slate-300 bg-white text-transparent hover:border-slate-400'
          }`}
        >
          <svg viewBox="0 0 10 8" className="h-2.5 w-2.5" fill="none" aria-hidden="true">
            <path
              d="M1 4.2 3.6 6.8 9 1.2"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold text-slate-900">{order.customer}</span>
            <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-900">
              {formatAmount(order.amount)}
            </span>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-slate-400">{order.id}</span>
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
              {order.channel}
            </span>
            {order.expedited && (
              <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 ring-1 ring-inset ring-rose-200">
                加急
              </span>
            )}
            {!isAwaitingShipment(order) && order.status === '待发货' && (
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                已出库
              </span>
            )}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span className="truncate">
              {order.items} 件 · {order.warehouse}
            </span>
            <span className="shrink-0 tabular-nums">{order.updatedAt}</span>
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2.5">
            <span className="flex items-center gap-1.5">
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-900 text-[10px] font-medium text-white">
                {order.contact.slice(0, 1)}
              </span>
              <span className="text-[11px] text-slate-500">{order.contact}</span>
            </span>
            <span className="text-[11px] text-slate-400">{order.carrier}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
