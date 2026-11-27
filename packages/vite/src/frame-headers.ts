import type http from 'node:http';

export function getDefaultDevFrameAncestors(canvasOrigin: string): string[] {
  const base = ['http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*'];
  if (canvasOrigin.toLowerCase().startsWith('https://')) {
    return [...base, 'https://localhost:*', 'https://127.0.0.1:*', 'https://[::1]:*'];
  }
  return base;
}

export function relaxFrameAncestorsCsp(
  cspValue: string,
  canvasOrigin: string,
  extraAncestors: readonly string[] = [],
): string {
  const directives = cspValue
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean);
  let modified = false;
  const updated = directives.map((trimmed) => {
    if (!/^frame-ancestors\b/i.test(trimmed)) return trimmed;
    modified = true;
    const tokens = trimmed.split(/\s+/);
    const rest = tokens.slice(1).filter((t) => t.toLowerCase() !== "'none'");
    if (!rest.includes("'self'")) rest.unshift("'self'");
    if (!rest.includes(canvasOrigin)) rest.push(canvasOrigin);
    for (const raw of extraAncestors) {
      const ancestor = raw.trim();
      if (ancestor && !rest.includes(ancestor)) {
        rest.push(ancestor);
      }
    }
    return `frame-ancestors ${rest.join(' ')}`;
  });
  return modified ? updated.join('; ') : cspValue;
}

export function installFrameHeadersMiddleware(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  getCanvasOrigin: () => string,
  next: () => void,
  getExtraAncestors?: () => readonly string[],
): void {
  const originalWriteHead = res.writeHead.bind(res);

  const patchedWriteHead = function (
    statusCode: number,
    statusMessageOrHeaders?: string | http.OutgoingHttpHeaders | http.OutgoingHttpHeader[],
    maybeHeaders?: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[],
  ) {
    const canvasOrigin = getCanvasOrigin();
    const extraAncestors = canvasOrigin
      ? [...getDefaultDevFrameAncestors(canvasOrigin), ...(getExtraAncestors?.() ?? [])]
      : [];

    // Remove X-Frame-Options already set via res.setHeader
    for (const name of res.getHeaderNames()) {
      if (name.toLowerCase() === 'x-frame-options') {
        res.removeHeader(name);
      } else if (name.toLowerCase() === 'content-security-policy' && canvasOrigin) {
        const val = res.getHeader(name);
        if (typeof val === 'string') {
          res.setHeader(name, relaxFrameAncestorsCsp(val, canvasOrigin, extraAncestors));
        } else if (Array.isArray(val)) {
          res.setHeader(
            name,
            val.map((v) => relaxFrameAncestorsCsp(String(v), canvasOrigin, extraAncestors)),
          );
        }
      }
    }

    const sanitizeHeadersArg = (
      arg: http.OutgoingHttpHeaders | http.OutgoingHttpHeader[] | undefined,
    ) => {
      if (!arg) return arg;
      if (Array.isArray(arg)) {
        // Node 20+ supports flat [k, v, k, v] string arrays
        const out: string[] = [];
        for (let i = 0; i < arg.length; i += 2) {
          const key = String(arg[i]);
          const val = String(arg[i + 1] ?? '');
          if (key.toLowerCase() === 'x-frame-options') continue;
          if (key.toLowerCase() === 'content-security-policy' && canvasOrigin) {
            out.push(key, relaxFrameAncestorsCsp(val, canvasOrigin, extraAncestors));
          } else {
            out.push(key, val);
          }
        }
        return out as unknown as http.OutgoingHttpHeader[];
      }

      const cleaned: http.OutgoingHttpHeaders = {};
      for (const [key, val] of Object.entries(arg)) {
        if (key.toLowerCase() === 'x-frame-options') continue;
        if (key.toLowerCase() === 'content-security-policy' && canvasOrigin && val !== undefined) {
          cleaned[key] = Array.isArray(val)
            ? val.map((v) => relaxFrameAncestorsCsp(String(v), canvasOrigin, extraAncestors))
            : relaxFrameAncestorsCsp(String(val), canvasOrigin, extraAncestors);
        } else {
          cleaned[key] = val;
        }
      }
      return cleaned;
    };

    if (typeof statusMessageOrHeaders === 'string') {
      const sanitized = sanitizeHeadersArg(maybeHeaders);
      return sanitized !== undefined
        ? originalWriteHead(statusCode, statusMessageOrHeaders, sanitized)
        : originalWriteHead(statusCode, statusMessageOrHeaders);
    }

    const sanitized = sanitizeHeadersArg(statusMessageOrHeaders);
    return sanitized !== undefined
      ? originalWriteHead(statusCode, sanitized)
      : originalWriteHead(statusCode);
  };

  res.writeHead = patchedWriteHead as typeof res.writeHead;
  void req;
  next();
}
