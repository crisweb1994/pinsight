import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type ErrorsFile,
  ErrorsFileSchema,
  type NodeErrorBucket,
  type NodeErrorRecord,
  type RuntimeVerificationStatus,
  atomicWriteJson,
  pathExists,
} from '@pinsight/shared';

const MAX_ERRORS_PER_BUCKET = 20;

export interface WarningItem {
  code: 'missing_preview' | 'tailwind_v3_content';
  message: string;
}

export interface NodeErrorReport {
  nodeId: string;
  compileErrors: Array<NodeErrorRecord & { stale: boolean }>;
  runtimeErrors: Array<NodeErrorRecord & { stale: boolean }>;
  warnings: WarningItem[];
  runtimeVerification: RuntimeVerificationStatus;
  hint: string;
}

export class ErrorStore {
  readonly errorsPath: string;
  private buckets = new Map<string, NodeErrorBucket>();
  private warnings = new Map<string, WarningItem>();

  constructor(readonly workspaceRoot: string) {
    this.errorsPath = path.join(workspaceRoot, '.pinsight', '.cache', 'errors.json');
  }

  async init(): Promise<void> {
    if (!(await pathExists(this.errorsPath))) return;
    try {
      const raw = await fs.readFile(this.errorsPath, 'utf8');
      const parsed = ErrorsFileSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        for (const [nodeId, bucket] of Object.entries(parsed.data.buckets)) {
          this.buckets.set(nodeId, bucket);
        }
      }
    } catch {
      // ignore corrupt cache
    }
  }

  private getOrCreateBucket(nodeId: string): NodeErrorBucket {
    let bucket = this.buckets.get(nodeId);
    if (!bucket) {
      bucket = {
        nodeId,
        lastSourceModifiedAt: 0,
        lastCompileCheckedAt: 0,
        lastRuntimeBootAt: 0,
        errors: [],
      };
      this.buckets.set(nodeId, bucket);
    }
    return bucket;
  }

  private async persist(): Promise<void> {
    const file: ErrorsFile = {
      schemaVersion: 1,
      buckets: Object.fromEntries(this.buckets.entries()),
    };
    await atomicWriteJson(this.errorsPath, file);
  }

  setWarning(code: WarningItem['code'], message: string | null): void {
    if (message === null) {
      this.warnings.delete(code);
    } else {
      this.warnings.set(code, { code, message });
    }
  }

  getWarnings(): WarningItem[] {
    return Array.from(this.warnings.values());
  }

  async markSourceModified(nodeId: string, ts = Date.now()): Promise<void> {
    const bucket = this.getOrCreateBucket(nodeId);
    bucket.lastSourceModifiedAt = Math.max(bucket.lastSourceModifiedAt, ts);
    await this.persist();
  }

  async markNodesModified(nodeIds: string[], ts = Date.now()): Promise<void> {
    if (nodeIds.length === 0) return;
    for (const nodeId of nodeIds) {
      const bucket = this.getOrCreateBucket(nodeId);
      bucket.lastSourceModifiedAt = Math.max(bucket.lastSourceModifiedAt, ts);
    }
    await this.persist();
  }

  async setCompileErrors(
    nodeId: string,
    errors: Array<{
      message: string;
      frame?: string;
      loc?: { file: string; line: number; column: number };
    }>,
    checkedAt = Date.now(),
  ): Promise<void> {
    const bucket = this.getOrCreateBucket(nodeId);
    bucket.lastCompileCheckedAt = checkedAt;
    const nonCompile = bucket.errors.filter((e) => e.kind !== 'compile');
    const compileRecords: NodeErrorRecord[] = errors.map((err) => ({
      id: `err_${crypto.randomBytes(4).toString('hex')}`,
      nodeId,
      kind: 'compile',
      message: err.message,
      frame: err.frame,
      loc: err.loc,
      capturedAt: checkedAt,
    }));
    bucket.errors = [...compileRecords, ...nonCompile].slice(-MAX_ERRORS_PER_BUCKET);
    await this.persist();
  }

  async recordRuntimeError(input: {
    nodeId: string;
    kind: 'runtime' | 'console_error';
    message: string;
    stack?: string;
    url?: string;
    capturedAt?: number;
  }): Promise<NodeErrorRecord> {
    const bucket = this.getOrCreateBucket(input.nodeId);
    const record: NodeErrorRecord = {
      id: `err_${crypto.randomBytes(4).toString('hex')}`,
      nodeId: input.nodeId,
      kind: input.kind,
      message: input.message,
      stack: input.stack,
      url: input.url,
      capturedAt: input.capturedAt ?? Date.now(),
    };
    bucket.errors.push(record);
    if (bucket.errors.length > MAX_ERRORS_PER_BUCKET) {
      bucket.errors = bucket.errors.slice(-MAX_ERRORS_PER_BUCKET);
    }
    await this.persist();
    return record;
  }

  async recordPageBoot(nodeId: string, bootedAt = Date.now()): Promise<void> {
    const bucket = this.getOrCreateBucket(nodeId);
    bucket.lastRuntimeBootAt = Math.max(bucket.lastRuntimeBootAt, bootedAt);
    // Clear older runtime/console errors from previous page lifecycle
    bucket.errors = bucket.errors.filter(
      (e) => e.kind === 'compile' || e.capturedAt >= bootedAt,
    );
    await this.persist();
  }

  getNodeReport(nodeId: string): NodeErrorReport {
    const bucket = this.getOrCreateBucket(nodeId);
    const compileErrors = bucket.errors
      .filter((e) => e.kind === 'compile')
      .map((e) => ({ ...e, stale: false }));

    const runtimeErrors = bucket.errors
      .filter((e) => e.kind === 'runtime' || e.kind === 'console_error')
      .map((e) => ({
        ...e,
        // v1.1 exact freshness check: any error captured before last source modification is stale
        stale: e.capturedAt < bucket.lastSourceModifiedAt,
      }));

    const hasFreshRuntime = runtimeErrors.some((e) => !e.stale);
    let runtimeVerification: RuntimeVerificationStatus;
    let hint: string;

    if (hasFreshRuntime) {
      runtimeVerification = 'has_fresh_errors';
      hint = '存在最新运行时报错，请先修复后在画布中刷新确认。';
    } else if (bucket.lastRuntimeBootAt >= bucket.lastSourceModifiedAt && bucket.lastRuntimeBootAt > 0) {
      runtimeVerification = 'verified_clean';
      hint =
        compileErrors.length > 0
          ? '存在编译报错，请修复源码。'
          : '编译通过且最新代码已在浏览器运行无异常。';
    } else {
      runtimeVerification = 'unverified_since_edit';
      hint =
        compileErrors.length > 0
          ? '存在编译报错，请修复源码。'
          : '编译通过，但代码修改后页面尚未重新运行，运行时异常未验证；若存在缓存报错均已标为 stale: true，请在画布中刷新该节点后重新获取。';
    }

    const warnings = nodeId.startsWith('file:') ? this.getWarnings() : [];

    return {
      nodeId,
      compileErrors,
      runtimeErrors,
      warnings,
      runtimeVerification,
      hint,
    };
  }

  getAllReports(nodeIds: string[]): NodeErrorReport[] {
    const allIds = new Set([...nodeIds, ...this.buckets.keys()]);
    return Array.from(allIds).map((id) => this.getNodeReport(id));
  }
}
