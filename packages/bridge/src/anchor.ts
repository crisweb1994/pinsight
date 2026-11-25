import type { PinAnchor } from '@pinsight/shared/browser';

const VARIANT_PREFIX_RE = /^(?:[a-z0-9-]+(?:\[[^\]]+\])?:)+/i;

const TW_PREFIX_RE =
  /^(?:(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|space|w|h|min|max|size|col|row|gap|justify|items|self|place|text|font|leading|tracking|bg|from|via|to|border|divide|rounded|shadow|ring|outline|opacity|z|top|right|bottom|left|inset|start|end|overflow|overscroll|cursor|select|pointer-events|transition|duration|ease|delay|animate|scale|rotate|translate|skew|origin|aspect|basis|shrink|grow|fill|stroke|whitespace|break|line-clamp|backdrop|blur|brightness|contrast|grayscale|saturate|drop-shadow|mix-blend|bg-blend|grid-cols|grid-rows|auto-cols|auto-rows|flex|inline|object|float|clear|decoration|underline-offset|indent|align|scroll|snap|touch|will-change|accent|caret|appearance|resize)-|order-(?:first|last|none|\d+|\[[^\]]+\])$|content-(?:normal|center|start|end|between|around|evenly|baseline|stretch|none|\[[^\]]+\])$|box-(?:border|content|decoration-clone|decoration-slice)$|table-(?:auto|fixed|caption|cell|column|column-group|footer-group|header-group|row-group|row)$|list-(?:none|disc|decimal|inside|outside|image-none|\[[^\]]+\])$)/;

const TW_EXACT_RE =
  /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|table|contents|flow-root|hidden|visible|invisible|collapse|static|fixed|absolute|relative|sticky|container|truncate|sr-only|not-sr-only|border|rounded|shadow|ring|outline|transition|grow|shrink|italic|not-italic|underline|overline|line-through|no-underline|uppercase|lowercase|capitalize|normal-case|antialiased|subpixel-antialiased|isolate|isolation-auto|group|peer)$/;

const UNSTABLE_ID_RE = /^(?::r[0-9a-z]+:|headlessui-.+-\d+|radix-:r.+|[a-f0-9-]{16,})$/i;
const CSS_MODULE_HASH_RE = /^[a-z0-9]+_[a-zA-Z0-9]{5,}$/;

export function isTailwindUtility(cls: string): boolean {
  const stripped = cls
    .replace(VARIANT_PREFIX_RE, '')
    .replace(/^[!-]+/, '')
    .replace(/!$/, '');
  if (!stripped) return true;
  if (stripped.startsWith('[') && stripped.endsWith(']')) return true;
  return TW_EXACT_RE.test(stripped) || TW_PREFIX_RE.test(stripped);
}

