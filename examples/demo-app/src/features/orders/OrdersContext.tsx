import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type ReactNode,
} from 'react';
import { toErrorMessage } from '../../services/http';
import { ordersApi } from './api';
import type { Order } from './types';

type LoadStatus = 'loading' | 'ready' | 'error';

interface OrdersState {
  status: LoadStatus;
  items: Order[];
  error: string | null;
  selection: string[];
  activeId: string | null;
  toast: string | null;
  busy: boolean;
}

type OrdersAction =
  | { type: 'load/start'; silent: boolean }
  | { type: 'load/success'; items: Order[] }
  | { type: 'load/error'; error: string }
  | { type: 'selection/toggle'; id: string }
  | { type: 'selection/set'; ids: string[] }
  | { type: 'selection/clear' }
  | { type: 'drawer/open'; id: string }
  | { type: 'drawer/close' }
  | { type: 'toast/show'; message: string }
  | { type: 'toast/clear' }
  | { type: 'busy/set'; value: boolean };

const INITIAL_STATE: OrdersState = {
  status: 'loading',
  items: [],
  error: null,
  selection: [],
  activeId: null,
  toast: null,
  busy: false,
};

function ordersReducer(state: OrdersState, action: OrdersAction): OrdersState {
  switch (action.type) {
    case 'load/start':
      return action.silent ? state : { ...state, status: 'loading', error: null };
    case 'load/success':
      return { ...state, status: 'ready', items: action.items, error: null };
    case 'load/error':
      return { ...state, status: 'error', error: action.error };
    case 'selection/toggle':
      return {
        ...state,
        selection: state.selection.includes(action.id)
          ? state.selection.filter((id) => id !== action.id)
          : [...state.selection, action.id],
      };
    case 'selection/set':
      return { ...state, selection: action.ids };
    case 'selection/clear':
      return { ...state, selection: [] };
    case 'drawer/open':
      return { ...state, activeId: action.id };
    case 'drawer/close':
      return { ...state, activeId: null };
    case 'toast/show':
      return { ...state, toast: action.message };
    case 'toast/clear':
      return { ...state, toast: null };
    case 'busy/set':
      return { ...state, busy: action.value };
    default:
      return state;
  }
}

export interface OrdersContextValue {
  status: LoadStatus;
  items: Order[];
  error: string | null;
  selection: string[];
  activeId: string | null;
  toast: string | null;
  busy: boolean;
  reload: () => Promise<void>;
  toggleSelect: (id: string) => void;
  selectMany: (ids: string[]) => void;
  clearSelection: () => void;
  openDrawer: (id: string) => void;
  closeDrawer: () => void;
  shipOrders: (ids: string[]) => Promise<string>;
  printLabels: (ids: string[]) => Promise<string>;
  approveRefund: (id: string) => Promise<string>;
  rejectRefund: (id: string) => Promise<string>;
  showToast: (message: string) => void;
}

const OrdersContext = createContext<OrdersContextValue | null>(null);

export function OrdersProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(ordersReducer, INITIAL_STATE);

  const reload = useCallback(async (): Promise<void> => {
    dispatch({ type: 'load/start', silent: false });
    try {
      const { items } = await ordersApi.list();
      dispatch({ type: 'load/success', items });
    } catch (error) {
      dispatch({ type: 'load/error', error: toErrorMessage(error) });
    }
  }, []);

  const refreshSilently = useCallback(async (): Promise<void> => {
    dispatch({ type: 'load/start', silent: true });
    try {
      const { items } = await ordersApi.list();
      dispatch({ type: 'load/success', items });
    } catch (error) {
      dispatch({ type: 'toast/show', message: toErrorMessage(error) });
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!state.toast) return;
    const timer = setTimeout(() => dispatch({ type: 'toast/clear' }), 2200);
    return () => clearTimeout(timer);
  }, [state.toast]);

  const withBusy = useCallback(async <T,>(task: () => Promise<T>): Promise<T> => {
    dispatch({ type: 'busy/set', value: true });
    try {
      return await task();
    } finally {
      dispatch({ type: 'busy/set', value: false });
    }
  }, []);

  const toggleSelect = useCallback((id: string) => {
    dispatch({ type: 'selection/toggle', id });
  }, []);

  const selectMany = useCallback((ids: string[]) => {
    dispatch({ type: 'selection/set', ids });
  }, []);

  const clearSelection = useCallback(() => {
    dispatch({ type: 'selection/clear' });
  }, []);

  const openDrawer = useCallback((id: string) => {
    dispatch({ type: 'drawer/open', id });
  }, []);

  const closeDrawer = useCallback(() => {
    dispatch({ type: 'drawer/close' });
  }, []);

  const shipOrders = useCallback(
    (ids: string[]) =>
      withBusy(async () => {
        if (ids.length === 0) return '未选择订单';
        const { affected } = await ordersApi.ship(ids);
        dispatch({ type: 'selection/clear' });
        void refreshSilently();
        return `已提交 ${affected} 单发货`;
      }),
    [refreshSilently, withBusy],
  );

  const printLabels = useCallback(
    (ids: string[]) =>
      withBusy(async () => {
        if (ids.length === 0) return '未选择订单';
        const { affected } = await ordersApi.printLabels(ids);
        return `已打印 ${affected} 张面单`;
      }),
    [withBusy],
  );

  const approveRefund = useCallback(
    (id: string) =>
      withBusy(async () => {
        const { affected } = await ordersApi.approveRefund(id);
        void refreshSilently();
        return affected > 0 ? '退款已提交财务' : '该订单状态已变化，请刷新';
      }),
    [refreshSilently, withBusy],
  );

  const rejectRefund = useCallback(
    (id: string) =>
      withBusy(async () => {
        const { affected } = await ordersApi.rejectRefund(id);
        void refreshSilently();
        return affected > 0 ? '已驳回退款申请' : '该订单状态已变化，请刷新';
      }),
    [refreshSilently, withBusy],
  );

  const showToast = useCallback((message: string) => {
    dispatch({ type: 'toast/show', message });
  }, []);

  const value = useMemo<OrdersContextValue>(
    () => ({
      ...state,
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
    }),
    [
      state,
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
    ],
  );

  return <OrdersContext.Provider value={value}>{children}</OrdersContext.Provider>;
}

export function useOrders(): OrdersContextValue {
  const value = useContext(OrdersContext);
  if (!value) throw new Error('useOrders 必须在 <OrdersProvider> 内使用');
  return value;
}
