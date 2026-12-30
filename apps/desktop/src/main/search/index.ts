import { DEFAULT_FLAG_COLOR, isFlagColor } from '../../shared/flags';
import type { BucketSource, ThreadListItem, ThreadParticipant } from '../../shared/ipc';
import type { MailDatabase } from '../db';
import { listStacks } from '../db/queries';

export interface SearchValue {
  value: string;
  quoted: boolean;
}

export interface ParsedSearchQuery {
  raw: string;
  from: SearchValue[];
  to: SearchValue[];
  subject: SearchValue[];
  hasAttachment: boolean;
  inFilters: string[];
  terms: SearchValue[];
}

const STACK_ALIASES: Record<string, string> = {
  personal: 'personal',
  inbox: 'inbox',
  starred: 'starred',
  star: 'starred',
  newsletter: 'newsletters',
  newsletters: 'newsletters',
  notification: 'notifications',
  notifications: 'notifications',
  receipt: 'receipts',
  receipts: 'receipts',
  order: 'receipts',
  orders: 'receipts',
  promotion: 'marketing',
  promotions: 'marketing',
  promo: 'marketing',
  marketing: 'marketing',
  social: 'social',
  other: 'other',
  automated: 'other',
  trash: 'trash',
  spam: 'spam',
  junk: 'spam',
};

/**
 * Tokenize a search query string into operator tokens and free-text terms,
 * supporting quoted values like `from:"Clara Weber"` and `"quarterly report"`.
 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    raw: raw.trim(),
    from: [],
    to: [],
    subject: [],
    hasAttachment: false,
    inFilters: [],
    terms: [],
  };

  const input = parsed.raw;
  if (!input) return parsed;

  // Match either `operator:"quoted"`, `operator:unquoted`, `"quoted phrase"`, or `unquoted-word`.
  const tokenRegex = /(?:([a-zA-Z]+):(?:"([^"]*)"|(\S+)))|(?:"([^"]*)")|(\S+)/g;

  for (const match of input.matchAll(tokenRegex)) {
    const op = match[1]?.toLowerCase();
    const opQuotedVal = match[2];
    const opUnquotedVal = match[3];
    const quotedPhrase = match[4];
    const word = match[5];

    if (op) {
      const isQuoted = opQuotedVal !== undefined;
      const val = (opQuotedVal ?? opUnquotedVal ?? '').trim();
      if (!val) continue;

      if (op === 'from') {
        parsed.from.push({ value: val, quoted: isQuoted });
        continue;
      }
      if (op === 'to') {
        parsed.to.push({ value: val, quoted: isQuoted });
        continue;
      }
      if (op === 'subject') {
        parsed.subject.push({ value: val, quoted: isQuoted });
        continue;
      }
      if (op === 'has') {
        const lower = val.toLowerCase();
        if (lower === 'attachment' || lower === 'attachments') {
          parsed.hasAttachment = true;
          continue;
        }
      }
      if (op === 'in' || op === 'stack' || op === 'bucket' || op === 'is') {
        parsed.inFilters.push(val.toLowerCase());
        continue;
      }

      // Unknown operator — treat the whole original token as a literal search term.
      parsed.terms.push({ value: match[0], quoted: true });
      continue;
    }

    if (quotedPhrase !== undefined) {
      const trimmed = quotedPhrase.trim();
      if (trimmed) {
        parsed.terms.push({ value: trimmed, quoted: true });
      }
      continue;
    }

    if (word) {
      parsed.terms.push({ value: word, quoted: false });
    }
  }

  return parsed;
}

/**
 * Convert a single search value into an FTS5-safe expression.
 * Returns null if the value has no indexable Unicode letters or digits.
 */
