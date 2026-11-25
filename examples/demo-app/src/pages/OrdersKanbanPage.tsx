import { useMemo } from 'react';
import { toErrorMessage } from '../services/http';
import { OrdersProvider, useOrders } from '../features/orders/OrdersContext';
import { downloadOrdersCsv } from '../features/orders/exportCsv';
import type { Order, OrderStatus } from '../features/orders/types';
import KpiStrip from '../features/orders/components/KpiStrip';
import OrderCard from '../features/orders/components/OrderCard';
import DetailDrawer from '../features/orders/components/DetailDrawer';
import BatchToolbar from '../features/orders/components/BatchToolbar';
import BoardSkeleton from '../features/orders/components/BoardSkeleton';

const COLUMNS: { status: OrderStatus; accent: string }[] = [
  { status: '待发货', accent: 'bg-amber-400' },
  { status: '已签收', accent: 'bg-emerald-500' },
  { status: '退款中', accent: 'bg-rose-400' },
];

export default function OrdersKanbanPage() {
  return (
    <OrdersProvider>
      <OrdersKanbanView />
    </OrdersProvider>
  );
}

function OrdersKanbanView() {
  const {
    status,
    items,
    error,
    selection,
    activeId,
    toast,
    busy,
    reload,
    toggleSelect,
    selectMany,
    clearSelection,
    openDrawer,
    closeDrawer,
    shipOrders,
    printLabels,
    approveRefund,
    rejectRefund,
    showToast,
  } = useOrders();

  const groups = useMemo(
    () => COLUMNS.map((column) => ({ ...column, orders: items.filter((order) => order.status === column.status) })),
    [items],
  );

  const selectedOrders = useMemo(
    () => items.filter((order) => selection.includes(order.id)),
    [items, selection],
  );

  const activeOrder = items.find((order) => order.id === activeId) ?? null;

  const toggleColumn = (orders: Order[]) => {
    const ids = orders.map((order) => order.id);
    const allSelected = ids.length > 0 && ids.every((id) => selection.includes(id));
    selectMany(
      allSelected
        ? selection.filter((id) => !ids.includes(id))
        : Array.from(new Set([...selection, ...ids])),
    );
  };

  const runBatch = async (kind: 'ship' | 'label') => {
    try {
      const message =
        kind === 'ship' ? await shipOrders(selection) : await printLabels(selection);
      showToast(message);
    } catch (actionError) {
      showToast(toErrorMessage(actionError));
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-[11px] font-bold text-white">
              OS
            </span>
            <span className="text-sm font-semibold text-slate-900">Order Studio</span>
            <span className="text-xs text-slate-300">/</span>
            <span className="text-xs text-slate-500">订单看板</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                downloadOrdersCsv(items);
                showToast(`已导出 ${items.length} 单 CSV`);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
            >
              导出报表
            </button>
            <button
              type="button"
              onClick={() => showToast('新建订单表单待接入')}
              className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-xs transition hover:bg-blue-700"
            >
              新建订单
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] px-6 pb-28 pt-6">
        {status === 'ready' && <KpiStrip orders={items} />}

        <div className="mb-4 mt-5 flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold text-slate-900">订单看板</h1>
            <p className="mt-0.5 text-[11px] text-slate-400">
              勾选卡片可批量处理，点击卡片打开右侧详情抽屉
            </p>
          </div>
          {status === 'ready' && (
            <span className="text-[11px] text-slate-400">共 {items.length} 单 · 3 个状态列</span>
          )}
        </div>

        {status === 'loading' && <BoardSkeleton />}

        {status === 'error' && (
          <div className="flex min-h-[320px] flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white p-10 text-center shadow-2xs">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" aria-hidden="true">
                <path
                  d="M10 6.5v4M10 13.5v.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
                <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.4" />
              </svg>
            </div>
            <p className="mt-3 text-sm font-medium text-slate-800">订单加载失败</p>
            <p className="mt-1 max-w-md text-xs text-slate-500">{error}</p>
            <button
              type="button"
              onClick={() => void reload()}
              className="mt-4 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
            >
              重新加载
            </button>
          </div>
        )}

        {status === 'ready' && (
          <div className="grid grid-cols-3 gap-4">
            {groups.map((group) => {
              const allSelected =
                group.orders.length > 0 && group.orders.every((order) => selection.includes(order.id));
              return (
                <section
                  key={group.status}
                  className="flex min-h-[420px] flex-col rounded-2xl border border-slate-200/70 bg-slate-100/50 p-3"
                >
                  <div className="flex items-center justify-between px-1 pb-3">
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${group.accent}`} />
                      <span className="text-xs font-semibold text-slate-700">{group.status}</span>
                      <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-slate-500 ring-1 ring-inset ring-slate-200">
                        {group.orders.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleColumn(group.orders)}
                      className="rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition hover:bg-white hover:text-slate-600"
                    >
                      {allSelected ? '取消全选' : '全选'}
                    </button>
                  </div>

                  <div className="flex-1 space-y-2.5">
                    {group.orders.map((order) => (
                      <OrderCard
                        key={order.id}
                        order={order}
                        checked={selection.includes(order.id)}
                        onToggle={toggleSelect}
                        onOpen={openDrawer}
                      />
                    ))}
                    {group.orders.length === 0 && (
                      <div className="flex h-32 items-center justify-center rounded-xl border border-dashed border-slate-300 text-[11px] text-slate-400">
                        暂无订单
                      </div>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>

      <BatchToolbar
        selected={selectedOrders}
        busy={busy}
        onShip={() => void runBatch('ship')}
        onPrint={() => void runBatch('label')}
        onClear={clearSelection}
      />

      <div
        className={`fixed bottom-6 left-6 z-30 rounded-xl bg-slate-900 px-3.5 py-2 text-xs text-white shadow-xl transition-all duration-200 ${
          toast ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0'
        }`}
        role="status"
      >
        {toast}
      </div>

      <DetailDrawer
        order={activeOrder}
        busy={busy}
        onClose={closeDrawer}
        onShip={async (id) => shipOrders([id])}
        onPrint={async (id) => printLabels([id])}
        onApproveRefund={approveRefund}
        onRejectRefund={rejectRefund}
      />
    </div>
  );
}
