import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFileSecretStore, type SafeStorageLike } from '../secrets.js';

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('bad cipher');
      return text.slice(4);
    },
  };
}

describe('SecretStore', () => {
  it('stores encrypted blobs on disk and never writes plaintext secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-mail-sec-'));
    const path = join(dir, 'secrets.json');
    try {
      const store = createFileSecretStore(path, createMockSafeStorage(true));
      store.set('acc-1', 'super-secret-password');
      expect(store.get('acc-1')).toBe('super-secret-password');

      const rawDisk = readFileSync(path, 'utf8');
      expect(rawDisk).not.toContain('super-secret-password');

      store.delete('acc-1');
      expect(store.get('acc-1')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when OS encryption is unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-mail-sec-'));
    try {
      const store = createFileSecretStore(join(dir, 'secrets.json'), createMockSafeStorage(false));
      expect(() => store.set('acc-1', 'pw')).toThrow(/safeStorage/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
