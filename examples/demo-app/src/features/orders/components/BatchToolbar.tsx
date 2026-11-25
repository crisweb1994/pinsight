import { formatAmount } from '../format';
import type { Order } from '../types';

interface Props {
  selected: Order[];
  busy: boolean;
  onShip: () => void;
  onPrint: () => void;
  onClear: () => void;
}

export default function BatchToolbar({ selected, busy, onShip, onPrint, onClear }: Props) {
  const total = selected.reduce((sum, order) => sum + order.amount, 0);
  const visible = selected.length > 0;

  return (
    <div
      className={`fixed bottom-6 left-1/2 z-30 -translate-x-1/2 transition-all duration-200 ${
        visible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-3 opacity-0'
      }`}
    >
      <div className="flex items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-2xl">
        <span className="flex items-center gap-2 text-xs">
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-white/15 px-1 text-[11px] font-semibold tabular-nums">
            {selected.length}
          </span>
          已选 · 合计
          <span className="font-semibold tabular-nums">{formatAmount(total)}</span>
        </span>
        <span className="h-5 w-px bg-white/15" />
        <button
          type="button"
          disabled={busy}
          onClick={onShip}
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-medium transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          批量发货
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onPrint}
          className="rounded-lg bg-white/10 px-3 py-1.5 text-[11px] font-medium transition hover:bg-white/20 disabled:cursor-not-allowed disabled:opacity-60"
        >
          打印面单
        </button>
        <button
          type="button"
          onClick={onClear}
          className="rounded-lg px-2 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/10 hover:text-white"
        >
          清除
        </button>
      </div>
    </div>
  );
}
