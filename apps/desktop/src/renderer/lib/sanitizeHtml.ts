import DOMPurify, {
  type Config as DOMPurifyConfig,
  type DOMPurify as DOMPurifyInstance,
} from 'dompurify';
import { foldQuotedHtmlInDom } from './cleanEmailBody.js';

export interface DeceptiveLinkInfo {
  text: string;
  href: string;
}

export interface SanitizedEmailResult {
  html: string;
  blockedRemoteImages: number;
  deceptiveLinks: DeceptiveLinkInfo[];
  headStyles?: string[];
  isRichHtml?: boolean;
  bodyBackground?: string | null;
  hasQuotedHtml?: boolean;
}

export interface ReaderSrcDocOptions {
  headStyles?: string[];
  isRichHtml?: boolean;
  bodyBackground?: string | null;
}

export interface SanitizeEmailOptions {
  allowRemoteImages: boolean;
  cidMap: Record<string, string>;
  hideQuoted?: boolean;
}

export interface PurifyLike {
  isSupported?: boolean;
  sanitize(source: string, config?: DOMPurifyConfig): string | HTMLElement | DocumentFragment;
}

const FORBIDDEN_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'form',
  'input',
  'button',
  'base',
  'meta',
  'link',
  'applet',
  'frame',
  'frameset',
];

const FORBIDDEN_ATTRS = ['srcdoc', 'formaction', 'action', 'xlink:href'];

const ALLOWED_URI_REGEXP =
  /^(?:(?:https?|mailto|tel|cid):|data:image\/(?:png|jpe?g|gif|webp|bmp|ico|avif);base64,|#)/i;

const NON_DOMAIN_FILE_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'bmp',
  'ico',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'txt',
  'csv',
  'rtf',
  'zip',
  'tar',
  'gz',
  'rar',
  '7z',
  'mp3',
  'mp4',
  'mov',
  'avi',
  'wav',
  'html',
  'htm',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'json',
  'xml',
  'css',
  'exe',
  'dmg',
  'pkg',
  'eml',
  'ics',
  'md',
]);

