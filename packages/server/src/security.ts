import crypto from 'node:crypto';
import type http from 'node:http';

export function buildAllowedHosts(port: number, viteHostname: string): Set<string> {
  const hosts = new Set<string>([
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    `${viteHostname.toLowerCase()}:${port}`,
  ]);
  return hosts;
}

export function isHostAllowed(hostHeader: string | undefined, allowedHosts: Set<string>): boolean {
  if (!hostHeader) return false;
  return allowedHosts.has(hostHeader.trim().toLowerCase());
}

export function isOriginAllowedForApi(
  originHeader: string | undefined,
  canvasOrigin: string,
): boolean {
  // No Origin header -> CLI / Vite server-to-server request (still requires Bearer token)
  if (!originHeader) return true;
  return originHeader.trim().toLowerCase() === canvasOrigin.toLowerCase();
}

export function isOriginAllowedForWs(
  originHeader: string | undefined,
  canvasOrigin: string,
): boolean {
  if (!originHeader) return false;
  return originHeader.trim().toLowerCase() === canvasOrigin.toLowerCase();
}

export function isOriginStrictCanvas(
  originHeader: string | undefined,
  canvasOrigin: string,
): boolean {
  if (!originHeader) return false;
  return originHeader.trim().toLowerCase() === canvasOrigin.toLowerCase();
}

export function isOriginAbsent(originHeader: string | undefined): boolean {
  return originHeader === undefined;
}

export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyBearerHeader(
  authHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (!authHeader) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return false;
  return timingSafeTokenEqual(match[1].trim(), expectedToken);
}

export function verifyWsSubprotocols(
  protocolHeader: string | string[] | undefined,
  expectedToken: string,
): boolean {
  if (!protocolHeader) return false;
  const raw = Array.isArray(protocolHeader) ? protocolHeader.join(',') : protocolHeader;
  const protocols = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (!protocols.includes('pinsight-v1')) return false;
  const tokenProto = protocols.find((p) => p.startsWith('token.'));
  if (!tokenProto) return false;
  const provided = tokenProto.slice('token.'.length);
  return timingSafeTokenEqual(provided, expectedToken);
}

export function getSameSiteRedirectUrl(
  req: http.IncomingMessage,
  canvasOrigin: string,
): string | null {
  const hostHeader = req.headers.host;
  if (!hostHeader) return null;
  const expectedHost = new URL(canvasOrigin).host.toLowerCase();
  if (hostHeader.trim().toLowerCase() === expectedHost) return null;
  const urlPath = req.url ?? '/';
  return `${canvasOrigin}${urlPath}`;
}