function toFtsExpression(value: string, quoted: boolean): string | null {
  const cleaned = value.trim();
  if (!cleaned) return null;
  // Require at least one letter or number so punctuation-only input doesn't break FTS5 MATCH.
  if (!/[\p{L}\p{N}]/u.test(cleaned)) return null;

  const escaped = cleaned.replace(/"/g, '""');
  if (quoted) {
    return `"${escaped}"`;
  }
  // Single word of Unicode letters/digits/underscore gets prefix matching (`clar` -> `Clara`).
  if (/^[\p{L}\p{N}_]+$/u.test(cleaned)) {
    return `"${escaped}"*`;
  }
  // Email addresses, hyphenated IDs, etc.: quote as an FTS5 phrase so unicode61 tokenizes cleanly.
  return `"${escaped}"`;
}

/**
 * Build a combined FTS5 MATCH query string from parsed operators and free-text terms.
 * Returns null when there are no FTS5 clauses (e.g. query is only `has:attachment`).
 */
export function buildFtsMatchQuery(parsed: ParsedSearchQuery): string | null {
  const parts: string[] = [];

  for (const fromVal of parsed.from) {
    const expr = toFtsExpression(fromVal.value, fromVal.quoted);
    if (expr) {
      parts.push(`{from_name from_addr} : ${expr}`);
    }
  }

  for (const toVal of parsed.to) {
    const expr = toFtsExpression(toVal.value, toVal.quoted);
    if (expr) {
      parts.push(`to_text : ${expr}`);
    }
  }

  for (const subjVal of parsed.subject) {
    const expr = toFtsExpression(subjVal.value, subjVal.quoted);
    if (expr) {
      parts.push(`subject : ${expr}`);
    }
  }

  for (const term of parsed.terms) {
    const expr = toFtsExpression(term.value, term.quoted);
    if (expr) {
      parts.push(expr);
    }
  }

  if (parts.length === 0) return null;
  return parts.join(' AND ');
}

export interface ResolvedInFilters {
  bucket: string | null;
  requireInbox: boolean;
  requireStarred: boolean;
  requireTrash: boolean;
  requireSpam: boolean;
  unknownBucket: boolean;
}

export function resolveInFilters(db: MailDatabase, inFilters: string[]): ResolvedInFilters {
  const result: ResolvedInFilters = {
    bucket: null,
    requireInbox: false,
    requireStarred: false,
    requireTrash: false,
    requireSpam: false,
    unknownBucket: false,
  };
  if (inFilters.length === 0) return result;

  const stacks = listStacks(db);
  const stackLookup = new Map<string, string>();
  for (const s of stacks) {
    stackLookup.set(s.key.toLowerCase(), s.key);
    stackLookup.set(s.title.toLowerCase(), s.key);
  }

  for (const rawFilter of inFilters) {
    const normalized = rawFilter.trim().toLowerCase();
    if (!normalized) continue;

    if (normalized === 'inbox') {
      result.requireInbox = true;
      continue;
    }
    if (
      normalized === 'starred' ||
      normalized === 'star' ||
      normalized === 'flagged' ||
      normalized === 'flag'
    ) {
      result.requireStarred = true;
      continue;
    }
    if (normalized === 'trash') {
      result.requireTrash = true;
      continue;
    }
    if (normalized === 'spam' || normalized === 'junk') {
      result.requireSpam = true;
      continue;
    }
    if (normalized === 'personal') {
      if (result.bucket && result.bucket !== 'personal') {
        result.unknownBucket = true;
      }
      result.bucket = 'personal';
      continue;
    }

    const fromStacks = stackLookup.get(normalized);
    const fromAlias = STACK_ALIASES[normalized];
    const resolved =
      fromStacks ??
      (fromAlias &&
      fromAlias !== 'inbox' &&
      fromAlias !== 'starred' &&
      fromAlias !== 'trash' &&
      fromAlias !== 'spam'
        ? fromAlias
        : null);
    if (resolved) {
      if (result.bucket && result.bucket !== resolved) {
        result.unknownBucket = true;
      }
      result.bucket = resolved;
    } else {
      result.unknownBucket = true;
    }
  }

  return result;
}

export function hydrateThreadItems(db: MailDatabase, threadIds: number[]): ThreadListItem[] {
  if (threadIds.length === 0) return [];
  const placeholders = threadIds.map(() => '?').join(', ');
  const sql = `
    SELECT
      t.id,
      t.account_id AS accountId,
      t.subject,
      t.last_date AS lastDate,
      t.unread_count AS unreadCount,
      t.message_count AS messageCount,
      t.participants_json AS participantsJson,
      t.bucket,
      t.bucket_source AS bucketSource,
      t.bucket_reasons_json AS bucketReasonsJson,
      (SELECT MAX(m.is_starred) FROM messages m WHERE m.thread_id = t.id) AS isStarred,
      (SELECT m.flag_color FROM messages m WHERE m.thread_id = t.id AND m.is_starred = 1 ORDER BY m.date DESC, m.id DESC LIMIT 1) AS flagColor,
      (SELECT MAX(m.has_attachments) FROM messages m WHERE m.thread_id = t.id) AS hasAttachments,
      (SELECT m.id FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS latestMessageId,
      (SELECT m.from_addr FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromAddr,
      (SELECT m.from_name FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS fromName,
      (SELECT m.snippet FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS snippet
    FROM threads t
    WHERE t.id IN (${placeholders})
    ORDER BY t.last_date DESC, t.id DESC
  `;

  const rows = db.prepare(sql).all(...threadIds) as Array<{
    id: number;
    accountId: string;
    subject: string;
    lastDate: number;
    unreadCount: number;
    messageCount: number;
    participantsJson: string;
    bucket: string;
    bucketSource: BucketSource;
    bucketReasonsJson: string;
    isStarred: number | null;
    flagColor: string | null;
    hasAttachments: number | null;
    latestMessageId: number | null;
    fromAddr: string | null;
    fromName: string | null;
    snippet: string | null;
  }>;

  return rows.map((row) => {
    let participants: ThreadParticipant[] = [];
    try {
      participants = JSON.parse(row.participantsJson) as ThreadParticipant[];
    } catch {
      participants = [];
    }
    let bucketReasons: string[] = [];
    try {
      bucketReasons = JSON.parse(row.bucketReasonsJson) as string[];
    } catch {
      bucketReasons = [];
    }

    return {
      id: row.id,
      accountId: row.accountId,
      subject: row.subject || '(No subject)',
      snippet: row.snippet ?? '',
      lastDate: row.lastDate,
      unreadCount: row.unreadCount,
      messageCount: row.messageCount,
      isStarred: row.isStarred === 1,
      flagColor:
        row.isStarred === 1
          ? isFlagColor(row.flagColor)
            ? row.flagColor
            : DEFAULT_FLAG_COLOR
          : null,
      hasAttachments: row.hasAttachments === 1,
      fromAddr: row.fromAddr ?? '',
      fromName: row.fromName ?? '',
      participants,
      bucket: row.bucket,
      bucketSource: row.bucketSource,
      bucketReasons,
      latestMessageId: row.latestMessageId ?? 0,
    };
  });
}

/**
 * Search all synced mail locally using SQLite FTS5 + structured operators.
 */
export function searchLocalThreads(
  db: MailDatabase,
  rawQuery: string,
  opts: { accountId?: string | null; limit?: number } = {},
): ThreadListItem[] {
  const limit = Math.max(1, Math.min(500, opts.limit ?? 100));
  const parsed = parseSearchQuery(rawQuery);

  const hasAnyFilter =
    parsed.from.length > 0 ||
    parsed.to.length > 0 ||
    parsed.subject.length > 0 ||
    parsed.hasAttachment ||
    parsed.inFilters.length > 0 ||
    parsed.terms.length > 0;

  if (!hasAnyFilter) {
    return [];
  }

  const inResolved = resolveInFilters(db, parsed.inFilters);
  if (inResolved.unknownBucket) {
    return [];
  }

  const ftsMatch = buildFtsMatchQuery(parsed);

  // If the user typed only unindexable punctuation and no structured filters, return empty.
  if (
    !ftsMatch &&
    !parsed.hasAttachment &&
    !inResolved.bucket &&
    !inResolved.requireInbox &&
    !inResolved.requireStarred &&
    !inResolved.requireTrash &&
    !inResolved.requireSpam
  ) {
    return [];
  }

  const excludeTrashSpamSql = `NOT EXISTS (
    SELECT 1 FROM message_folders mf
    JOIN folders f ON f.id = mf.folder_id
    WHERE mf.message_id = m.id AND f.role IN ('trash', 'spam')
  )`;

  let matchedThreadIds: number[] = [];

  if (ftsMatch) {
    const clauses: string[] = ['messages_fts MATCH ?'];
    const params: unknown[] = [ftsMatch];

    if (opts.accountId) {
      clauses.push('t.account_id = ?');
      params.push(opts.accountId);
    }
    if (inResolved.bucket) {
      clauses.push('t.bucket = ?');
      params.push(inResolved.bucket);
    }
    if (parsed.hasAttachment) {
      clauses.push('m.has_attachments = 1');
    }
    if (inResolved.requireInbox) {
      clauses.push('m.in_inbox = 1');
    }
    if (inResolved.requireStarred) {
      clauses.push('m.is_starred = 1');
    }
    if (inResolved.requireTrash) {
      clauses.push(
        `EXISTS (SELECT 1 FROM message_folders mf JOIN folders f ON f.id = mf.folder_id WHERE mf.message_id = m.id AND f.role = 'trash')`,
      );
    }
    if (inResolved.requireSpam) {
      clauses.push(
        `EXISTS (SELECT 1 FROM message_folders mf JOIN folders f ON f.id = mf.folder_id WHERE mf.message_id = m.id AND f.role = 'spam')`,
      );
    }
    if (!inResolved.requireTrash && !inResolved.requireSpam) {
      clauses.push(excludeTrashSpamSql);
    }

    params.push(limit);

    const idSql = `
      SELECT m.thread_id AS threadId
      FROM messages_fts
      JOIN messages m ON m.id = messages_fts.rowid
      JOIN threads t ON t.id = m.thread_id
      WHERE ${clauses.join(' AND ')}
      GROUP BY m.thread_id
      ORDER BY t.last_date DESC, t.id DESC
      LIMIT ?
    `;

    try {
      const rows = db.prepare(idSql).all(...params) as Array<{ threadId: number }>;
      matchedThreadIds = rows.map((r) => r.threadId);
    } catch {
      return [];
    }
  } else {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const folderGuard =
      !inResolved.requireTrash && !inResolved.requireSpam ? ` AND ${excludeTrashSpamSql}` : '';

    if (opts.accountId) {
      clauses.push('t.account_id = ?');
      params.push(opts.accountId);
    }
    if (inResolved.bucket) {
      clauses.push('t.bucket = ?');
      params.push(inResolved.bucket);
    }
    if (parsed.hasAttachment) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.has_attachments = 1${folderGuard})`,
      );
    }
    if (inResolved.requireInbox) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1${folderGuard})`,
      );
    }
    if (inResolved.requireStarred) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.is_starred = 1${folderGuard})`,
      );
    }
    if (inResolved.requireTrash) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m JOIN message_folders mf ON mf.message_id = m.id JOIN folders f ON f.id = mf.folder_id WHERE m.thread_id = t.id AND f.role = 'trash')`,
      );
    }
    if (inResolved.requireSpam) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m JOIN message_folders mf ON mf.message_id = m.id JOIN folders f ON f.id = mf.folder_id WHERE m.thread_id = t.id AND f.role = 'spam')`,
      );
    }
    if (!inResolved.requireTrash && !inResolved.requireSpam) {
      clauses.push(
        `EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND ${excludeTrashSpamSql})`,
      );
    }

    params.push(limit);

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const idSql = `
      SELECT t.id AS threadId
      FROM threads t
      ${whereSql}
      ORDER BY t.last_date DESC, t.id DESC
      LIMIT ?
    `;

    const rows = db.prepare(idSql).all(...params) as Array<{ threadId: number }>;
    matchedThreadIds = rows.map((r) => r.threadId);
  }

  return hydrateThreadItems(db, matchedThreadIds);
}

/**
 * Translate our search syntax into a Gmail search query string for server-side fallback.
 * Strips local-only `in:<stack>` filters (which Gmail doesn't know about) while keeping
 * `in:inbox`, `in:starred`, `from:`, `to:`, `subject:`, `has:attachment`, and terms.
 */
export function buildGmailSearchQuery(rawQuery: string): string {
  const parsed = parseSearchQuery(rawQuery);
  const parts: string[] = [];

  for (const item of parsed.from) {
    const val = item.value;
    parts.push(
      item.quoted || val.includes(' ') ? `from:"${val.replace(/"/g, '')}"` : `from:${val}`,
    );
  }
  for (const item of parsed.to) {
    const val = item.value;
    parts.push(item.quoted || val.includes(' ') ? `to:"${val.replace(/"/g, '')}"` : `to:${val}`);
  }
  for (const item of parsed.subject) {
    const val = item.value;
    parts.push(
      item.quoted || val.includes(' ') ? `subject:"${val.replace(/"/g, '')}"` : `subject:${val}`,
    );
  }
  if (parsed.hasAttachment) {
    parts.push('has:attachment');
  }
  for (const f of parsed.inFilters) {
    if (f === 'inbox') parts.push('in:inbox');
    else if (f === 'starred' || f === 'star') parts.push('is:starred');
    else if (f === 'trash') parts.push('in:trash');
    else if (f === 'spam' || f === 'junk') parts.push('in:spam');
  }
  for (const term of parsed.terms) {
    parts.push(term.quoted ? `"${term.value.replace(/"/g, '')}"` : term.value);
  }

  return parts.join(' ').trim();
}

