import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function resolveInsideRoot(rootDir: string, ...segments: string[]): Promise<string> {
  const realRoot = await fs.realpath(rootDir);
  const candidate = path.resolve(realRoot, ...segments);
  const rel = path.relative(realRoot, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new SecurityError(`Path traversal blocked: ${segments.join('/')}`);
  }
  if (await pathExists(candidate)) {
    const realCandidate = await fs.realpath(candidate);
    const realRel = path.relative(realRoot, realCandidate);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new SecurityError(`Symlink escape blocked: ${segments.join('/')}`);
    }
    return realCandidate;
  }
  return candidate;
}

export function makeUrlNodeId(): string {
  return `url:${crypto.randomBytes(5).toString('hex').slice(0, 8)}`;
}

export function makePinId(): string {
  return `pin_${crypto.randomBytes(4).toString('hex')}`;
}

export function makeMessageId(): string {
  return `msg_${crypto.randomBytes(4).toString('hex')}`;
}

export function generateAuthToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export const DEFAULT_ARTIFACTS_GITIGNORE = `.runtime.json
.events.jsonl
.cache/
canvas.json
pins.json
`;

export async function ensureArtifactsGitignore(workspaceRoot: string): Promise<void> {
  const artifactsDir = path.join(workspaceRoot, '.pinsight');
  await fs.mkdir(artifactsDir, { recursive: true });
  const gitignorePath = path.join(artifactsDir, '.gitignore');
  if (!(await pathExists(gitignorePath))) {
    await fs.writeFile(gitignorePath, DEFAULT_ARTIFACTS_GITIGNORE, 'utf8');
  }
}

let writeCounter = 0;

export async function atomicWriteJson(
  filePath: string,
  data: unknown,
  options?: { mode?: number },
): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp-${process.pid}-${Date.now()}-${++writeCounter}`);
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  await fs.writeFile(tmpPath, payload, {
    encoding: 'utf8',
    mode: options?.mode,
  });
  if (options?.mode !== undefined) {
    await fs.chmod(tmpPath, options.mode).catch(() => undefined);
  }
  await fs.rename(tmpPath, filePath);
}

export async function appendJsonLine(filePath: string, record: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  await fs.appendFile(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}
