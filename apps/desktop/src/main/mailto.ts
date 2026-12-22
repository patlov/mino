import type { MailtoPayload } from '../shared/ipc.js';

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function splitRecipients(raw: string): string[] {
  const results: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if ((ch === ',' || ch === ';') && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed) {
        results.push(trimmed);
      }
      current = '';
    } else {
      current += ch;
    }
  }

  const trimmed = current.trim();
  if (trimmed) {
    results.push(trimmed);
  }

  return results;
}

function appendUnique(target: string[], addresses: string[]): void {
  const seen = new Set(target.map((addr) => addr.toLowerCase()));
  for (const addr of addresses) {
    const key = addr.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      target.push(addr);
    }
  }
}

export function parseMailtoUrl(rawUrl: string): MailtoPayload | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!/^mailto:/i.test(trimmed)) {
    return null;
  }

  const rest = trimmed.slice('mailto:'.length);
  const queryIdx = rest.indexOf('?');
  const pathPart = queryIdx === -1 ? rest : rest.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : rest.slice(queryIdx + 1);

  const to: string[] = [];
  const cc: string[] = [];
  const bcc: string[] = [];
  let subject = '';
  let body = '';

  if (pathPart) {
    appendUnique(to, splitRecipients(safeDecode(pathPart)));
  }

  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      if (!pair) continue;
      const eqIdx = pair.indexOf('=');
      const rawKey = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
      const rawVal = eqIdx === -1 ? '' : pair.slice(eqIdx + 1);

      const key = safeDecode(rawKey).trim().toLowerCase();
      // RFC 6068 uses standard percent-encoding (%20 for space); literal '+' must stay '+'
      const value = safeDecode(rawVal);

      switch (key) {
        case 'to':
          appendUnique(to, splitRecipients(value));
          break;
        case 'cc':
          appendUnique(cc, splitRecipients(value));
          break;
        case 'bcc':
          appendUnique(bcc, splitRecipients(value));
          break;
        case 'subject':
          subject = value;
          break;
        case 'body':
          body = value;
          break;
        default:
          break;
      }
    }
  }

  return { to, cc, bcc, subject, body };
}
