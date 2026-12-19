import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isExecutableAttachment,
  sanitizeFilename,
  writeAttachmentToCache,
} from '../attachments.js';

describe('attachment sanitization and cache', () => {
  it('blocks executable and script extensions from one-click open', () => {
    expect(isExecutableAttachment('setup.exe')).toBe(true);
    expect(isExecutableAttachment('run.command')).toBe(true);
    expect(isExecutableAttachment('install.SH')).toBe(true);
    expect(isExecutableAttachment('payload.js')).toBe(true);
    expect(isExecutableAttachment('report.pdf')).toBe(false);
    expect(isExecutableAttachment('photo.png')).toBe(false);
  });
  it('strips path traversal, control chars, and invalid filename characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\windows\\system.ini')).toBe('system.ini');
    expect(sanitizeFilename('report\x00\x1f:2026?.pdf')).toBe('report_2026_.pdf');
    expect(sanitizeFilename('...hidden')).toBe('hidden');
    expect(sanitizeFilename('   ')).toBe('attachment');
    expect(sanitizeFilename('invoice-2026.pdf')).toBe('invoice-2026.pdf');
  });

  it('writes attachments safely under cacheRoot/account/messageId', () => {
    const root = mkdtempSync(join(tmpdir(), 'stack-mail-att-'));
    try {
      const saved = writeAttachmentToCache(
        root,
        'acc-1',
        42,
        '../evil/photo.png',
        Buffer.from('pngdata'),
      );
      expect(saved).toBe(join(root, 'acc-1', '42', 'photo.png'));
      expect(existsSync(saved)).toBe(true);
      expect(readFileSync(saved, 'utf8')).toBe('pngdata');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