const REMOTE_URL_PREFIX_RE = /^\s*(?:https?:)?\/\//i;
const CSS_REMOTE_URL_RE =
  /url\(\s*(?:"\s*(?:https?:)?\/\/[^"]*"|'\s*(?:https?:)?\/\/[^']*'|(?:https?:)?\/\/[^)\s]+)\s*\)/gi;
const CSS_IMPORT_RE = /@import\b[^;]*;?/gi;
const CSS_DANGEROUS_RE = /(?:expression\s*\(|javascript\s*:|vbscript\s*:)/gi;

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function stripControlAndWhitespace(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    if (input.charCodeAt(i) > 0x20) {
      out += input[i];
    }
  }
  return out;
}

function isDangerousUri(value: string): boolean {
  const decoded = stripControlAndWhitespace(decodeHtmlEntities(value));
  if (/^(?:javascript|vbscript):/i.test(decoded)) {
    return true;
  }
  if (/^data:/i.test(decoded)) {
    return !/^data:image\/(?:png|jpe?g|gif|webp|bmp|ico|avif);base64,/i.test(decoded);
  }
  return false;
}

function extractHostnameFromText(rawText: string): string | null {
  const text = rawText.trim().replace(/^[\s([<'"`]+|[\s)\]>,;:'"`]+$/g, '');
  if (!text) {
    return null;
  }

  // Case 1: explicit scheme anywhere in visible text (e.g. "https://paypal.com/login")
  const explicitUrlMatch = text.match(/https?:\/\/[^\s<>"')]+/i);
  if (explicitUrlMatch) {
    try {
      const parsed = new URL(explicitUrlMatch[0]);
      if (parsed.hostname) {
        return normalizeHostname(parsed.hostname);
      }
    } catch {
      // Fall through to bare hostname check.
    }
  }

  // Ignore email addresses or multi-word prose.
  if (text.includes('@') || /\s/.test(text)) {
    return null;
  }

  // Case 2: bare domain/URL like "paypal.com/verify" or "www.paypal.com"
  const cleaned = text.replace(/\.+$/, '');
  const bareDomainMatch = cleaned.match(
    /^((?:www\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.([a-z]{2,}))(?::\d+)?(?:([/?#])[^\s]*)?$/i,
  );
  if (!bareDomainMatch) {
    return null;
  }

  const hostPart = bareDomainMatch[1];
  const tld = bareDomainMatch[2].toLowerCase();
  const hasPathOrQuery = Boolean(bareDomainMatch[3]);
  const hasWww = /^www\./i.test(hostPart);
  const labelCount = hostPart.split('.').length;

  // Avoid false positives on simple filenames such as "report.pdf" or "photo.png".
  if (!hasWww && !hasPathOrQuery && labelCount === 2 && NON_DOMAIN_FILE_EXTENSIONS.has(tld)) {
    return null;
  }

  return normalizeHostname(hostPart);
}

/**
 * Returns true when visible link text looks like a URL or hostname whose
 * normalized hostname differs from the link target's hostname.
 */
export function isDeceptiveLink(text: string, href: string): boolean {
  const trimmedHref = href.trim();
  if (!trimmedHref) {
    return false;
  }

  let hrefHost: string;
  try {
    const parsed = new URL(trimmedHref);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (!parsed.hostname) {
      return false;
    }
    hrefHost = normalizeHostname(parsed.hostname);
  } catch {
    return false;
  }

  const textHost = extractHostnameFromText(text);
  if (!textHost) {
    return false;
  }

  return textHost !== hrefHost;
}

function lookupCid(cidMap: Record<string, string>, rawCid: string): string | null {
  const stripped = rawCid.trim().replace(/^cid:/i, '').replace(/^<|>$/g, '');
  if (!stripped) {
    return null;
  }

  if (cidMap[stripped]) {
    return cidMap[stripped];
  }
  if (cidMap[`<${stripped}>`]) {
    return cidMap[`<${stripped}>`];
  }

  const lower = stripped.toLowerCase();
  for (const [key, value] of Object.entries(cidMap)) {
    const normalizedKey = key.trim().replace(/^cid:/i, '').replace(/^<|>$/g, '').toLowerCase();
    if (normalizedKey === lower) {
      return value;
    }
  }
  return null;
}

/**
 * Rewrites `cid:...` references in HTML attributes using the provided `cidMap`.
 */
export function rewriteCidUrls(html: string, cidMap: Record<string, string>): string {
  if (!html || !/cid:/i.test(html)) {
    return html;
  }

  return html.replace(
    /(\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (fullMatch, prefix: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      if (!/^\s*cid:/i.test(value)) {
        return fullMatch;
      }
      const resolved = lookupCid(cidMap, value);
      if (!resolved) {
        return fullMatch;
      }
      return `${prefix}"${escapeHtml(resolved)}"`;
    },
  );
}

const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(\s*[0-9.,%\s/]+\)|[a-z]{3,20})$/i;

function isTrackingPixelAttrs(attrs: string): boolean {
  const widthMatch = attrs.match(/\bwidth\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
  const heightMatch = attrs.match(/\bheight\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
  const width = widthMatch ? Number(widthMatch[1] ?? widthMatch[2] ?? widthMatch[3]) : null;
  const height = heightMatch ? Number(heightMatch[1] ?? heightMatch[2] ?? heightMatch[3]) : null;
  if ((width !== null && width <= 3) || (height !== null && height <= 3)) {
    return true;
  }
  if (/\bstyle\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attrs)) {
    return true;
  }
  return false;
}

function isTrackingPixelElement(el: Element): boolean {
  const widthAttr = el.getAttribute('width');
  const heightAttr = el.getAttribute('height');
  const width =
    widthAttr !== null && /^\d+$/.test(widthAttr.trim()) ? Number(widthAttr.trim()) : null;
  const height =
    heightAttr !== null && /^\d+$/.test(heightAttr.trim()) ? Number(heightAttr.trim()) : null;
  if ((width !== null && width <= 3) || (height !== null && height <= 3)) {
    return true;
  }
  const style = el.getAttribute('style') ?? '';
  return /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style);
}

/**
 * Extracts and sanitizes `<style>` blocks from `<head>` (or before `<body>`),
 * which DOMPurify's `FORCE_BODY` / `RETURN_DOM` mode would otherwise discard.
 */
export function extractHeadStyles(
  rawHtml: string,
  allowRemoteImages: boolean,
): { styles: string[]; blockedRemoteImages: number } {
  if (!rawHtml || !/<style\b/i.test(rawHtml)) {
    return { styles: [], blockedRemoteImages: 0 };
  }
  const withoutComments = rawHtml.replace(/<!--[\s\S]*?-->/g, '');
  let headRegion = '';
  const headMatch = withoutComments.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  if (headMatch) {
    headRegion = headMatch[1] ?? '';
  } else {
    const bodyIdx = withoutComments.search(/<body\b/i);
    if (bodyIdx > 0) {
      headRegion = withoutComments.slice(0, bodyIdx);
    }
  }
  if (!headRegion) {
    return { styles: [], blockedRemoteImages: 0 };
  }

  const styles: string[] = [];
  let blockedRemoteImages = 0;
  for (const match of headRegion.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const rawCss = match[1] ?? '';
    if (!rawCss.trim()) continue;
    const { css, blocked } = sanitizeStyleString(rawCss, allowRemoteImages);
    blockedRemoteImages += blocked;
    const safeCss = css.replace(/<\/style/gi, '<\\/style').trim();
    if (safeCss) {
      styles.push(safeCss);
    }
  }
  return { styles, blockedRemoteImages };
}

function extractBodyBackground(rawHtml: string): string | null {
  const bodyTagMatch = rawHtml.match(/<body\b([^>]*)>/i);
  if (!bodyTagMatch) return null;
  const attrs = bodyTagMatch[1] ?? '';
  const styleMatch = attrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const styleVal = styleMatch?.[1] ?? styleMatch?.[2] ?? '';
  const bgStyleMatch = styleVal.match(/\bbackground(?:-color)?\s*:\s*([^;]+)/i);
  if (bgStyleMatch?.[1]) {
    const candidate = bgStyleMatch[1].trim().split(/\s+/)[0] ?? '';
    if (SAFE_CSS_COLOR_RE.test(candidate)) {
      return candidate;
    }
  }
  const bgcolorMatch = attrs.match(/\bbgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const bgcolor = (bgcolorMatch?.[1] ?? bgcolorMatch?.[2] ?? bgcolorMatch?.[3] ?? '').trim();
  if (bgcolor && SAFE_CSS_COLOR_RE.test(bgcolor)) {
    return bgcolor;
  }
  return null;
}

function detectRichHtmlEmail(
  html: string,
  headStyles: string[],
  bodyBackground: string | null,
): boolean {
  if (headStyles.length > 0 || bodyBackground !== null) {
    return true;
  }
  if (/<(?:table|style|font)\b/i.test(html)) {
    return true;
  }
  // Any email specifying explicit text/background colors assumes a light paper canvas;
  // rendering it over dark mode breaks contrast (e.g. black text on dark gray).
  if (/\b(?:bgcolor\s*=|background(?:-color)?\s*:|color\s*[:=])/i.test(html)) {
    return true;
  }
  const imgMatches = html.match(/<img\b/gi);
  return Boolean(imgMatches && imgMatches.length >= 2);
}

function sanitizeStyleString(
  css: string,
  allowRemoteImages: boolean,
): { css: string; blocked: number } {
  let blocked = 0;
  let next = css.replace(CSS_IMPORT_RE, '').replace(CSS_DANGEROUS_RE, 'invalid:');

  if (!allowRemoteImages) {
    next = next.replace(CSS_REMOTE_URL_RE, () => {
      blocked += 1;
      return 'none';
    });
  }

  return { css: next, blocked };
}

/**
 * Strips remote `http:` / `https:` / `//` image sources from `<img>` tags,
 * `background` attributes, inline `style` attributes, and `<style>` blocks.
 */
export function stripRemoteImagesFromHtml(html: string): {
  html: string;
  blockedRemoteImages: number;
} {
  let blockedRemoteImages = 0;

  // 1. Strip remote src / srcset on <img> and <source> tags.
  let result = html.replace(/<(img|source)\b([^>]*)>/gi, (_match, tag: string, attrs: string) => {
    let elementBlocked = false;

    let cleanedAttrs = attrs.replace(
      /\s+\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (attrMatch, dq?: string, sq?: string, bare?: string) => {
        const val = dq ?? sq ?? bare ?? '';
        if (REMOTE_URL_PREFIX_RE.test(val)) {
          elementBlocked = true;
          return '';
        }
        return attrMatch;
      },
    );

    cleanedAttrs = cleanedAttrs.replace(
      /\s+\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (attrMatch, dq?: string, sq?: string, bare?: string) => {
        const val = dq ?? sq ?? bare ?? '';
        if (/(?:https?:)?\/\//i.test(val)) {
          elementBlocked = true;
          return '';
        }
        return attrMatch;
      },
    );

    if (elementBlocked) {
      blockedRemoteImages += 1;
      if (!/\bdata-remote-blocked\b/i.test(cleanedAttrs)) {
        cleanedAttrs += ' data-remote-blocked="true"';
      }
      if (isTrackingPixelAttrs(cleanedAttrs) && !/\bdata-tracking-pixel\b/i.test(cleanedAttrs)) {
        cleanedAttrs += ' data-tracking-pixel="true"';
      }
    }

    return `<${tag}${cleanedAttrs}>`;
  });

  // 2. Strip legacy HTML background="http..." attributes.
  result = result.replace(
    /\s+\bbackground\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (attrMatch, dq?: string, sq?: string, bare?: string) => {
      const val = dq ?? sq ?? bare ?? '';
      if (REMOTE_URL_PREFIX_RE.test(val)) {
        blockedRemoteImages += 1;
        return '';
      }
      return attrMatch;
    },
  );

  // 3. Strip remote url(...) in inline style attributes.
  result = result.replace(
    /(\bstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_attrMatch, prefix: string, dq?: string, sq?: string) => {
      const css = dq ?? sq ?? '';
      const { css: sanitizedCss, blocked } = sanitizeStyleString(css, false);
      blockedRemoteImages += blocked;
      return `${prefix}"${sanitizedCss.replace(/"/g, '&quot;')}"`;
    },
  );

  // 4. Strip remote url(...) in <style> blocks.
  result = result.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_match, open: string, body: string, close: string) => {
      const { css: sanitizedCss, blocked } = sanitizeStyleString(body, false);
      blockedRemoteImages += blocked;
      return `${open}${sanitizedCss}${close}`;
    },
  );

  return { html: result, blockedRemoteImages };
}

function getHrefHostForWarning(href: string): string {
  try {
    return new URL(href).hostname;
  } catch {
    return href;
  }
}

function buildDeceptiveWarningHtml(host: string): string {
  return `<span class="deceptive-link-warning"> [⚠ goes to ${escapeHtml(host)}]</span>`;
}

function processAnchorTagsInString(html: string): {
  html: string;
  deceptiveLinks: DeceptiveLinkInfo[];
} {
  const deceptiveLinks: DeceptiveLinkInfo[] = [];

  const result = html.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/gi,
    (_match, rawAttrs: string, innerHtml: string) => {
      const hrefMatch = rawAttrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const rawHref = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim() : '';

      // Strip existing target, rel, title, and dangerous href attributes.
      let cleanedAttrs = rawAttrs
        .replace(/\s*\btarget\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s*\brel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s*\btitle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

      let safeHref = '';
      if (rawHref && !isDangerousUri(rawHref)) {
        safeHref = rawHref;
      } else if (hrefMatch) {
        cleanedAttrs = cleanedAttrs.replace(/\s*\bhref\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      }

      const extraAttrs = [
        'target="_blank"',
        'rel="noopener noreferrer"',
        ...(safeHref ? [`title="${escapeHtml(safeHref)}"`] : []),
      ].join(' ');

      const trimmedAttrs = cleanedAttrs.trim();
      const openTag = trimmedAttrs ? `<a ${trimmedAttrs} ${extraAttrs}>` : `<a ${extraAttrs}>`;

      const visibleText = decodeHtmlEntities(innerHtml.replace(/<[^>]*>/g, '')).trim();
      if (safeHref && isDeceptiveLink(visibleText, safeHref)) {
        deceptiveLinks.push({ text: visibleText, href: safeHref });
        const host = getHrefHostForWarning(safeHref);
        return `${openTag}${innerHtml}</a>${buildDeceptiveWarningHtml(host)}`;
      }

      return `${openTag}${innerHtml}</a>`;
    },
  );

  return { html: result, deceptiveLinks };
}

function stripDangerousHtmlInString(rawHtml: string): string {
  let html = rawHtml;

  // Strip paired forbidden elements with their content for executable/embedded tags.
  const dropContentTags = ['script', 'iframe', 'object', 'applet', 'button', 'frame', 'frameset'];
  for (const tag of dropContentTags) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi');
    html = html.replace(pairedRe, '');
    const unclosedRe = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
    html = html.replace(unclosedRe, '');
  }

  // Strip remaining forbidden opening/closing/void tags while keeping benign inner text of <form>.
  const stripTagOnly = ['embed', 'form', 'input', 'base', 'meta', 'link'];
  for (const tag of stripTagOnly) {
    const tagRe = new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi');
    html = html.replace(tagRe, '');
  }

  // Strip all inline event handlers (on*="...", on*='...', on*=value) and forbidden attributes.
  html = html.replace(
    /\s+\b(?:on[a-z]+|srcdoc|formaction|action|xlink:href)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
    '',
  );

  // Neutralize javascript:/vbscript:/dangerous data: URIs in href/src attributes.
  html = html.replace(
    /\s+\b(href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (fullMatch, _attr: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? '';
      if (isDangerousUri(value)) {
        return '';
      }
      return fullMatch;
    },
  );

  return html;
}

function postProcessDomTree(
  container: HTMLElement,
  opts: SanitizeEmailOptions,
  isRichHtml: boolean,
): SanitizedEmailResult {
  let blockedRemoteImages = 0;
  const deceptiveLinks: DeceptiveLinkInfo[] = [];

  const { hasQuotedHtml } = foldQuotedHtmlInDom(container, {
    hideQuoted: Boolean(opts.hideQuoted),
    isRichHtml,
  });

  // Process images and sources: CID rewrite + remote image blocking.
  const mediaElements = container.querySelectorAll('img, source');
  for (const el of mediaElements) {
    let elementBlocked = false;
    const src = el.getAttribute('src');
    if (src) {
      if (/^\s*cid:/i.test(src)) {
        const resolved = lookupCid(opts.cidMap, src);
        if (resolved) {
          el.setAttribute('src', resolved);
        } else {
          el.removeAttribute('src');
        }
      } else if (!opts.allowRemoteImages && REMOTE_URL_PREFIX_RE.test(src)) {
        el.removeAttribute('src');
        elementBlocked = true;
      }
    }

    const srcset = el.getAttribute('srcset');
    if (srcset && !opts.allowRemoteImages && /(?:https?:)?\/\//i.test(srcset)) {
      el.removeAttribute('srcset');
      elementBlocked = true;
    }

    if (elementBlocked) {
      blockedRemoteImages += 1;
      el.setAttribute('data-remote-blocked', 'true');
      if (isTrackingPixelElement(el)) {
        el.setAttribute('data-tracking-pixel', 'true');
      }
    }
  }

  // Process legacy background attributes and inline styles.
  const allElements = container.querySelectorAll('*');
  for (const el of allElements) {
    const bg = el.getAttribute('background');
    if (bg && !opts.allowRemoteImages && REMOTE_URL_PREFIX_RE.test(bg)) {
      el.removeAttribute('background');
      blockedRemoteImages += 1;
    }

    const style = el.getAttribute('style');
    if (style) {
      const { css, blocked } = sanitizeStyleString(style, opts.allowRemoteImages);
      blockedRemoteImages += blocked;
      if (css.trim()) {
        el.setAttribute('style', css);
      } else {
        el.removeAttribute('style');
      }
    }
  }

  // Process <style> elements for @import and remote url(...).
  const styleElements = container.querySelectorAll('style');
  for (const styleEl of styleElements) {
    const rawCss = styleEl.textContent ?? '';
    const { css, blocked } = sanitizeStyleString(rawCss, opts.allowRemoteImages);
    blockedRemoteImages += blocked;
    styleEl.textContent = css;
  }

  // Process links (<a href> and image-map <area href>): target, rel, title, deceptive link warnings.
  const anchors = Array.from(container.querySelectorAll('a, area'));
  const doc = container.ownerDocument;
  for (const anchor of anchors) {
    const href = (anchor.getAttribute('href') ?? '').trim();
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');

    if (href && isDangerousUri(href)) {
      anchor.removeAttribute('href');
      continue;
    }

    if (href) {
      anchor.setAttribute('title', href);
      const visibleText = (anchor.textContent ?? '').trim();
      if (isDeceptiveLink(visibleText, href)) {
        deceptiveLinks.push({ text: visibleText, href });
        const host = getHrefHostForWarning(href);
        if (doc) {
          const warnSpan = doc.createElement('span');
          warnSpan.className = 'deceptive-link-warning';
          warnSpan.textContent = ` [⚠ goes to ${host}]`;
          anchor.insertAdjacentElement('afterend', warnSpan);
        }
      }
    }
  }

  return {
    html: container.innerHTML,
    blockedRemoteImages,
    deceptiveLinks,
    hasQuotedHtml,
  };
}

function getPurifyConfig(): DOMPurifyConfig {
  return {
    FORBID_TAGS: FORBIDDEN_TAGS,
    FORBID_ATTR: FORBIDDEN_ATTRS,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP,
    ADD_TAGS: ['style'],
    FORCE_BODY: true,
  };
}

/**
 * Sanitizes raw email HTML using an explicit DOMPurify-compatible instance,
 * followed by CID rewriting, optional remote-image blocking, and link hardening.
 */
export function sanitizeWithPurify(
  purify: PurifyLike,
  rawHtml: string,
  opts: SanitizeEmailOptions,
): SanitizedEmailResult {
  if (!rawHtml) {
    return {
      html: '',
      blockedRemoteImages: 0,
      deceptiveLinks: [],
      headStyles: [],
      isRichHtml: false,
      bodyBackground: null,
    };
  }

  const headExtracted = extractHeadStyles(rawHtml, opts.allowRemoteImages);
  const bodyBackground = extractBodyBackground(rawHtml);

  const finalize = (base: SanitizedEmailResult): SanitizedEmailResult => ({
    ...base,
    blockedRemoteImages: base.blockedRemoteImages + headExtracted.blockedRemoteImages,
    headStyles: headExtracted.styles,
    bodyBackground,
    isRichHtml: detectRichHtmlEmail(base.html, headExtracted.styles, bodyBackground),
  });

  // When running in a browser/DOM environment and purify supports DOM output,
  // use a single DOM pass after DOMPurify sanitization.
  if (
    typeof window !== 'undefined' &&
    typeof DOMParser !== 'undefined' &&
    purify.isSupported !== false
  ) {
    const purified = purify.sanitize(rawHtml, {
      ...getPurifyConfig(),
      RETURN_DOM: true,
    });
    if (typeof purified !== 'string' && 'querySelectorAll' in purified && 'innerHTML' in purified) {
      const container = purified as HTMLElement;
      const isRich = detectRichHtmlEmail(container.innerHTML, headExtracted.styles, bodyBackground);
      return finalize(postProcessDomTree(container, opts, isRich));
    }
    const cleanString = typeof purified === 'string' ? purified : '';
    const parsedDoc = new DOMParser().parseFromString(cleanString, 'text/html');
    const isRich = detectRichHtmlEmail(
      parsedDoc.body.innerHTML,
      headExtracted.styles,
      bodyBackground,
    );
    return finalize(postProcessDomTree(parsedDoc.body, opts, isRich));
  }

  // String-based path (e.g. Node tests with a custom purify shim).
  const purified = purify.sanitize(rawHtml, getPurifyConfig());
  const cleanHtml = typeof purified === 'string' ? purified : '';
  return finalize(postProcessStringHtml(cleanHtml, opts));
}

function postProcessStringHtml(
  cleanHtml: string,
  opts: SanitizeEmailOptions,
): SanitizedEmailResult {
  let html = rewriteCidUrls(cleanHtml, opts.cidMap);
  let blockedRemoteImages = 0;

  if (!opts.allowRemoteImages) {
    const stripped = stripRemoteImagesFromHtml(html);
    html = stripped.html;
    blockedRemoteImages = stripped.blockedRemoteImages;
  } else {
    // Still strip @import / dangerous CSS expressions even when remote images are enabled.
    html = html.replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_match, open: string, body: string, close: string) => {
        const { css } = sanitizeStyleString(body, true);
        return `${open}${css}${close}`;
      },
    );
  }

  const anchorResult = processAnchorTagsInString(html);
  return {
    html: anchorResult.html,
    blockedRemoteImages,
    deceptiveLinks: anchorResult.deceptiveLinks,
  };
}

/**
 * Sanitizes raw email HTML for safe display inside a sandboxed reader iframe.
 * Uses DOMPurify when a DOM window is available (Electron renderer), with a
 * deterministic defense-in-depth fallback for non-DOM Node test environments.
 */
export function sanitizeEmailHtml(
  rawHtml: string,
  opts: SanitizeEmailOptions,
): SanitizedEmailResult {
  if (!rawHtml) {
    return {
      html: '',
      blockedRemoteImages: 0,
      deceptiveLinks: [],
      headStyles: [],
      isRichHtml: false,
      bodyBackground: null,
    };
  }

  const purify = DOMPurify as DOMPurifyInstance;
  if (typeof window !== 'undefined' && purify.isSupported) {
    return sanitizeWithPurify(purify, rawHtml, opts);
  }

  const headExtracted = extractHeadStyles(rawHtml, opts.allowRemoteImages);
  const bodyBackground = extractBodyBackground(rawHtml);
  const stripped = stripDangerousHtmlInString(rawHtml);
  const base = postProcessStringHtml(stripped, opts);
  return {
    ...base,
    blockedRemoteImages: base.blockedRemoteImages + headExtracted.blockedRemoteImages,
    headStyles: headExtracted.styles,
    bodyBackground,
    isRichHtml: detectRichHtmlEmail(base.html, headExtracted.styles, bodyBackground),
  };
}

/**
 * Builds the complete sandboxed iframe `srcDoc` with a strict Content-Security-Policy
 * and clean SF Pro light/dark reader typography.
 * Rich/designed HTML emails render on a full-width light canvas with their sanitized
 * `<head>` styles preserved so newsletters, receipts, and tables never break in dark mode.
 */
export function buildReaderSrcDoc(
  sanitizedHtml: string,
  allowRemoteImages: boolean,
  opts: ReaderSrcDocOptions = {},
): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:${allowRemoteImages ? ' https:' : ''}; font-src data:;`;
  const isRich = Boolean(opts.isRichHtml);
  const safeBodyBg =
    opts.bodyBackground && SAFE_CSS_COLOR_RE.test(opts.bodyBackground) ? opts.bodyBackground : null;
  const headStylesHtml = (opts.headStyles ?? [])
    .filter((css) => css.trim().length > 0)
    .map((css) => `<style>${css.replace(/<\/style/gi, '<\\/style')}</style>`)
    .join('\n');

  const baseStyles = isRich
    ? `
  :root {
    color-scheme: light;
  }
  :where(html, body) {
    margin: 0;
    padding: 0;
    width: 100%;
    box-sizing: border-box;
    background: ${safeBodyBg ?? '#ffffff'};
    color: #18181b;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter Variable", "Inter", system-ui, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    word-wrap: break-word;
    overflow-wrap: break-word;
    -webkit-font-smoothing: antialiased;
  }
  :where(body) {
    padding: 16px;
  }
  table[align="center"] {
    margin-left: auto;
    margin-right: auto;
  }
  :where(a) {
    color: #4f46e5;
  }
  :where(img) {
    max-width: 100%;
    height: auto;
  }
  img[data-tracking-pixel="true"] {
    display: none !important;
  }
  img[data-remote-blocked="true"] {
    max-width: 100%;
    background: rgba(113, 113, 122, 0.08);
    border-radius: 4px;
    color: #71717a;
    font-size: 11px;
  }
  .deceptive-link-warning {
    display: inline;
    margin-left: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    background: #fef3c7;
    color: #92400e;
    font-size: 11px;
    font-weight: 500;
    text-decoration: none;
  }`
    : `
  :root {
    color-scheme: light dark;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: #27272a;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter Variable", "Inter", system-ui, sans-serif;
    font-size: 13.5px;
    font-weight: 400;
    line-height: 1.65;
    letter-spacing: -0.005em;
    word-wrap: break-word;
    overflow-wrap: break-word;
    -webkit-font-smoothing: antialiased;
    -moz-osx-font-smoothing: grayscale;
  }
  body {
    max-width: 680px;
    padding: 18px 28px 28px;
  }
  @media (prefers-color-scheme: dark) {
    html, body {
      color: #e4e5e9;
    }
    :where(a) {
      color: #8b95f6;
    }
    blockquote {
      border-left-color: rgba(255, 255, 255, 0.14);
      color: #9a9ca5;
    }
    hr {
      border-color: rgba(255, 255, 255, 0.08);
    }
    pre, code {
      background: rgba(255, 255, 255, 0.06);
    }
  }
  :where(a) {
    color: #5e6ad2;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  :where(img) {
    max-width: 100%;
    height: auto;
    border-radius: 4px;
  }
  img[data-tracking-pixel="true"] {
    display: none !important;
  }
  img[data-remote-blocked="true"] {
    max-width: 100%;
    background: rgba(161, 161, 170, 0.12);
    border-radius: 4px;
    color: #71717a;
    font-size: 11px;
  }
  table {
    max-width: 100%;
    border-collapse: collapse;
  }
  blockquote {
    margin: 12px 0;
    padding: 2px 0 2px 14px;
    border-left: 2px solid rgba(15, 16, 18, 0.14);
    color: #52525b;
  }
  pre, code {
    font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;
    font-size: 12.5px;
    background: rgba(15, 16, 18, 0.045);
    border-radius: 5px;
  }
  pre {
    padding: 10px 12px;
    overflow-x: auto;
  }
  code {
    padding: 1.5px 5px;
  }
  hr {
    border: 0;
    border-top: 1px solid rgba(15, 16, 18, 0.08);
    margin: 18px 0;
  }
  .deceptive-link-warning {
    display: inline;
    margin-left: 4px;
    padding: 1px 6px;
    border-radius: 4px;
    background: #fef3c7;
    color: #92400e;
    font-size: 11px;
    font-weight: 500;
    text-decoration: none;
  }
  @media (prefers-color-scheme: dark) {
    .deceptive-link-warning {
      background: #451a03;
      color: #fcd34d;
    }
  }`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${baseStyles}
</style>
${headStylesHtml}
</head>
<body>${sanitizedHtml}</body>
</html>`;
}
