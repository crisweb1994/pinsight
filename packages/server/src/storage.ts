import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type ArtifactEvent,
  type CanvasNode,
  type CanvasState,
  CanvasStateSchema,
  type PinAnchor,
  type PinsFile,
  PinsFileSchema,
  type SpatialPin,
  type VariantMeta,
  VariantMetaSchema,
  appendJsonLine,
  atomicWriteJson,
  ensureArtifactsGitignore,
  makeFileNodeId,
  makeMessageId,
  makePinId,
  makeUrlNodeId,
  parseFileNodeId,
  pathExists,
  resolveInsideRoot,
  validateLocalUrl,
} from '@pinsight/shared';

const DEFAULT_CARD_WIDTH = 1280;
const DEFAULT_CARD_HEIGHT = 800;
const HORIZONTAL_GAP = 80;
const VERTICAL_GAP = 240;

export interface MarkFixedResult {
  updated: string[];
  skipped: Array<{ pinId: string; reason: string }>;
}

export class CanvasStorage {
  readonly artifactsDir: string;
  readonly canvasPath: string;
  readonly pinsPath: string;
  readonly eventsPath: string;

  private canvas: CanvasState;
  private pins: SpatialPin[];
  private variantMetas = new Map<string, VariantMeta>();
  private hasPreviewTsx = false;

  constructor(readonly workspaceRoot: string) {
    this.artifactsDir = path.join(workspaceRoot, '.pinsight');
    this.canvasPath = path.join(this.artifactsDir, 'canvas.json');
    this.pinsPath = path.join(this.artifactsDir, 'pins.json');
    this.eventsPath = path.join(this.artifactsDir, '.events.jsonl');

    this.canvas = {
      schemaVersion: 1,
      camera: { x: 0, y: 0, zoom: 1 },
      nodes: {},
      updatedAt: Date.now(),
    };
    this.pins = [];
  }

  async init(): Promise<void> {
    await ensureArtifactsGitignore(this.workspaceRoot);

    if (await pathExists(this.canvasPath)) {
      try {
        const raw = await fs.readFile(this.canvasPath, 'utf8');
        const parsed = CanvasStateSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          this.canvas = parsed.data;
        }
      } catch {
        // start fresh on corrupt file
      }
    }

