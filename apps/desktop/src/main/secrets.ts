import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecretStore {
  set(key: string, value: string): void;
  get(key: string): string | null;
  delete(key: string): void;
}

export function createFileSecretStore(filePath: string, safeStorage: SafeStorageLike): SecretStore {
  const readAll = (): Record<string, string> => {
    if (!existsSync(filePath)) {
      return {};
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  };

  const writeAll = (data: Record<string, string>): void => {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(data), { mode: 0o600 });
  };

  const assertEncryption = (): void => {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('OS Keychain encryption (Electron safeStorage) is not available');
    }
  };

  return {
    set(key: string, value: string): void {
      assertEncryption();
      const data = readAll();
      data[key] = safeStorage.encryptString(value).toString('base64');
      writeAll(data);
    },
    get(key: string): string | null {
      const data = readAll();
      const encoded = data[key];
      if (!encoded) {
        return null;
      }
      assertEncryption();
      return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    },
    delete(key: string): void {
      const data = readAll();
      if (key in data) {
        delete data[key];
        writeAll(data);
      }
    },
  };
}
