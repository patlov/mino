import { describe, expect, it } from 'vitest';
import {
  APPLE_MAIL_FLAG_BITS,
  extractFlagColorFromImapFlags,
  FLAG_COLORS,
  getAppleMailFlagBitDelta,
} from '../flags.js';

describe('Apple Mail flag color encoding', () => {
  it('round-trips every FlagColor through IMAP $MailFlagBit0..2 keywords', () => {
    for (const color of FLAG_COLORS) {
      const { add, remove } = getAppleMailFlagBitDelta(color);
      expect(add.length + remove.length).toBe(3);
      const flags = ['\\Seen', '\\Flagged', ...add];
      expect(extractFlagColorFromImapFlags(flags, true)).toBe(color);
    }
  });

  it('defaults to red when flagged without color bits and returns null when unflagged', () => {
    expect(extractFlagColorFromImapFlags(['\\Flagged'], true)).toBe('red');
    expect(extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit1'], false)).toBeNull();
  });

  it('removes all Apple Mail color bits when clearing a flag', () => {
    expect(getAppleMailFlagBitDelta(null)).toEqual({
      add: [],
      remove: [...APPLE_MAIL_FLAG_BITS],
    });
  });

  it('matches Apple Mail bit assignments (orange=bit0, yellow=bit1, blue=bit2, purple=bit0+2)', () => {
    expect(extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit0'], true)).toBe('orange');
    expect(extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit1'], true)).toBe('yellow');
    expect(
      extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit0', '$MailFlagBit1'], true),
    ).toBe('green');
    expect(extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit2'], true)).toBe('blue');
    expect(
      extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit0', '$MailFlagBit2'], true),
    ).toBe('purple');
    expect(
      extractFlagColorFromImapFlags(['\\Flagged', '$MailFlagBit1', '$MailFlagBit2'], true),
    ).toBe('gray');
  });
});
