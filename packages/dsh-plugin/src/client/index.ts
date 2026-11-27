import React from 'react';
import {
  CanvasPanel,
  CanvasTabTitle,
  PinsightClientStore,
  PinsightIcon,
} from './CanvasPanel.js';

export const PLUGIN_ID = 'dsh-plugin-pinsight';
export const name = 'pinsight-client';
export const inject = ['slots', 'sidebarRightTabs'];

export interface DshClientContext {
  slots: {
    inject: (name: string, register: () => () => void) => () => void;
    register: (
      descriptor: {
        name: string;
        key: string;
        inject?: (...args: unknown[]) => unknown;
      },
      component: React.ComponentType<any>,
    ) => () => void;
  };
  sidebarRightTabs: {
    register: (definition: {
      id: string;
      kind: string;
      priority: 'extension' | 'core' | string;
      title: () => string;
      keepMounted?: boolean;
      guide?: Array<{
        id: string;
        order: number;
        title: () => string;
        description: () => string;
        icon: React.ComponentType<any>;
      }>;
    }) => () => void;
  };
  effect?: (fn: () => void | (() => void), label?: string) => () => void;
}

export const apply = (ctx: DshClientContext): (() => void) => {
  const store = new PinsightClientStore();
  const disposers: Array<() => void> = [];

  const registerEffect = (fn: () => () => void, label: string) => {
    if (typeof ctx.effect === 'function') {
      disposers.push(ctx.effect(fn, label));
    } else {
      disposers.push(fn());
    }
  };

  registerEffect(
    () =>
      ctx.sidebarRightTabs.register({
        id: PLUGIN_ID,
        kind: 'pinsight',
        priority: 'extension',
        title: () => 'Pinsight 画布',
        keepMounted: false,
        guide: [
          {
            id: 'pinsight',
            order: 60,
            title: () => 'Pinsight 画布',
            description: () => '前端多方案比稿、DOM 图钉批注与一键直投',
            icon: PinsightIcon,
          },
        ],
      }),
    'pinsight: sidebar tab definition',
  );

  const PanelComponent = () => React.createElement(CanvasPanel, { store });
  const TitleComponent = () => React.createElement(CanvasTabTitle, { store });

  registerEffect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: PLUGIN_ID,
          },
          PanelComponent,
        ),
      ),
    'pinsight: sidebar tab body',
  );

  registerEffect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab.title', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab.title',
            key: PLUGIN_ID,
          },
          TitleComponent,
        ),
      ),
    'pinsight: sidebar tab title',
  );

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    store.dispose();
    for (const d of disposers.splice(0).reverse()) {
      try {
        d();
      } catch {
        // ignore
      }
    }
  };
};

export * from './panel-logic.js';
export { CanvasPanel, CanvasTabTitle, PinsightClientStore, PinsightIcon } from './CanvasPanel.js';
