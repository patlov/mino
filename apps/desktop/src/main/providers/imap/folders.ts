import type { FolderRole } from '../types.js';

const SPECIAL_USE_MAP: Record<string, FolderRole> = {
  '\\inbox': 'inbox',
  '\\sent': 'sent',
  '\\drafts': 'drafts',
  '\\archive': 'archive',
  '\\all': 'archive',
  '\\trash': 'trash',
  '\\junk': 'spam',
};

const NAME_ROLE_MAP: Record<string, FolderRole> = {
  // inbox
  inbox: 'inbox',
  posteingang: 'inbox',
  // sent
  sent: 'sent',
  'sent items': 'sent',
  'sent mail': 'sent',
  'sent messages': 'sent',
  gesendet: 'sent',
  'gesendete objekte': 'sent',
  'gesendete elemente': 'sent',
  // drafts
  drafts: 'drafts',
  draft: 'drafts',
  entwürfe: 'drafts',
  entwuerfe: 'drafts',
  // archive
  archive: 'archive',
  'all mail': 'archive',
  archiv: 'archive',
  'alle nachrichten': 'archive',
  // trash
  trash: 'trash',
  deleted: 'trash',
  'deleted items': 'trash',
  'deleted messages': 'trash',
  bin: 'trash',
  papierkorb: 'trash',
  'gelöschte elemente': 'trash',
  // spam
  spam: 'spam',
  junk: 'spam',
  'junk e-mail': 'spam',
  'bulk mail': 'spam',
};

function matchSpecialUse(value: string): FolderRole | null {
  const normalized = value.trim().toLowerCase();
  return SPECIAL_USE_MAP[normalized] ?? null;
}

function stripKnownPrefix(normalizedName: string): string | null {
  const prefixes = ['inbox.', 'inbox/', '[gmail]/', '[google mail]/'];
  for (const prefix of prefixes) {
    if (normalizedName.startsWith(prefix)) {
      return normalizedName.slice(prefix.length).trim();
    }
  }
  return null;
}

export function detectFolderRole(
  name: string,
  specialUse?: string | null,
  flags?: Set<string> | string[],
): FolderRole {
  if (specialUse) {
    const role = matchSpecialUse(specialUse);
    if (role) {
      return role;
    }
  }

  if (flags) {
    for (const flag of flags) {
      const role = matchSpecialUse(flag);
      if (role) {
        return role;
      }
    }
  }

  const normalized = name.trim().toLowerCase();
  const directMatch = NAME_ROLE_MAP[normalized];
  if (directMatch) {
    return directMatch;
  }

  const stripped = stripKnownPrefix(normalized);
  if (stripped) {
    const strippedMatch = NAME_ROLE_MAP[stripped];
    if (strippedMatch) {
      return strippedMatch;
    }
  }

  return 'other';
}
