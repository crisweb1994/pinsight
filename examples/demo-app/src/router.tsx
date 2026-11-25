import type { ComponentType } from 'react';
import DashboardPage from './pages/DashboardPage';
import OrdersKanbanPage from './pages/OrdersKanbanPage';
import { navigate, usePathname } from './router/navigation';

interface RouteDefinition {
  path: string;
  title: string;
  Component: ComponentType;
}

export const routes: RouteDefinition[] = [
  { path: '/', title: '订单中心', Component: DashboardPage },
  { path: '/orders/kanban', title: '订单看板', Component: OrdersKanbanPage },
];

function normalize(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

export default function AppRouter() {
  const pathname = normalize(usePathname());
  const route = routes.find((item) => item.path === pathname);

  if (!route) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 text-slate-900">
        <p className="text-sm text-slate-500">页面不存在：{pathname}</p>
        <button
          type="button"
          onClick={() => navigate('/orders/kanban')}
          className="mt-3 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
        >
          前往订单看板
        </button>
      </div>
    );
  }

  const { Component } = route;
  return <Component />;
}
