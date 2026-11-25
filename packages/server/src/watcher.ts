import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { makeFileNodeId } from '@pinsight/shared';
import type { ErrorStore } from './error-store.js';
import type { CanvasStorage } from './storage.js';

export interface WatcherCallbacks {
  onNodeUpserted: (nodeId: string) => void;
  onNodeRemoved: (nodeId: string) => void;
  onVariantSourceChanged: (nodeId: string) => void;
  onPreviewChanged: (exists: boolean) => void;
}

const IGNORED_FILES = new Set([
  '.runtime.json',
  '.events.jsonl',
  'canvas.json',
  'pins.json',
  '.gitignore',
]);

export class WorkspaceWatcher {
  private artifactsWatcher: FSWatcher | null = null;
  private srcWatcher: FSWatcher | null = null;
  private debounceTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly storage: CanvasStorage,
    private readonly errorStore: ErrorStore,
    private readonly callbacks: WatcherCallbacks,
    private readonly debounceMs = 500,
  ) {}

  async start(): Promise<void> {
    await this.storage.scanExistingVariants();
    const hasPreview = await this.storage.refreshPreviewStatus();
    this.syncPreviewWarning(hasPreview);

    const artifactsDir = this.storage.artifactsDir;
    this.artifactsWatcher = chokidar.watch(artifactsDir, {
      ignoreInitial: true,
      depth: 4,
      ignored: (filePath: string) => {
        const rel = path.relative(artifactsDir, filePath);
        if (!rel) return false;
        const top = rel.split(path.sep)[0];
        if (top === '.cache' || top.startsWith('.tmp-')) return true;
        if (IGNORED_FILES.has(top)) return true;
        return false;
      },
    });

    const handleArtifactChange = (event: string, filePath: string) => {
      const rel = path.relative(artifactsDir, filePath);
      if (!rel || rel.startsWith('..')) return;
      const parts = rel.split(path.sep);

      if (parts[0] === 'preview.tsx') {
        void this.handlePreviewChange();
        return;
      }

      if (parts.length < 2) return;
      const [topic, variant] = parts;
      if (topic.startsWith('.') || variant.startsWith('.')) return;

      const key = `${topic}/${variant}`;
      const existingTimer = this.debounceTimers.get(key);
      if (existingTimer) clearTimeout(existingTimer);

      const timer = setTimeout(() => {
        this.debounceTimers.delete(key);
        void this.reconcileVariant(topic, variant, event);
      }, this.debounceMs);
      this.debounceTimers.set(key, timer);
    };

    this.artifactsWatcher
      .on('add', (p) => handleArtifactChange('add', p))
      .on('change', (p) => handleArtifactChange('change', p))
      .on('unlink', (p) => handleArtifactChange('unlink', p))
      .on('unlinkDir', (p) => handleArtifactChange('unlinkDir', p));

    const srcDir = path.join(this.workspaceRoot, 'src');
    this.srcWatcher = chokidar.watch(srcDir, {
      ignoreInitial: true,
      ignored: /(^|[/\\])(\.|node_modules)/,
    });
    const handleSrcChange = () => {
      const urlNodeIds = Object.values(this.storage.getCanvasState().nodes)
        .filter((n) => n.source.type === 'url')
        .map((n) => n.id);
      if (urlNodeIds.length > 0) {
        void this.errorStore.markNodesModified(urlNodeIds, Date.now());
      }
    };
    this.srcWatcher
      .on('add', handleSrcChange)
      .on('change', handleSrcChange)
      .on('unlink', handleSrcChange);
  }

  private syncPreviewWarning(exists: boolean): void {
    this.errorStore.setWarning(
      'missing_preview',
      exists
        ? null
        : '缺少 .pinsight/preview.tsx：探索方案将以无 Provider 包装模式渲染，可能缺少全局样式或组件库上下文。',
    );
  }

  private async handlePreviewChange(): Promise<void> {
    const exists = await this.storage.refreshPreviewStatus();
    this.syncPreviewWarning(exists);
    const fileNodeIds = Object.values(this.storage.getCanvasState().nodes)
      .filter((n) => n.source.type === 'file')
      .map((n) => n.id);
    if (fileNodeIds.length > 0) {
      await this.errorStore.markNodesModified(fileNodeIds, Date.now());
    }
    this.callbacks.onPreviewChanged(exists);
  }

  private async reconcileVariant(topic: string, variant: string, _event: string): Promise<void> {
    const nodeId = makeFileNodeId(topic, variant);
    const result = await this.storage.upsertFileVariant(topic, variant);
    if (result) {
      await this.errorStore.markSourceModified(nodeId, Date.now());
      this.callbacks.onNodeUpserted(nodeId);
      this.callbacks.onVariantSourceChanged(nodeId);
    } else {
      const removed = await this.storage.removeFileVariant(topic, variant);
      if (removed) {
        this.callbacks.onNodeRemoved(removed);
      }
    }
  }

  async close(): Promise<void> {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    await Promise.allSettled([
      this.artifactsWatcher?.close(),
      this.srcWatcher?.close(),
    ]);
    this.artifactsWatcher = null;
    this.srcWatcher = null;
  }
}
