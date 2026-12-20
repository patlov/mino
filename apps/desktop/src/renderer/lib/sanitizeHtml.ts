import DOMPurify, {
  type Config as DOMPurifyConfig,
  type DOMPurify as DOMPurifyInstance,
} from 'dompurify';

export interface DeceptiveLinkInfo {
  text: string;
  href: string;
}

export interface SanitizedEmailResult {
  html: string;
  blockedRemoteImages: number;
  deceptiveLinks: DeceptiveLinkInfo[];
}

export interface SanitizeEmailOptions {
  allowRemoteImages: boolean;
  cidMap: Record<string, string>;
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
): SanitizedEmailResult {
  let blockedRemoteImages = 0;
  const deceptiveLinks: DeceptiveLinkInfo[] = [];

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
    return { html: '', blockedRemoteImages: 0, deceptiveLinks: [] };
  }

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
      return postProcessDomTree(purified as HTMLElement, opts);
    }
    const cleanString = typeof purified === 'string' ? purified : '';
    const parsedDoc = new DOMParser().parseFromString(cleanString, 'text/html');
    return postProcessDomTree(parsedDoc.body, opts);
  }

  // String-based path (e.g. Node tests with a custom purify shim).
  const purified = purify.sanitize(rawHtml, getPurifyConfig());
  const cleanHtml = typeof purified === 'string' ? purified : '';
  return postProcessStringHtml(cleanHtml, opts);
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
    return { html: '', blockedRemoteImages: 0, deceptiveLinks: [] };
  }

  const purify = DOMPurify as DOMPurifyInstance;
  if (typeof window !== 'undefined' && purify.isSupported) {
    return sanitizeWithPurify(purify, rawHtml, opts);
  }

  const stripped = stripDangerousHtmlInString(rawHtml);
  return postProcessStringHtml(stripped, opts);
}

/**
 * Builds the complete sandboxed iframe `srcDoc` with a strict Content-Security-Policy
 * and clean SF Pro light/dark reader typography.
 */
export function buildReaderSrcDoc(sanitizedHtml: string, allowRemoteImages: boolean): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data: cid:${allowRemoteImages ? ' https:' : ''}; font-src data:;`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>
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
    a {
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
  a {
    color: #5e6ad2;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  img {
    max-width: 100%;
    height: auto;
    border-radius: 4px;
  }
  img[data-remote-blocked="true"] {
    display: inline-block;
    min-width: 16px;
    min-height: 16px;
    border: 1px dashed #a1a1aa;
    border-radius: 4px;
    opacity: 0.4;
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
  }
</style>
</head>
<body>${sanitizedHtml}</body>
</html>`;
}
