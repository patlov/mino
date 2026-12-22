import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/index.js';
import { getAppSettings, updateAppSettings } from '../settings.js';

describe('AppSettings undoSendDelaySec', () => {
  it('defaults undoSendDelaySec to 5', () => {
    const db = openDatabase(':memory:');
    try {
      const settings = getAppSettings(db);
      expect(settings.undoSendDelaySec).toBe(5);
    } finally {
      db.close();
    }
  });

  it('persists 0, 10, 15, and 30 and clamps out-of-range values to 0..30', () => {
    const db = openDatabase(':memory:');
    try {
      expect(updateAppSettings(db, undefined, { undoSendDelaySec: 0 }).undoSendDelaySec).toBe(0);
      expect(getAppSettings(db).undoSendDelaySec).toBe(0);

      expect(updateAppSettings(db, undefined, { undoSendDelaySec: 10 }).undoSendDelaySec).toBe(10);
      expect(getAppSettings(db).undoSendDelaySec).toBe(10);

      expect(updateAppSettings(db, undefined, { undoSendDelaySec: 15 }).undoSendDelaySec).toBe(15);
      expect(updateAppSettings(db, undefined, { undoSendDelaySec: 30 }).undoSendDelaySec).toBe(30);

      expect(updateAppSettings(db, undefined, { undoSendDelaySec: -5 }).undoSendDelaySec).toBe(0);
      expect(updateAppSettings(db, undefined, { undoSendDelaySec: 120 }).undoSendDelaySec).toBe(30);
      expect(
        updateAppSettings(db, undefined, { undoSendDelaySec: Number.NaN }).undoSendDelaySec,
      ).toBe(30);
    } finally {
      db.close();
    }
  });

  it('falls back to default 5 when stored value is empty or invalid', () => {
    const db = openDatabase(':memory:');
    try {
      db.prepare(`INSERT INTO app_settings (key, value) VALUES ('undo_send_delay_sec', '')`).run();
      expect(getAppSettings(db).undoSendDelaySec).toBe(5);

      db.prepare(
        `UPDATE app_settings SET value = 'invalid' WHERE key = 'undo_send_delay_sec'`,
      ).run();
      expect(getAppSettings(db).undoSendDelaySec).toBe(5);
    } finally {
      db.close();
    }
  });
});
