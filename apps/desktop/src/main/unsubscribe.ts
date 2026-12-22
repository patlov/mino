import type { UnsubscribeInfo, UnsubscribeResult } from '../shared/ipc.js';
import { parseMailtoUrl } from './mailto.js';

const ONE_CLICK_TIMEOUT_MS = 10_000;

function readHeaderValues(
  headers: Record<string, string | string[]>,
  targetName: string,
): string[] {
  const lowerTarget = targetName.toLowerCase();
  const values: string[] = [];

  for (const [key, rawValue] of Object.entries(headers)) {
    if (key.toLowerCase() !== lowerTarget) continue;
    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        if (typeof item === 'string' && item.trim()) {
          values.push(item);
        }
      }
    } else if (typeof rawValue === 'string' && rawValue.trim()) {
      values.push(rawValue);
    }
  }

  return values;
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isValidMailtoUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'mailto:') return false;
    const recipient = decodeURIComponent(parsed.pathname).trim();
    return recipient.includes('@') && recipient.length >= 3;
  } catch {
    return false;
  }
}

export function parseUnsubscribeHeaders(
  headers: Record<string, string | string[]> | null | undefined,
): UnsubscribeInfo | null {
  if (!headers || typeof headers !== 'object') {
    return null;
  }

  const unsubValues = readHeaderValues(headers, 'list-unsubscribe');
  if (unsubValues.length === 0) {
    return null;
  }

  let url: string | null = null;
  let mailto: string | null = null;

  const combined = unsubValues.join(', ');
  const bracketPattern = /<([^<>]+)>/g;

  for (const match of combined.matchAll(bracketPattern)) {
    // Strip any folded whitespace inside bracketed URI
    const candidate = match[1].replace(/\r?\n[ \t]*/g, '').trim();
    if (!candidate) continue;

    if (!url && isSafeHttpsUrl(candidate)) {
      url = candidate;
    } else if (!mailto && isValidMailtoUrl(candidate)) {
      mailto = candidate;
    }
  }

  if (!url && !mailto) {
    return null;
  }

  const postValues = readHeaderValues(headers, 'list-unsubscribe-post');
  const hasOneClickHeader = postValues.some((val) =>
    /\blist-unsubscribe\s*=\s*one-click\b/i.test(val),
  );
  const oneClick = Boolean(url && hasOneClickHeader);

  return {
    url,
    mailto,
    oneClick,
  };
}

export interface SendMailtoUnsubscribeInput {
  to: string;
  subject: string;
  body: string;
}

export async function executeUnsubscribe(
  info: UnsubscribeInfo,
  deps: {
    fetchFn?: typeof fetch;
    openExternal: (url: string) => Promise<void>;
    sendMailto?: (input: SendMailtoUnsubscribeInput) => Promise<void>;
  },
): Promise<UnsubscribeResult> {
  const safeUrl = info.url && isSafeHttpsUrl(info.url) ? info.url : null;
  const validMailto = info.mailto && isValidMailtoUrl(info.mailto) ? info.mailto : null;

  // 1. RFC 8058 One-Click silent HTTP POST (no browser tab)
  if (info.oneClick && safeUrl) {
    const fetchImpl = deps.fetchFn ?? fetch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ONE_CLICK_TIMEOUT_MS);

    try {
      const response = await fetchImpl(safeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'List-Unsubscribe=One-Click',
        signal: controller.signal,
      });

      if (response.ok) {
        return {
          ok: true,
          method: 'one-click',
          message: 'Unsubscribed via one-click',
        };
      }
    } catch {
      // Fall through to silent mailto or browser fallback below
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Silent mailto: unsubscribe (sends request in background without opening browser or composer)
  if (validMailto && deps.sendMailto) {
    const parsed = parseMailtoUrl(validMailto);
    const recipient = parsed?.to[0]?.trim();
    if (recipient) {
      try {
        await deps.sendMailto({
          to: recipient,
          subject: parsed?.subject?.trim() || 'Unsubscribe',
          body: parsed?.body?.trim() || 'Please unsubscribe me from this mailing list.',
        });
        return {
          ok: true,
          method: 'mailto',
          message: 'Unsubscribe request sent',
        };
      } catch {
        // Fall through to browser URL if mailto send fails
      }
    }
  }

  // 3. Legacy web-only fallback (sender requires visiting their unsubscribe page)
  if (safeUrl) {
    await deps.openExternal(safeUrl);
    return {
      ok: true,
      method: 'url',
      message: 'Opened unsubscribe page in browser',
    };
  }

  if (validMailto) {
    return {
      ok: true,
      method: 'mailto',
      message: validMailto,
    };
  }

  return {
    ok: false,
    method: 'none',
    message: 'No valid unsubscribe method available',
  };
}
