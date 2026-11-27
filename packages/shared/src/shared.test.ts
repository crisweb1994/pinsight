import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ArtifactEventSchema,
  DispatchRequestSchema,
  PROMOTE_REQUIREMENTS,
  type RuntimeInfo,
  SecurityError,
  atomicWriteJson,
  buildPinsDispatchInstruction,
  buildPromoteDispatchInstruction,
  cleanupRuntimeInfo,
  discoverActiveInstance,
  ensureArtifactsGitignore,
  generateAuthToken,
  makeFileNodeId,
  normalizeUrl,
  parseFileNodeId,
  removeInstanceRegistry,
  resolveInsideRoot,
  upsertInstanceRegistry,
  validateLocalUrl,
  withFileLock,
  writeRuntimeInfo,
} from './index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'dsh-shared-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return await fs.realpath(dir);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('@pinsight/shared', () => {
  it('normalizes URLs consistently (trailing slash, query sort, hash router vs anchor)', () => {
    expect(normalizeUrl('http://localhost:5173/orders/?b=2&a=1#section')).toBe(
      'http://localhost:5173/orders?a=1&b=2',
    );
    expect(normalizeUrl('http://localhost:5173/orders?a=1&b=2')).toBe(
      'http://localhost:5173/orders?a=1&b=2',
    );
    expect(normalizeUrl('http://localhost:5173/#/orders/99')).toBe(
      'http://localhost:5173/#/orders/99',
    );
    expect(normalizeUrl('http://localhost:5173/')).toBe('http://localhost:5173/');
  });

  it('validates local URLs and blocks SSRF external or intranet hosts', () => {
    const okRel = validateLocalUrl('/orders?tab=1', 'http://localhost:5173');
    expect(okRel.url).toBe('http://localhost:5173/orders?tab=1');
    expect(okRel.sameSite).toBe(true);

    const diffSite = validateLocalUrl('http://127.0.0.1:5173/orders', 'http://localhost:5173');
    expect(diffSite.sameSite).toBe(false);

    expect(() => validateLocalUrl('http://169.254.169.254/latest', 'http://localhost:5173')).toThrow(
      /SSRF/,
    );
    expect(() => validateLocalUrl('https://evil.com/steal', 'http://localhost:5173')).toThrow(
      /SSRF/,
    );
    expect(() => validateLocalUrl('file:///etc/passwd', 'http://localhost:5173')).toThrow(
      /protocol/,
    );
  });

  it('blocks path traversal and symlink escapes in resolveInsideRoot', async () => {
    const root = await makeTempDir('dsh-root-');
    const outside = await makeTempDir('dsh-outside-');
    const secretFile = path.join(outside, 'secret.txt');
    await fs.writeFile(secretFile, 'top-secret', 'utf8');

    const insidePath = await resolveInsideRoot(root, 'a', 'b.txt');
    expect(insidePath).toBe(path.join(root, 'a', 'b.txt'));

    await expect(resolveInsideRoot(root, '..', 'outside.txt')).rejects.toThrow(SecurityError);

    const symlinkPath = path.join(root, 'escape-link');
    await fs.symlink(secretFile, symlinkPath);
    await expect(resolveInsideRoot(root, 'escape-link')).rejects.toThrow(SecurityError);
  });

  it('writes JSON atomically and creates default .pinsight/.gitignore', async () => {
    const root = await makeTempDir();
    await ensureArtifactsGitignore(root);
    const gi = await fs.readFile(path.join(root, '.pinsight', '.gitignore'), 'utf8');
    expect(gi).toContain('.runtime.json');
    expect(gi).toContain('pins.json');

    const jsonFile = path.join(root, '.pinsight', 'test.json');
    await atomicWriteJson(jsonFile, { hello: 'world' });
    expect(JSON.parse(await fs.readFile(jsonFile, 'utf8'))).toEqual({ hello: 'world' });
  });

  it('serializes concurrent file locks and recovers stale dead-PID locks', async () => {
    const root = await makeTempDir();
    const lockPath = path.join(root, 'test.lock');

    // Create a stale lock owned by a non-existent PID
    await fs.writeFile(lockPath, JSON.stringify({ pid: 999999, ts: Date.now() - 10000 }), 'utf8');

    const order: number[] = [];
    await Promise.all([
      withFileLock(lockPath, async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 30));
        order.push(2);
      }),
      withFileLock(lockPath, async () => {
        order.push(3);
        await new Promise((r) => setTimeout(r, 10));
        order.push(4);
      }),
    ]);

    // Either [1,2,3,4] or [3,4,1,2] — never interleaved!
    expect(order[0] === 1 ? order[1] === 2 : order[1] === 4).toBe(true);
  });

  it('guards runtime cleanup against PID/token race conditions', async () => {
    const root = await makeTempDir();
    const home = await makeTempDir('dsh-home-');
    const infoA: RuntimeInfo = {
      schemaVersion: 1,
      pid: process.pid,
      port: 4310,
      token: generateAuthToken(),
      workspaceRoot: root,
      viteOrigin: 'http://localhost:5173',
      canvasOrigin: 'http://localhost:4310',
      canvasUrl: 'http://localhost:4310/?token=a',
      startedAt: Date.now(),
    };
    const infoB: RuntimeInfo = { ...infoA, token: generateAuthToken(), port: 4311 };

    await writeRuntimeInfo(root, infoB);
    await upsertInstanceRegistry(infoB, home);

    // Old process A must NOT delete newer process B's runtime file or registry entry
    expect(await cleanupRuntimeInfo(root, infoA.pid, infoA.token)).toBe(false);
    expect(await removeInstanceRegistry(root, infoA.pid, infoA.token, home)).toBe(false);

    // Process B cleans up its own records cleanly
    expect(await cleanupRuntimeInfo(root, infoB.pid, infoB.token)).toBe(true);
    expect(await removeInstanceRegistry(root, infoB.pid, infoB.token, home)).toBe(true);
  });

  it('performs 4-level workspace discovery (explicit, upward, monorepo child, disambiguation)', async () => {
    const home = await makeTempDir('dsh-home-');
    const mono = await makeTempDir('dsh-mono-');
    const webApp = path.join(mono, 'apps', 'web');
    const adminApp = path.join(mono, 'apps', 'admin');
    const nestedDir = path.join(webApp, 'src', 'pages');
    await fs.mkdir(nestedDir, { recursive: true });
    await fs.mkdir(adminApp, { recursive: true });

    const makeInfo = (ws: string, port: number): RuntimeInfo => ({
      schemaVersion: 1,
      pid: process.pid,
      port,
      token: generateAuthToken(),
      workspaceRoot: ws,
      viteOrigin: 'http://localhost:5173',
      canvasOrigin: `http://localhost:${port}`,
      canvasUrl: `http://localhost:${port}/?token=t`,
      startedAt: Date.now(),
    });

    const webInfo = makeInfo(webApp, 4310);
    await writeRuntimeInfo(webApp, webInfo);
    await upsertInstanceRegistry(webInfo, home);

    const mockProbe = async (info: RuntimeInfo) => ({
      ok: true,
      pid: info.pid,
      workspaceRoot: info.workspaceRoot,
      isCanvasOnline: true,
    });

    // Level 2: Upward walk from nested subdir
    const upward = await discoverActiveInstance({
      cwd: nestedDir,
      overrideHome: home,
      probe: mockProbe,
    });
    expect(upward.status).toBe('found');
    if (upward.status === 'found') expect(upward.instance.workspaceRoot).toBe(webApp);

    // Level 3: Downward monorepo match from monorepo root
    const downward = await discoverActiveInstance({
      cwd: mono,
      overrideHome: home,
      probe: mockProbe,
    });
    expect(downward.status).toBe('found');
    if (downward.status === 'found') expect(downward.instance.workspaceRoot).toBe(webApp);

    // Level 3/4 Disambiguation when a 2nd active app exists
    const adminInfo = makeInfo(adminApp, 4311);
    await writeRuntimeInfo(adminApp, adminInfo);
    await upsertInstanceRegistry(adminInfo, home);

    const ambiguous = await discoverActiveInstance({
      cwd: mono,
      overrideHome: home,
      probe: mockProbe,
    });
    expect(ambiguous.status).toBe('ambiguous');
    if (ambiguous.status === 'ambiguous') {
      expect(ambiguous.candidates).toHaveLength(2);
    }

    // Level 1: Explicit workspace resolves disambiguation
    const explicit = await discoverActiveInstance({
      workspace: adminApp,
      overrideHome: home,
      probe: mockProbe,
    });
    expect(explicit.status).toBe('found');
    if (explicit.status === 'found') expect(explicit.instance.workspaceRoot).toBe(adminApp);

    expect(parseFileNodeId(makeFileNodeId('order', 'v1'))).toEqual({
      topic: 'order',
      variant: 'v1',
    });
  });

  it('disables Level 4 global fallback when allowGlobalFallback is false', async () => {
    const home = await makeTempDir('dsh-home-');
    const projectA = await makeTempDir('dsh-proj-a-');
    const projectB = await makeTempDir('dsh-proj-b-');

    const infoA: RuntimeInfo = {
      schemaVersion: 1,
      pid: process.pid,
      port: 4310,
      token: generateAuthToken(),
      workspaceRoot: projectA,
      viteOrigin: 'http://localhost:5173',
      canvasOrigin: 'http://localhost:4310',
      canvasUrl: 'http://localhost:4310/?token=t',
      startedAt: Date.now(),
    };
    await writeRuntimeInfo(projectA, infoA);
    await upsertInstanceRegistry(infoA, home);

    const mockProbe = async (info: RuntimeInfo) => ({
      ok: true,
      pid: info.pid,
      workspaceRoot: info.workspaceRoot,
      isCanvasOnline: true,
    });

    // Default allows Level 4 global single-instance fallback
    const fallbackFound = await discoverActiveInstance({
      cwd: projectB,
      overrideHome: home,
      probe: mockProbe,
    });
    expect(fallbackFound.status).toBe('found');

    // With allowGlobalFallback: false, unrelated projectB must NOT fall back to projectA
    const strictMiss = await discoverActiveInstance({
      cwd: projectB,
      overrideHome: home,
      allowGlobalFallback: false,
      probe: mockProbe,
    });
    expect(strictMiss.status).toBe('not_found');
  });

  it('validates DispatchRequestSchema, dsh_dispatched events, and builds trusted dispatch templates', () => {
    const validPins = DispatchRequestSchema.safeParse({
      requestId: 'req_12345678',
      kind: 'pins',
      pinIds: ['pin_a', 'pin_b'],
      nodeId: 'url:1234',
      prompt: 'ignored arbitrary text',
    });
    expect(validPins.success).toBe(true);
    if (validPins.success) {
      expect('prompt' in validPins.data).toBe(false);
    }

    const badPins = DispatchRequestSchema.safeParse({
      requestId: 'req_12345678',
      kind: 'pins',
      pinIds: [],
    });
    expect(badPins.success).toBe(false);

    const validPromote = DispatchRequestSchema.safeParse({
      requestId: 'req_promote_1',
      kind: 'promote',
      nodeId: 'file:order/v1',
    });
    expect(validPromote.success).toBe(true);

    const badPromote = DispatchRequestSchema.safeParse({
      requestId: 'short',
      kind: 'promote',
      nodeId: 'file:order/v1',
    });
    expect(badPromote.success).toBe(false);

    const parsedEvent = ArtifactEventSchema.safeParse({
      ts: Date.now(),
      type: 'dsh_dispatched',
      kind: 'promote',
      pinIds: ['pin_1'],
      nodeId: 'file:order/v1',
      sessionId: 'sess_1',
      latencyMs: 120,
    });
    expect(parsedEvent.success).toBe(true);

    const pinsInstruction = buildPinsDispatchInstruction({
      pinIds: ['pin_1', 'pin_2'],
      nodeId: 'file:order/v1',
    });
    expect(pinsInstruction).toContain('`pin_1`');
    expect(pinsInstruction).toContain('`pin_2`');
    expect(pinsInstruction).toContain('pinsight_get_pins');
    expect(pinsInstruction).toContain('pinsight_mark_pins_fixed');

    const promoteInstruction = buildPromoteDispatchInstruction({
      nodeId: 'file:order/v1',
      entryPath: '.pinsight/order/v1/index.tsx',
      title: 'Order Split\nInjected',
      openPinCount: 2,
    });
    expect(promoteInstruction).toContain('pinsight_get_overview');
    expect(promoteInstruction).toContain('pinsight_get_pins');
    expect(promoteInstruction).toContain('「Order Split Injected」');
    for (const req of PROMOTE_REQUIREMENTS) {
      expect(promoteInstruction).toContain(req);
    }
  });
});
