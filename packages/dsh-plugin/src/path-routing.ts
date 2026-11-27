import fs from 'node:fs/promises';
import path from 'node:path';
import type { HarnessSessionSummary } from '@pinsight/shared';

export type PathRelation = 'exact' | 'descendant' | 'ancestor';

/**
 * Canonicalize a filesystem path using fs.realpath when it exists, falling back
 * to path.resolve (handles macOS /tmp -> /private/tmp symlinks consistently).
 */
export async function canonicalizePath(targetPath: string): Promise<string> {
  const resolved = path.resolve(targetPath);
  try {
    return await fs.realpath(resolved);
  } catch {
    return resolved;
  }
}

/**
 * Strict directory containment check (never matches sibling directories by
 * common prefix such as /Users/dev/a vs /Users/dev/b).
 */
export function isPathContained(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Determine whether sessionCwd and workspaceRoot have an exact or parent/child
 * directory relationship. Both inputs should be canonicalized first.
 */
export function matchPathRelation(
  sessionCwd: string,
  workspaceRoot: string,
): PathRelation | null {
  if (sessionCwd === workspaceRoot) return 'exact';
  if (isPathContained(sessionCwd, workspaceRoot)) return 'descendant';
  if (isPathContained(workspaceRoot, sessionCwd)) return 'ancestor';
  return null;
}

function relationRank(relation: PathRelation): number {
  switch (relation) {
    case 'exact':
      return 3;
    case 'descendant':
      return 2;
    case 'ancestor':
      return 1;
  }
}

function pathDepth(p: string): number {
  return p.split(path.sep).filter(Boolean).length;
}

/**
 * Filter and rank candidate sessions for a specific workspaceRoot using strict
 * realpath directory containment.
 *
 * Priority:
 * 1. Exact path match
 * 2. session.cwd inside workspaceRoot (most specific / deepest path first)
 * 3. workspaceRoot inside session.cwd (monorepo root, closest / deepest ancestor first)
 * 4. Tie-breaker: highest lastActiveAt
 */
export async function rankSessionsForWorkspace(
  sessions: readonly HarnessSessionSummary[],
  workspaceRoot: string,
): Promise<HarnessSessionSummary[]> {
  const canonWorkspace = await canonicalizePath(workspaceRoot);
  const matched: Array<{
    session: HarnessSessionSummary;
    rank: number;
    depth: number;
  }> = [];

  for (const session of sessions) {
    if (!session.cwd) continue;
    const canonSession = await canonicalizePath(session.cwd);
    const rel = matchPathRelation(canonSession, canonWorkspace);
    if (!rel) continue;
    matched.push({
      session,
      rank: relationRank(rel),
      depth: pathDepth(canonSession),
    });
  }

  matched.sort((a, b) => {
    if (b.rank !== a.rank) return b.rank - a.rank;
    if (b.depth !== a.depth) return b.depth - a.depth;
    return b.session.lastActiveAt - a.session.lastActiveAt;
  });

  return matched.map((m) => m.session);
}

export async function selectBestSessionForWorkspace(
  sessions: readonly HarnessSessionSummary[],
  workspaceRoot: string,
): Promise<HarnessSessionSummary | null> {
  const ranked = await rankSessionsForWorkspace(sessions, workspaceRoot);
  return ranked[0] ?? null;
}
