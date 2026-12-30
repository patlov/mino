export const FLAG_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;

export type FlagColor = (typeof FLAG_COLORS)[number];

export const DEFAULT_FLAG_COLOR: FlagColor = 'red';

export const APPLE_MAIL_FLAG_BITS = ['$MailFlagBit0', '$MailFlagBit1', '$MailFlagBit2'] as const;

export interface FlagColorMeta {
  id: FlagColor;
  label: string;
  /** Hex color suitable for flag icons and dots on both light & dark themes. */
  dotHex: string;
  /** Translucent tint background for active flag buttons on both light & dark themes. */
  tintBg: string;
}

export const FLAG_COLOR_META: Record<FlagColor, FlagColorMeta> = {
  red: {
    id: 'red',
    label: 'Red',
    dotHex: '#EF4444',
    tintBg: 'rgba(239, 68, 68, 0.14)',
  },
  orange: {
    id: 'orange',
    label: 'Orange',
    dotHex: '#F97316',
    tintBg: 'rgba(249, 115, 22, 0.14)',
  },
  yellow: {
    id: 'yellow',
    label: 'Yellow',
    dotHex: '#EAB308',
    tintBg: 'rgba(234, 179, 8, 0.16)',
  },
  green: {
    id: 'green',
    label: 'Green',
    dotHex: '#22C55E',
    tintBg: 'rgba(34, 197, 94, 0.14)',
  },
  blue: {
    id: 'blue',
    label: 'Blue',
    dotHex: '#3B82F6',
    tintBg: 'rgba(59, 130, 246, 0.14)',
  },
  purple: {
    id: 'purple',
    label: 'Purple',
    dotHex: '#A855F7',
    tintBg: 'rgba(168, 85, 247, 0.15)',
  },
  gray: {
    id: 'gray',
    label: 'Gray',
    dotHex: '#8E9099',
    tintBg: 'rgba(142, 144, 153, 0.16)',
  },
};

export function isFlagColor(value: unknown): value is FlagColor {
  return typeof value === 'string' && (FLAG_COLORS as readonly string[]).includes(value);
}

/**
 * Decodes Apple Mail's `$MailFlagBit0..2` IMAP keywords into a FlagColor.
 * Bit layout (standard Apple Mail / iCloud IMAP convention):
 *   0 (000) = red
 *   1 (001) = orange
 *   2 (010) = yellow
 *   3 (011) = green
 *   4 (100) = blue
 *   5 (101) = purple
 *   6 (110) = gray
 */
export function extractFlagColorFromImapFlags(
  flags: Iterable<string>,
  isFlagged = true,
): FlagColor | null {
  if (!isFlagged) {
    return null;
  }
  let mask = 0;
  for (const raw of flags) {
    const lower = raw.toLowerCase();
    if (lower === '$mailflagbit0') mask |= 1;
    else if (lower === '$mailflagbit1') mask |= 2;
    else if (lower === '$mailflagbit2') mask |= 4;
  }
  return FLAG_COLORS[mask] ?? DEFAULT_FLAG_COLOR;
}

export function hasAppleMailFlagColorBits(flags: Iterable<string>): boolean {
  for (const raw of flags) {
    const lower = raw.toLowerCase();
    if (lower === '$mailflagbit0' || lower === '$mailflagbit1' || lower === '$mailflagbit2') {
      return true;
    }
  }
  return false;
}

/**
 * Returns the `$MailFlagBit*` IMAP keywords to add and remove for a given color.
 */
export function getAppleMailFlagBitDelta(color: FlagColor | null): {
  add: string[];
  remove: string[];
} {
  if (!color) {
    return { add: [], remove: [...APPLE_MAIL_FLAG_BITS] };
  }
  const index = FLAG_COLORS.indexOf(color);
  const mask = Math.max(index, 0);
  const add: string[] = [];
  const remove: string[] = [];
  for (let bit = 0; bit < 3; bit += 1) {
    const keyword = APPLE_MAIL_FLAG_BITS[bit];
    if (!keyword) continue;
    if ((mask & (1 << bit)) !== 0) {
      add.push(keyword);
    } else {
      remove.push(keyword);
    }
  }
  return { add, remove };
}