function escapeCssIdent(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function isUniqueSelector(selector: string, root: ParentNode = document): boolean {
  try {
    return root.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function getNthOfType(el: Element): { index: number; total: number } {
  const parent = el.parentElement;
  if (!parent) return { index: 1, total: 1 };
  const tag = el.tagName;
  let index = 0;
  let total = 0;
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.tagName === tag) {
      total++;
      if (child === el) index = total;
    }
  }
  return { index: index || 1, total: total || 1 };
}

export function snapInteractiveTarget(el: Element): Element {
  const isSvgChild =
    el.namespaceURI === 'http://www.w3.org/2000/svg' && el.tagName.toLowerCase() !== 'svg';
  if (!isSvgChild) return el;

  const svg = el.closest('svg');
  const interactive = (svg ?? el).closest('button, a, [role="button"]');
  return interactive ?? svg ?? el;
}

export function buildSemanticSelector(target: Element): string {
  const segments: string[] = [];
  let cur: Element | null = target;
  let depth = 0;

  while (cur && cur !== document.body && cur !== document.documentElement && depth < 6) {
    const tag = cur.tagName.toLowerCase();

    for (const attr of ['data-testid', 'data-cy', 'data-slot']) {
      const val = cur.getAttribute(attr);
      if (val) {
        const candidate = [`${tag}[${attr}="${escapeCssIdent(val)}"]`, ...segments].join(' > ');
        if (isUniqueSelector(candidate)) return candidate;
      }
    }

    if (cur.id && !UNSTABLE_ID_RE.test(cur.id)) {
      const candidate = [`#${escapeCssIdent(cur.id)}`, ...segments].join(' > ');
      if (isUniqueSelector(candidate)) return candidate;
    }

    const semanticClasses = Array.from(cur.classList)
      .filter((c) => c.length > 1 && !isTailwindUtility(c) && !CSS_MODULE_HASH_RE.test(c))
      .slice(0, 2)
      .map((c) => `.${escapeCssIdent(c)}`)
      .join('');

    const nth = getNthOfType(cur);
    const step = `${tag}${semanticClasses}${nth.total > 1 ? `:nth-of-type(${nth.index})` : ''}`;
    segments.unshift(step);

    const candidate = segments.join(' > ');
    if (isUniqueSelector(candidate)) return candidate;

    cur = cur.parentElement;
    depth++;
  }

  return segments.join(' > ') || target.tagName.toLowerCase();
}

export interface TextSignature {
  tag: string;
  ownText: string;
  ariaLabel: string;
  role: string;
  landmark: string;
  sameTextIndex: number;
}

function normalizeText(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function getAriaLabel(el: Element): string {
  for (const attr of ['aria-label', 'placeholder', 'alt', 'title', 'name']) {
    const val = el.getAttribute(attr);
    if (val && val.trim()) return val.trim().slice(0, 60);
  }
  return '';
}

function getLandmark(el: Element): string {
  const landmarkEl = el.closest('dialog, table, form, nav, header, main, section');
  if (!landmarkEl) return '';
  const heading = landmarkEl.querySelector('h1, h2, h3, h4, caption, legend');
  const headingText = normalizeText(heading?.textContent);
  return `${landmarkEl.tagName.toLowerCase()}:${headingText}`;
}

export function buildTextSignature(el: Element): TextSignature {
  const tag = el.tagName.toLowerCase();
  const ownText = normalizeText(el.textContent);
  const ariaLabel = getAriaLabel(el);
  const role = el.getAttribute('role') ?? el.getAttribute('type') ?? '';
  const landmark = getLandmark(el);

  let sameTextIndex = 0;
  if (ownText || ariaLabel) {
    const peers = Array.from(document.querySelectorAll(tag));
    let count = 0;
    for (const peer of peers) {
      if (peer === el) {
        sameTextIndex = count;
        break;
      }
      if (
        (ownText && normalizeText(peer.textContent) === ownText) ||
        (!ownText && ariaLabel && getAriaLabel(peer) === ariaLabel)
      ) {
        count++;
      }
    }
  }

  return { tag, ownText, ariaLabel, role, landmark, sameTextIndex };
}

export function resolvePinElement(anchor: Pick<PinAnchor, 'cssSelector' | 'textSignature'>): Element | null {
  let sig: TextSignature | null = null;
  if (anchor.textSignature) {
    try {
      sig = JSON.parse(anchor.textSignature) as TextSignature;
    } catch {
      sig = null;
    }
  }

  // L1: CSS Selector
  try {
    const matches = document.querySelectorAll(anchor.cssSelector);
    if (matches.length === 1) {
      const candidate = matches[0];
      if (!sig || !sig.ownText) return candidate;
      const candText = normalizeText(candidate.textContent);
      // Accept if texts overlap or are identical or candidate has no contradictory unrelated text
      if (
        !candText ||
        candText === sig.ownText ||
        candText.includes(sig.ownText) ||
        sig.ownText.includes(candText)
      ) {
        return candidate;
      }
    }
  } catch {
    // fallback to L2
  }

  // L2: Text / ARIA fingerprint scoring (v1.1: non-empty guards & balanced weights)
  if (!sig || !sig.tag) return null;
  const candidates = Array.from(document.querySelectorAll(sig.tag));
  if (candidates.length === 0) return null;

  let bestEl: Element | null = null;
  let bestScore = 0;

  // Pre-calculate sameTextIndex map for candidates
  const textCounters = new Map<string, number>();

  for (const el of candidates) {
    const candText = normalizeText(el.textContent);
    const candAria = getAriaLabel(el);
    const candLandmark = getLandmark(el);
    const key = candText || candAria;
    const idx = key ? (textCounters.get(key) ?? 0) : -1;
    if (key) textCounters.set(key, idx + 1);

    let score = 0;
    let identityMatched = false;

    if (sig.ariaLabel && candAria && candAria === sig.ariaLabel) {
      score += 45;
      identityMatched = true;
    }

    if (sig.ownText && candText) {
      if (candText === sig.ownText) {
        score += 45;
        identityMatched = true;
      } else if (candText.includes(sig.ownText) || sig.ownText.includes(candText)) {
        score += 25;
        identityMatched = true;
      }
    }

    if (sig.landmark && candLandmark && candLandmark === sig.landmark) {
      score += 15;
    }

    if (identityMatched && idx === sig.sameTextIndex) {
      score += 15;
    }

    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }

  return bestScore >= 50 ? bestEl : null;
}

function sanitizeClone(node: Element, depth: number): Element {
  const clone = node.cloneNode(false) as Element;

  const cls = clone.getAttribute('class');
  if (cls) {
    const classes = cls.trim().split(/\s+/);
    if (classes.length > 16) {
      clone.setAttribute('class', `${classes.slice(0, 16).join(' ')} ...`);
    }
  }

  const src = clone.getAttribute('src');
  if (src && src.startsWith('data:')) {
    clone.setAttribute('src', '[data-url]');
  }

  if (node.tagName.toLowerCase() === 'svg') {
    clone.appendChild(document.createComment(' svg '));
    return clone;
  }

  if (depth >= 2) {
    const text = normalizeText(node.textContent);
    if (text) clone.textContent = text;
    return clone;
  }

  let childElements = 0;
  let omitted = 0;
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.textContent?.trim();
      if (text) clone.appendChild(document.createTextNode(text.slice(0, 80)));
    } else if (child.nodeType === 1) {
      if (childElements < 5) {
        clone.appendChild(sanitizeClone(child as Element, depth + 1));
        childElements++;
      } else {
        omitted++;
      }
    }
  }
  if (omitted > 0) {
    clone.appendChild(document.createComment(` +${omitted} children `));
  }
  return clone;
}