export interface ImapSearchPlan {
  baseCriteria: Record<string, unknown>;
  textTerms: string[];
  inboxOnly: boolean;
}

/**
 * Translate our search syntax into an IMAP SEARCH plan.
 * Returns null if the query has no IMAP-searchable criteria (avoiding an unbounded ALL search).
 */
export function buildImapSearchPlan(rawQuery: string): ImapSearchPlan | null {
  const parsed = parseSearchQuery(rawQuery);
  const baseCriteria: Record<string, unknown> = {};

  if (parsed.from.length > 0) {
    baseCriteria.from = parsed.from[0]?.value;
  }
  if (parsed.to.length > 0) {
    baseCriteria.to = parsed.to[0]?.value;
  }
  if (parsed.subject.length > 0) {
    baseCriteria.subject = parsed.subject[0]?.value;
  }
  if (parsed.inFilters.includes('starred') || parsed.inFilters.includes('star')) {
    baseCriteria.flagged = true;
  }

  const textTerms = parsed.terms.map((t) => t.value).filter(Boolean);
  const inboxOnly = parsed.inFilters.includes('inbox');

  if (Object.keys(baseCriteria).length === 0 && textTerms.length === 0) {
    return null;
  }

  return { baseCriteria, textTerms, inboxOnly };
}
