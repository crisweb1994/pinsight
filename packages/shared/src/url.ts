export function normalizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const pathname =
      parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
        ? parsed.pathname.slice(0, -1)
        : parsed.pathname;

    const sortedParams = new URLSearchParams(
      Array.from(parsed.searchParams.entries()).sort(([aKey, aVal], [bKey, bVal]) =>
        aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey),
      ),
    );
    const search = sortedParams.toString();
    const hash = parsed.hash.startsWith('#/') ? parsed.hash : '';
    return `${parsed.origin}${pathname}${search ? `?${search}` : ''}${hash}`;
  } catch {
    return rawUrl.trim();
  }
}

export function makeFileNodeId(topic: string, variant: string): string {
  return `file:${topic}/${variant}`;
}

export function parseFileNodeId(nodeId: string): { topic: string; variant: string } | null {
  const match = /^file:([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)$/.exec(nodeId);
  if (!match) return null;
  return { topic: match[1], variant: match[2] };
}

export function isSameSite(originA: string, originB: string): boolean {
  try {
    const a = new URL(originA);
    const b = new URL(originB);
    return a.protocol === b.protocol && a.hostname.toLowerCase() === b.hostname.toLowerCase();
  } catch {
    return false;
  }
}

export function validateLocalUrl(
  input: string,
  viteOrigin: string,
): { url: string; sameSite: boolean } {
  let targetUrl: URL;
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('URL cannot be empty');
  }
  if (trimmed.startsWith('/')) {
    targetUrl = new URL(trimmed, viteOrigin);
  } else {
    targetUrl = new URL(trimmed);
  }

  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${targetUrl.protocol}`);
  }

  const viteHostname = new URL(viteOrigin).hostname.toLowerCase();
  const host = targetUrl.hostname.toLowerCase();
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]', viteHostname]);
  if (!allowedHosts.has(host)) {
    throw new Error(`URL host "${host}" is not allowed (SSRF protection)`);
  }

  return {
    url: targetUrl.toString(),
    sameSite: isSameSite(targetUrl.origin, viteOrigin),
  };
}