export function compactOuterHtml(target: Element): string {
  const sanitized = sanitizeClone(target, 0);
  const parent = target.parentElement;
  let parentComment = '';
  if (parent && parent !== document.body && parent !== document.documentElement) {
    const tag = parent.tagName.toLowerCase();
    const cls = parent.getAttribute('class');
    const id = parent.id ? ` id="${parent.id}"` : '';
    const clsAttr = cls ? ` class="${cls.trim().split(/\s+/).slice(0, 8).join(' ')}"` : '';
    parentComment = `<!-- parent: <${tag}${id}${clsAttr}> -->\n`;
  }
  const html = `${parentComment}${sanitized.outerHTML}`;
  return html.length > 1200 ? `${html.slice(0, 1197)}...` : html;
}

export function buildPinAnchor(target: Element, clientX: number, clientY: number): PinAnchor {
  const rect = target.getBoundingClientRect();
  const relX = rect.width > 0 ? Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) : 0.5;
  const relY = rect.height > 0 ? Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)) : 0.5;
  const sig = buildTextSignature(target);

  return {
    cssSelector: buildSemanticSelector(target),
    textSignature: JSON.stringify(sig),
    relX: Number(relX.toFixed(4)),
    relY: Number(relY.toFixed(4)),
    viewport: {
      width: window.innerWidth || 1280,
      height: window.innerHeight || 800,
    },
    outerHtmlSnippet: compactOuterHtml(target),
  };
}
