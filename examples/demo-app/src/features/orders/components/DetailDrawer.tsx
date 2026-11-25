import { useEffect, useState } from 'react';
import { toErrorMessage } from '../../../services/http';
import { formatAmount } from '../format';
import { isAwaitingShipment } from '../status';
import type { Order, OrderStatus } from '../types';

const STATUS_STYLES: Record<OrderStatus, string> = {
  待发货: 'bg-amber-50 text-amber-700 ring-amber-200',
  已签收: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  退款中: 'bg-rose-50 text-rose-700 ring-rose-200',
};

type Tone = 'emerald' | 'rose' | 'outline' | 'ghost';

const TONE_STYLES: Record<Tone, string> = {
  emerald: 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700',
  rose: 'bg-rose-600 text-white shadow-sm hover:bg-rose-700',
  outline: 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
  ghost: 'text-slate-500 hover:bg-slate-100',
};

interface DrawerAction {
  label: string;
  tone: Tone;
  task: () => Promise<string>;
}

interface Props {
  order: Order | null;
  busy: boolean;
  onClose: () => void;
  onShip: (id: string) => Promise<string>;
  onPrint: (id: string) => Promise<string>;
  onApproveRefund: (id: string) => Promise<string>;
  onRejectRefund: (id: string) => Promise<string>;
}

export default function DetailDrawer({
  order,
  busy,
  onClose,
  onShip,
  onPrint,
  onApproveRefund,
  onRejectRefund,
}: Props) {
  const [pending, setPending] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ text: string; error: boolean } | null>(null);
  const open = order !== null;

  useEffect(() => {
    setFlash(null);
    setPending(null);
  }, [order?.id]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const run = async (action: DrawerAction) => {
    setPending(action.label);
    try {
      setFlash({ text: await action.task(), error: false });
    } catch (error) {
      setFlash({ text: toErrorMessage(error), error: true });
    } finally {
      setPending(null);
    }
  };

  const actionsFor = (target: Order): DrawerAction[] => {
    if (target.status === '待发货') {
      if (isAwaitingShipment(target)) {
        return [
          { label: '确认发货', tone: 'emerald', task: () => onShip(target.id) },
          { label: '打印面单', tone: 'outline', task: () => onPrint(target.id) },
        ];
      }
      return [
        { label: '打印面单', tone: 'outline', task: () => onPrint(target.id) },
        {
          label: '查看物流',
          tone: 'ghost',
          task: async () => `承运商 ${target.carrier} 轨迹已同步`,
        },
      ];
    }
    if (target.status === '已签收') {
      return [
        { label: '打印面单', tone: 'outline', task: () => onPrint(target.id) },
        {
          label: '查看物流',
          tone: 'ghost',
          task: async () => `承运商 ${target.carrier} 轨迹已同步`,
        },
      ];
    }
    return [
      { label: '同意退款', tone: 'rose', task: () => onApproveRefund(target.id) },
      { label: '拒绝退款', tone: 'outline', task: () => onRejectRefund(target.id) },
    ];
  };

  return (
    <div className={`fixed inset-0 z-40 ${open ? '' : 'pointer-events-none'}`} aria-hidden={!open}>
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-slate-900/20 backdrop-blur-[2px] transition-opacity duration-300 ${
          open ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <aside
        role="dialog"
        aria-modal={open}
        aria-label="订单详情"
        className={`absolute right-0 top-0 flex h-full w-[420px] flex-col border-l border-slate-200 bg-white shadow-2xl transition-transform duration-300 ${
          open ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {order && (
          <>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-base font-semibold text-slate-900">{order.customer}</h2>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${STATUS_STYLES[order.status]}`}
                  >
                    {order.status}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[11px] text-slate-400">{order.id}</p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭详情"
                className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              >
                <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
              <div className="rounded-xl bg-slate-50 p-4">
                <div className="text-[11px] text-slate-500">订单金额</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-2xl font-semibold tabular-nums text-slate-900">
                    {formatAmount(order.amount)}
                  </span>
                  <span className="text-[11px] text-slate-400">{order.items} 件商品</span>
                </div>
              </div>

              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                {[
                  ['客户联系人', order.contact],
                  ['下单渠道', order.channel],
                  ['发货仓', order.warehouse],
                  ['承运商', order.carrier],
                  ['更新时间', order.updatedAt],
                  ['优先级', order.expedited ? '加急' : '标准'],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-[11px] text-slate-400">{label}</dt>
                    <dd className="mt-0.5 text-xs font-medium text-slate-800">{value}</dd>
                  </div>
                ))}
              </dl>

              <div>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  履约进度
                </div>
                <ol className="mt-3">
                  {order.timeline.map((step, index) => {
                    const last = index === order.timeline.length - 1;
                    return (
                      <li key={`${step.label}-${index}`} className={`relative flex gap-3 ${last ? '' : 'pb-4'}`}>
                        {!last && <span className="absolute left-[5px] top-4 h-full w-px bg-slate-200" />}
                        <span
                          className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${
                            step.done
                              ? 'bg-blue-600 ring-4 ring-blue-50'
                              : 'border border-slate-300 bg-white ring-4 ring-slate-50'
                          }`}
                        />
                        <div className="flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-xs ${step.done ? 'font-medium text-slate-800' : 'text-slate-400'}`}
                            >
                              {step.label}
                            </span>
                            <span className="text-[11px] tabular-nums text-slate-400">{step.at}</span>
                          </div>
                          <div className="text-[11px] text-slate-400">{step.actor}</div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>

              <div className="rounded-xl border border-amber-200/70 bg-amber-50/60 p-3">
                <div className="text-[11px] font-medium text-amber-800">备注</div>
                <p className="mt-1 text-xs leading-relaxed text-amber-700">{order.note}</p>
              </div>
            </div>

            <div className="border-t border-slate-100 px-5 py-3.5">
              <div
                className={`mb-2 text-[11px] transition-opacity ${
                  flash ? 'opacity-100' : 'opacity-0'
                } ${flash?.error ? 'text-rose-600' : 'text-emerald-600'}`}
                role="status"
              >
                {flash?.text ?? '\u00a0'}
              </div>
              <div className="flex items-center gap-2">
                {actionsFor(order).map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    disabled={busy}
                    onClick={() => void run(action)}
                    className={`flex-1 rounded-lg px-3 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-60 ${TONE_STYLES[action.tone]}`}
                  >
                    {pending === action.label ? '处理中…' : action.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