    if (await pathExists(this.pinsPath)) {
      try {
        const raw = await fs.readFile(this.pinsPath, 'utf8');
        const parsed = PinsFileSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          this.pins = parsed.data.pins;
        }
      } catch {
        // start fresh on corrupt file
      }
    }

    await this.refreshPreviewStatus();
  }

  async refreshPreviewStatus(): Promise<boolean> {
    const previewPath = path.join(this.artifactsDir, 'preview.tsx');
    this.hasPreviewTsx = await pathExists(previewPath);
    return this.hasPreviewTsx;
  }

  getHasPreviewTsx(): boolean {
    return this.hasPreviewTsx;
  }

  getCanvasState(): CanvasState {
    return this.canvas;
  }

  getVariantMetas(): Record<string, VariantMeta> {
    return Object.fromEntries(this.variantMetas.entries());
  }

  getVariantMeta(nodeId: string): VariantMeta | undefined {
    return this.variantMetas.get(nodeId);
  }

  getPins(filters?: { nodeId?: string; status?: 'open' | 'fixed' | 'resolved' | 'all' }): SpatialPin[] {
    const activeNodeIds = new Set(Object.keys(this.canvas.nodes));
    return this.pins.filter((pin) => {
      if (!activeNodeIds.has(pin.nodeId)) return false;
      if (filters?.nodeId && pin.nodeId !== filters.nodeId) return false;
      if (filters?.status && filters.status !== 'all' && pin.status !== filters.status) {
        return false;
      }
      return true;
    });
  }

  async recordEvent(event: ArtifactEvent): Promise<void> {
    await appendJsonLine(this.eventsPath, event);
  }

  private async persistCanvas(): Promise<void> {
    this.canvas.updatedAt = Date.now();
    await atomicWriteJson(this.canvasPath, this.canvas);
  }

  private async persistPins(): Promise<void> {
    const payload: PinsFile = {
      schemaVersion: 1,
      pins: this.pins,
    };
    await atomicWriteJson(this.pinsPath, payload);
  }

  private computeAutoPosition(topic: string): { x: number; y: number } {
    const nodes = Object.values(this.canvas.nodes);
    const sameTopicNodes = nodes.filter(
      (n) => n.source.type === 'file' && n.source.topic === topic,
    );

    if (sameTopicNodes.length > 0) {
      const maxRight = Math.max(
        ...sameTopicNodes.map((n) => n.position.x + n.size.width),
      );
      const rowY = sameTopicNodes[0].position.y;
      return { x: maxRight + HORIZONTAL_GAP, y: rowY };
    }

    if (nodes.length === 0) {
      return { x: 0, y: 0 };
    }

    const maxBottom = Math.max(...nodes.map((n) => n.position.y + n.size.height));
    return { x: 0, y: maxBottom + VERTICAL_GAP };
  }

  async upsertFileVariant(
    topic: string,
    variant: string,
  ): Promise<{ node: CanvasNode; meta: VariantMeta; created: boolean } | null> {
    const variantDir = await resolveInsideRoot(this.artifactsDir, topic, variant);
    const metaPath = await resolveInsideRoot(variantDir, 'meta.json');
    if (!(await pathExists(metaPath))) return null;

    let meta: VariantMeta;
    try {
      const raw = await fs.readFile(metaPath, 'utf8');
      const parsed = VariantMetaSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      meta = parsed.data;
    } catch {
      return null;
    }

    const entryPath = await resolveInsideRoot(variantDir, meta.entry);
    if (!(await pathExists(entryPath))) return null;

    const nodeId = makeFileNodeId(topic, variant);
    const existing = this.canvas.nodes[nodeId];
    this.variantMetas.set(nodeId, meta);

    if (existing) {
      return { node: existing, meta, created: false };
    }

    const isNewTopic = !Object.values(this.canvas.nodes).some(
      (n) => n.source.type === 'file' && n.source.topic === topic,
    );
    if (isNewTopic) {
      await this.recordEvent({ ts: Date.now(), type: 'topic_detected', topic });
    }

    const node: CanvasNode = {
      id: nodeId,
      position: this.computeAutoPosition(topic),
      size: { width: DEFAULT_CARD_WIDTH, height: DEFAULT_CARD_HEIGHT },
      source: { type: 'file', topic, variant },
    };
    this.canvas.nodes[nodeId] = node;
    await this.persistCanvas();
    await this.recordEvent({
      ts: Date.now(),
      type: 'variant_ready',
      nodeId,
      topic,
      variant,
    });
    return { node, meta, created: true };
  }

  async removeFileVariant(topic: string, variant: string): Promise<string | null> {
    const nodeId = makeFileNodeId(topic, variant);
    if (!this.canvas.nodes[nodeId]) return null;
    delete this.canvas.nodes[nodeId];
    this.variantMetas.delete(nodeId);
    await this.persistCanvas();
    return nodeId;
  }

  async addUrlNode(
    inputUrl: string,
    viteOrigin: string,
    title?: string,
  ): Promise<{ node: CanvasNode; sameSite: boolean }> {
    const validated = validateLocalUrl(inputUrl, viteOrigin);
    const nodeId = makeUrlNodeId();
    const nodes = Object.values(this.canvas.nodes);
    const position =
      nodes.length === 0
        ? { x: 0, y: 0 }
        : {
            x: 0,
            y: Math.max(...nodes.map((n) => n.position.y + n.size.height)) + VERTICAL_GAP,
          };

    const parsed = new URL(validated.url);
    const node: CanvasNode = {
      id: nodeId,
      position,
      size: { width: DEFAULT_CARD_WIDTH, height: DEFAULT_CARD_HEIGHT },
      source: {
        type: 'url',
        startUrl: validated.url,
        title: title?.trim() || `${parsed.pathname}${parsed.search}`,
      },
    };
    this.canvas.nodes[nodeId] = node;
    await this.persistCanvas();
    await this.recordEvent({
      ts: Date.now(),
      type: 'url_node_added',
      nodeId,
      startUrl: validated.url,
    });
    return { node, sameSite: validated.sameSite };
  }

  async deleteUrlNode(nodeId: string): Promise<boolean> {
    const node = this.canvas.nodes[nodeId];
    if (!node || node.source.type !== 'url') return false;
    delete this.canvas.nodes[nodeId];
    const before = this.pins.length;
    this.pins = this.pins.filter((p) => p.nodeId !== nodeId);
    await this.persistCanvas();
    if (this.pins.length !== before) {
      await this.persistPins();
    }
    return true;
  }

  async patchLayout(patch: {
    camera?: { x: number; y: number; zoom: number };
    nodes?: Record<
      string,
      {
        position?: { x: number; y: number };
        size?: { width: number; height: number };
        collapsed?: boolean;
        starred?: boolean;
      }
    >;
  }): Promise<CanvasState> {
    if (patch.camera) {
      this.canvas.camera = patch.camera;
    }
    if (patch.nodes) {
      for (const [nodeId, nodePatch] of Object.entries(patch.nodes)) {
        const existing = this.canvas.nodes[nodeId];
        if (!existing) continue;
        if (nodePatch.position) existing.position = nodePatch.position;
        if (nodePatch.size) existing.size = nodePatch.size;
        if (nodePatch.collapsed !== undefined) existing.collapsed = nodePatch.collapsed;
        if (nodePatch.starred !== undefined) existing.starred = nodePatch.starred;
      }
    }
    await this.persistCanvas();
    return this.canvas;
  }

  async createPin(input: {
    nodeId: string;
    url: string;
    anchor: PinAnchor;
    message: string;
  }): Promise<SpatialPin> {
    if (!this.canvas.nodes[input.nodeId]) {
      throw new Error(`Node not found: ${input.nodeId}`);
    }
    const now = Date.now();
    const pin: SpatialPin = {
      id: makePinId(),
      nodeId: input.nodeId,
      url: input.url,
      capturedAt: now,
      status: 'open',
      reopenCount: 0,
      anchorState: 'active',
      anchor: input.anchor,
      messages: [
        {
          id: makeMessageId(),
          role: 'human',
          content: input.message,
          createdAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };
    this.pins.push(pin);
    await this.persistPins();
    await this.recordEvent({
      ts: now,
      type: 'pin_created',
      pinId: pin.id,
      nodeId: pin.nodeId,
      url: pin.url,
    });
    return pin;
  }

  async markPinsFixed(
    fixes: Array<{ pinId: string; summary: string }>,
  ): Promise<MarkFixedResult> {
    const updated: string[] = [];
    const skipped: Array<{ pinId: string; reason: string }> = [];
    const now = Date.now();

    for (const fix of fixes) {
      const pin = this.pins.find((p) => p.id === fix.pinId);
      if (!pin) {
        skipped.push({ pinId: fix.pinId, reason: 'Pin not found' });
        continue;
      }
      if (pin.status !== 'open') {
        skipped.push({
          pinId: fix.pinId,
          reason: `Cannot mark fixed from status "${pin.status}" (only "open" pins can be marked fixed)`,
        });
        continue;
      }
      pin.status = 'fixed';
      pin.updatedAt = now;
      pin.messages.push({
        id: makeMessageId(),
        role: 'agent',
        content: fix.summary,
        createdAt: now,
      });
      updated.push(pin.id);
      await this.recordEvent({
        ts: now,
        type: 'pin_fixed',
        pinId: pin.id,
        nodeId: pin.nodeId,
      });
    }

    if (updated.length > 0) {
      await this.persistPins();
    }
    return { updated, skipped };
  }

  async resolvePin(pinId: string): Promise<SpatialPin> {
    const pin = this.pins.find((p) => p.id === pinId);
    if (!pin) throw new Error(`Pin not found: ${pinId}`);
    if (pin.status !== 'fixed') {
      throw new Error(`Only "fixed" pins can be resolved (current: ${pin.status})`);
    }
    const now = Date.now();
    pin.status = 'resolved';
    pin.updatedAt = now;
    await this.persistPins();
    await this.recordEvent({
      ts: now,
      type: 'pin_resolved',
      pinId: pin.id,
      nodeId: pin.nodeId,
    });
    return pin;
  }

  async reopenPin(pinId: string, message: string): Promise<SpatialPin> {
    const pin = this.pins.find((p) => p.id === pinId);
    if (!pin) throw new Error(`Pin not found: ${pinId}`);
    if (pin.status !== 'fixed' && pin.status !== 'resolved') {
      throw new Error(`Only "fixed" or "resolved" pins can be reopened (current: ${pin.status})`);
    }
    const now = Date.now();
    const fromStatus = pin.status;
    pin.status = 'open';
    if (fromStatus === 'fixed') {
      pin.reopenCount += 1;
    }
    pin.updatedAt = now;
    pin.messages.push({
      id: makeMessageId(),
      role: 'human',
      content: message,
      createdAt: now,
    });
    await this.persistPins();
    await this.recordEvent({
      ts: now,
      type: 'pin_reopened',
      pinId: pin.id,
      nodeId: pin.nodeId,
      fromStatus,
      reopenCount: pin.reopenCount,
    });
    return pin;
  }

  async deletePin(pinId: string): Promise<SpatialPin> {
    const idx = this.pins.findIndex((p) => p.id === pinId);
    if (idx === -1) throw new Error(`Pin not found: ${pinId}`);
    const pin = this.pins[idx];
    if (pin.status === 'fixed') {
      throw new Error('Cannot delete a "fixed" pin; please resolve or reopen it first');
    }
    this.pins.splice(idx, 1);
    await this.persistPins();
    await this.recordEvent({
      ts: Date.now(),
      type: 'pin_deleted',
      pinId: pin.id,
      nodeId: pin.nodeId,
      prevStatus: pin.status,
    });
    return pin;
  }

  async scanExistingVariants(): Promise<void> {
    if (!(await pathExists(this.artifactsDir))) return;
    const topicEntries = await fs.readdir(this.artifactsDir, { withFileTypes: true });
    for (const topicEntry of topicEntries) {
      if (!topicEntry.isDirectory() || topicEntry.name.startsWith('.')) continue;
      const topicDir = path.join(this.artifactsDir, topicEntry.name);
      const variantEntries = await fs.readdir(topicDir, { withFileTypes: true });
      for (const variantEntry of variantEntries) {
        if (!variantEntry.isDirectory() || variantEntry.name.startsWith('.')) continue;
        await this.upsertFileVariant(topicEntry.name, variantEntry.name);
      }
    }

    // Prune file nodes whose disk directories no longer exist
    let removedAny = false;
    for (const node of Object.values(this.canvas.nodes)) {
      if (node.source.type !== 'file') continue;
      const parsed = parseFileNodeId(node.id);
      if (!parsed) continue;
      const metaPath = path.join(this.artifactsDir, parsed.topic, parsed.variant, 'meta.json');
      if (!(await pathExists(metaPath))) {
        delete this.canvas.nodes[node.id];
        this.variantMetas.delete(node.id);
        removedAny = true;
      }
    }
    if (removedAny) {
      await this.persistCanvas();
    }
  }
}
