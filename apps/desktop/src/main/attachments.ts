import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export function sanitizeFilename(rawName: string): string {
  const base = basename(rawName.replace(/\\/g, '/'));
  const cleaned = base
    .replaceAll('\0', '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ASCII control characters from untrusted attachment names
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'attachment';
  }
  return cleaned.slice(0, 180);
}

export function writeAttachmentToCache(
  cacheRoot: string,
  accountId: string,
  messageId: number,
  filename: string,
  content: Buffer,
): string {
  const safeAccount = sanitizeFilename(accountId);
  const dir = join(cacheRoot, safeAccount, String(messageId));
  mkdirSync(dir, { recursive: true });
  const safeName = sanitizeFilename(filename);
  const target = join(dir, safeName);
  writeFileSync(target, content);
  return target;
}
