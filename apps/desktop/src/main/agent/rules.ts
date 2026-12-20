import type {
  AgentRule,
  AgentRuleActionType,
  AgentRuleConditions,
  AgentRulePreview,
  AgentRuleRunResult,
  ExtractionKind,
} from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import { recomputeThreadsUnreadCounts, upsertStackOverride } from '../db/queries.js';
import type { OutboxActionService } from '../sync/outbox.js';

const MS_PER_DAY = 86_400_000;
const MAX_RULE_NAME_LENGTH = 60;
const PREVIEW_SAMPLE_LIMIT = 8;

export interface ParsedAgentRule {
  name: string;
  conditions: AgentRuleConditions;
  actionType: AgentRuleActionType;
  targetBucket?: string | null;
  explanation: string;
}

export interface MatchedRuleThread {
  id: number;
  subject: string;
  fromName: string;
  fromAddr: string;
  bucket: string;
  lastDate: number;
}

export interface RunAgentRuleDeps {
  outbox?: Pick<OutboxActionService, 'archiveThreads' | 'markThreadsRead' | 'starThreads'>;
  onThreadsChanged?: (accountId: string) => void;
  now?: number;
}

interface AgentRuleRow {
  id: number;
  name: string;
  prompt: string;
  enabled: number;
  conditions_json: string;
  action_type: string;
  target_bucket: string | null;
  last_run_at: number | null;
  total_affected: number;
  created_at: number;
}

const VALID_BUCKETS = new Set([
  'personal',
  'newsletters',
  'notifications',
  'receipts',
  'marketing',
  'social',
  'other',
]);

// Target bucket aliases (used for `move ... to <bucket>`, including DE `rechnungen` -> `receipts`).
const TARGET_BUCKET_ALIASES: ReadonlyArray<readonly [alias: string, bucket: string]> = [
  ['orders & receipts', 'receipts'],
  ['orders and receipts', 'receipts'],
  ['soziale netzwerke', 'social'],
  ['other automated', 'other'],
  ['benachrichtigungen', 'notifications'],
  ['benachrichtigung', 'notifications'],
  ['notifications', 'notifications'],
  ['notification', 'notifications'],
  ['bestellungen', 'receipts'],
  ['bestellung', 'receipts'],
  ['newsletters', 'newsletters'],
  ['newsletter', 'newsletters'],
  ['persönliche', 'personal'],
  ['persoenliche', 'personal'],
  ['persönlich', 'personal'],
  ['persoenlich', 'personal'],
  ['promotions', 'marketing'],
  ['promotion', 'marketing'],
  ['posteingang', 'personal'],
  ['quittungen', 'receipts'],
  ['quittung', 'receipts'],
  ['rechnungen', 'receipts'],
  ['rechnung', 'receipts'],
  ['rundbriefe', 'newsletters'],
  ['rundbrief', 'newsletters'],
  ['werbe-mails', 'marketing'],
  ['werbeemails', 'marketing'],
  ['werbemails', 'marketing'],
  ['marketing', 'marketing'],
  ['sonstiges', 'other'],
  ['sonstige', 'other'],
  ['angebote', 'marketing'],
  ['personal', 'personal'],
  ['receipts', 'receipts'],
  ['receipt', 'receipts'],
  ['werbung', 'marketing'],
  ['primary', 'personal'],
  ['private', 'personal'],
  ['updates', 'notifications'],
  ['belege', 'receipts'],
  ['beleg', 'receipts'],
  ['orders', 'receipts'],
  ['order', 'receipts'],
  ['promos', 'marketing'],
  ['promo', 'marketing'],
  ['social', 'social'],
  ['sozial', 'social'],
  ['soziale', 'social'],
  ['alerts', 'notifications'],
  ['alert', 'notifications'],
  ['privat', 'personal'],
  ['andere', 'other'],
  ['inbox', 'personal'],
  ['other', 'other'],
];

// Source bucket aliases (excludes `rechnung`/`rechnungen`, which map to extractionKind: 'invoice').
const SOURCE_BUCKET_ALIASES: ReadonlyArray<readonly [alias: string, bucket: string]> =
  TARGET_BUCKET_ALIASES.filter(
    ([alias]) =>
      alias !== 'rechnung' &&
      alias !== 'rechnungen' &&
      alias !== 'inbox' &&
      alias !== 'posteingang',
  );

const EXTRACTION_KIND_PATTERNS: ReadonlyArray<readonly [kind: ExtractionKind, aliases: string[]]> =
  [
    [
      'otp',
      [
        'verification codes',
        'verification code',
        'security codes',
        'security code',
        'sicherheitscodes',
        'sicherheitscode',
        'einmal-codes',
        'einmal-code',
        'einmalcodes',
        'einmalcode',
        'login codes',
        'login code',
        'otp codes',
        'otp code',
        '2fa codes',
        '2fa code',
        'codes',
        'otp',
        '2fa',
      ],
    ],
    ['invoice', ['rechnungen', 'rechnung', 'invoices', 'invoice', 'bills', 'bill']],
    [
      'delivery',
      [
        'deliveries',
        'delivery',
        'shipments',
        'shipment',
        'packages',
        'package',
        'lieferungen',
        'lieferung',
        'sendungen',
        'sendung',
        'pakete',
        'paket',
      ],
    ],
    [
      'followup',
      [
        'follow-ups',
        'follow-up',
        'followups',
        'followup',
        'follow ups',
        'follow up',
        'unbeantwortete',
        'unbeantwortet',
        'unanswered',
        'wartende',
        'wartend',
        'waiting',
      ],
    ],
  ];

const BUCKET_NOUN_LABELS: Record<string, string> = {
  personal: 'personal',
  newsletters: 'newsletter',
  notifications: 'notification',
  receipts: 'receipt',
  marketing: 'marketing',
  social: 'social',
  other: 'other',
};

const EXTRACTION_KIND_LABELS: Record<ExtractionKind, string> = {
  otp: 'OTP code',
  invoice: 'invoice',
  delivery: 'delivery',
  followup: 'follow-up',
};

const SENDER_STOPWORDS = new Set([
  'to',
  'into',
  'in',
  'nach',
  'zu',
  'older',
  'after',
  'over',
  'above',
  'with',
  'as',
  'als',
  'über',
  'ueber',
  'älter',
  'aelter',
  'the',
  'a',
  'an',
  'any',
  'all',
  'every',
  'everything',
  'alles',
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildWordAlternation(words: readonly string[]): string {
  return words.map(escapeRegex).join('|');
}

function wordRegex(words: readonly string[], extraFlags = ''): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${buildWordAlternation(words)})(?![\\p{L}\\p{N}_])`,
    `iu${extraFlags}`,
  );
}

const DESTRUCTIVE_RE = wordRegex([
  'delete',
  'trash',
  'permanently delete',
  'remove permanently',
  'erase',
  'purge',
  'destroy',
  'expunge',
  'lösche',
  'löschen',
  'loesche',
  'loeschen',
  'entferne',
  'entfernen',
  'papierkorb',
  'vernichten',
]);

const DESTRUCTIVE_TARGET_RE =
  /(?<![\p{L}\p{N}_])(?:to|into|in|nach|in\s+den)\s+(?:the\s+)?(?:trash|bin|garbage|papierkorb)(?![\p{L}\p{N}_])/iu;

const MOVE_VERB_RE = wordRegex([
  'move',
  'verschiebe',
  'verschieben',
  'put',
  'send',
  'sort',
  'sortiere',
  'sortieren',
  'lege',
  'packe',
  'classify',
  'kategorisiere',
]);

const MOVE_TO_ARCHIVE_RE =
  /(?<![\p{L}\p{N}_])(?:to|into|in|nach|ins)\s+(?:the\s+|das\s+)?(?:archive|archiv)(?![\p{L}\p{N}_])/iu;

const MARK_READ_RE = new RegExp(
  [
    '(?<![\\p{L}\\p{N}_])mark(?:\\s+.+?)?\\s+(?:as\\s+)?read(?![\\p{L}\\p{N}_])',
    '(?<![\\p{L}\\p{N}_])als\\s+gelesen\\s+markieren(?![\\p{L}\\p{N}_])',
    '(?<![\\p{L}\\p{N}_])gelesen\\s+markieren(?![\\p{L}\\p{N}_])',
    '(?<![\\p{L}\\p{N}_])als\\s+gelesen(?![\\p{L}\\p{N}_])',
    '(?<![\\p{L}\\p{N}_])gelesen(?![\\p{L}\\p{N}_])',
  ].join('|'),
  'iu',
);

const ARCHIVE_RE = wordRegex([
  'auto-archive',
  'auto archive',
  'archive',
  'archiviere',
  'archivieren',
  'clean up',
  'cleanup',
  'aufräumen',
  'aufraeumen',
  'räume auf',
  'raeume auf',
]);

const STAR_RE = wordRegex([
  'star',
  'flag',
  'highlight',
  'markiere',
  'markieren',
  'mit stern',
  'stern',
  'wichtig',
  'important',
  'hervorheben',
  'hebe hervor',
]);

const UNREAD_RE = wordRegex([
  'unread',
  'ungelesene',
  'ungelesenen',
  'ungelesener',
  'ungelesenes',
  'ungelesen',
]);

const TARGET_BUCKET_PATTERN = buildWordAlternation(TARGET_BUCKET_ALIASES.map(([alias]) => alias));
const TARGET_BUCKET_MAP = new Map<string, string>(TARGET_BUCKET_ALIASES);

const STRONG_TARGET_BUCKET_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:to|into|nach|ins|zu)\\s+(?:the\\s+|den\\s+|die\\s+|das\\s+)?(${TARGET_BUCKET_PATTERN})(?:\\s+(?:stack|bucket|folder|ordner|stapel))?(?![\\p{L}\\p{N}_])`,
  'giu',
);

const IN_TARGET_BUCKET_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])in\\s+(?:the\\s+|den\\s+|die\\s+|das\\s+)?(${TARGET_BUCKET_PATTERN})(?:\\s+(?:stack|bucket|folder|ordner|stapel))?(?![\\p{L}\\p{N}_])`,
  'giu',
);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

function removeRange(text: string, start: number, length: number): string {
  const before = text.slice(0, start).trimEnd();
  const after = text.slice(start + length).trimStart();
  if (!before) return after;
  if (!after) return before;
  return `${before} ${after}`;
}

function parseNumericAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  if (/^\d{1,3}(?:[.,]\d{3})+$/.test(trimmed)) {
    normalized = trimmed.replace(/[.,]/g, '');
  } else {
    normalized = trimmed.replace(',', '.');
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

function extractSubjectContains(working: string): { value?: string; remaining: string } {
  const quotedPatterns = [
    /(?<![\p{L}\p{N}_])(?:(?:with|mit)\s+)?(?:subject|betreff)\s*(?:contains?|containing|matching|matches|has|with|enthält|enthaelt|mit|:)?\s*["'„«]([^"'“»]+)["'“»]/iu,
  ];
  for (const re of quotedPatterns) {
    const match = re.exec(working);
    if (match?.[1]) {
      const val = match[1].trim();
      if (val) {
        return { value: val, remaining: removeRange(working, match.index, match[0].length) };
      }
    }
  }

  const unquotedRe =
    /(?<![\p{L}\p{N}_])(?:(?:with|mit)\s+)?(?:subject\s+(?:contains?|containing|matching|matches|:)|betreff\s*(?:enthält|enthaelt|:))\s+([^\s,;]+)/iu;
  const unquotedMatch = unquotedRe.exec(working);
  if (unquotedMatch?.[1]) {
    const val = unquotedMatch[1].replace(/[.,;:!?]+$/, '').trim();
    if (val) {
      return {
        value: val,
        remaining: removeRange(working, unquotedMatch.index, unquotedMatch[0].length),
      };
    }
  }

  return { remaining: working };
}

function extractTargetBucket(working: string): { bucket?: string; remaining: string } {
  const strongMatches = [...working.matchAll(STRONG_TARGET_BUCKET_RE)];
  const chosen =
    strongMatches.length > 0
      ? strongMatches[strongMatches.length - 1]
      : [...working.matchAll(IN_TARGET_BUCKET_RE)].at(-1);

  if (!chosen?.[1] || chosen.index === undefined) {
    return { remaining: working };
  }

  const bucket = TARGET_BUCKET_MAP.get(chosen[1].toLowerCase());
  if (!bucket) {
    return { remaining: working };
  }

  return {
    bucket,
    remaining: removeRange(working, chosen.index, chosen[0].length),
  };
}

function extractSenderContains(working: string): { value?: string; remaining: string } {
  const quotedRe = /(?<![\p{L}\p{N}_])(?:from|von)\s+["'„«]([^"'“»]+)["'“»]/iu;
  const quotedMatch = quotedRe.exec(working);
  if (quotedMatch?.[1]) {
    const val = quotedMatch[1].trim().replace(/^@/, '');
    if (val) {
      return {
        value: val,
        remaining: removeRange(working, quotedMatch.index, quotedMatch[0].length),
      };
    }
  }

  const unquotedRe = /(?<![\p{L}\p{N}_])(?:from|von)\s+(@?[^\s,;]+)/iu;
  const unquotedMatch = unquotedRe.exec(working);
  if (unquotedMatch?.[1]) {
    const cleaned = unquotedMatch[1]
      .replace(/^@/, '')
      .replace(/[.,;:!?]+$/, '')
      .trim();
    if (cleaned && !SENDER_STOPWORDS.has(cleaned.toLowerCase())) {
      return {
        value: cleaned,
        remaining: removeRange(working, unquotedMatch.index, unquotedMatch[0].length),
      };
    }
  }

  return { remaining: working };
}

function extractOlderThanDays(working: string): { value?: number; remaining: string } {
  const patterns = [
    /(?<![\p{L}\p{N}_])(?:older\s+than|älter\s+als|aelter\s+als|more\s+than|mehr\s+als|after|nach|über|ueber|over|>=|>)\s*(\d+)\s*(days?|d|tage?n?|weeks?|w|wochen?|months?|mo|monate?n?)(?![\p{L}\p{N}_])(?:\s*(?:old|alt)(?![\p{L}\p{N}_]))?/iu,
    /(?<![\p{L}\p{N}_])(\d+)\s*(days?|tage?n?|weeks?|wochen?|months?|monate?n?)\s*(?:old|alt)(?![\p{L}\p{N}_])/iu,
  ];

  for (const re of patterns) {
    const match = re.exec(working);
    if (!match?.[1] || !match[2]) continue;
    const count = Number(match[1]);
    if (!Number.isFinite(count) || count <= 0) continue;

    const unit = match[2].toLowerCase();
    let multiplier = 1;
    if (unit === 'w' || unit.startsWith('week') || unit.startsWith('woche')) {
      multiplier = 7;
    } else if (unit === 'mo' || unit.startsWith('month') || unit.startsWith('monat')) {
      multiplier = 30;
    }

    return {
      value: count * multiplier,
      remaining: removeRange(working, match.index, match[0].length),
    };
  }

  return { remaining: working };
}

function extractMinAmount(working: string): { value?: number; remaining: string } {
  const prefixCurrencyRe =
    /(?:(?<![\p{L}\p{N}_])(?:over|above|more\s+than|at\s+least|über|ueber|ab|mehr\s+als|mindestens)(?![\p{L}\p{N}_])|>=|>)\s*(?:€|\$|£|(?:eur|usd|gbp|chf)(?![\p{L}\p{N}_]))\s*(\d+(?:[.,]\d{1,3})?)/iu;
  const prefixMatch = prefixCurrencyRe.exec(working);
  if (prefixMatch?.[1]) {
    const parsed = parseNumericAmount(prefixMatch[1]);
    if (parsed !== null) {
      return {
        value: parsed,
        remaining: removeRange(working, prefixMatch.index, prefixMatch[0].length),
      };
    }
  }

  const suffixCurrencyRe =
    /(?:(?<![\p{L}\p{N}_])(?:over|above|more\s+than|at\s+least|über|ueber|ab|mehr\s+als|mindestens)(?![\p{L}\p{N}_])|>=|>)\s*(\d+(?:[.,]\d{1,3})?)\s*(?:€|\$|£|(?:eur(?:os?)?|usd|gbp|chf|dollars?|pounds?)(?![\p{L}\p{N}_]))/iu;
  const suffixMatch = suffixCurrencyRe.exec(working);
  if (suffixMatch?.[1]) {
    const parsed = parseNumericAmount(suffixMatch[1]);
    if (parsed !== null) {
      return {
        value: parsed,
        remaining: removeRange(working, suffixMatch.index, suffixMatch[0].length),
      };
    }
  }

  return { remaining: working };
}

function extractExtractionKind(working: string): { kind?: ExtractionKind; remaining: string } {
  for (const [kind, aliases] of EXTRACTION_KIND_PATTERNS) {
    const re = wordRegex(aliases);
    const match = re.exec(working);
    if (match) {
      return {
        kind,
        remaining: removeRange(working, match.index, match[0].length),
      };
    }
  }
  return { remaining: working };
}

function extractSourceBucket(working: string): string | undefined {
  for (const [alias, bucket] of SOURCE_BUCKET_ALIASES) {
    const re = wordRegex([alias]);
    if (re.test(working)) {
      return bucket;
    }
  }
  return undefined;
}

export function hasAnyCondition(conditions: AgentRuleConditions): boolean {
  return Boolean(
    conditions.bucket ||
      conditions.senderContains ||
      conditions.subjectContains ||
      (conditions.olderThanDays != null && conditions.olderThanDays > 0) ||
      (conditions.minAmount != null && conditions.minAmount > 0) ||
      conditions.extractionKind ||
      conditions.unreadOnly,
  );
}

function buildRuleExplanationAndName(
  actionType: AgentRuleActionType,
  targetBucket: string | null | undefined,
  conditions: AgentRuleConditions,
): { name: string; explanation: string } {
  const parts: string[] = [];
  if (conditions.unreadOnly) {
    parts.push('unread');
  }

  if (conditions.extractionKind && conditions.bucket) {
    parts.push(
      `${BUCKET_NOUN_LABELS[conditions.bucket] ?? conditions.bucket} ${EXTRACTION_KIND_LABELS[conditions.extractionKind]} threads`,
    );
  } else if (conditions.extractionKind) {
    parts.push(`${EXTRACTION_KIND_LABELS[conditions.extractionKind]} threads`);
  } else if (conditions.bucket) {
    parts.push(`${BUCKET_NOUN_LABELS[conditions.bucket] ?? conditions.bucket} threads`);
  } else {
    parts.push('threads');
  }

  if (conditions.senderContains) {
    parts.push(`from ${conditions.senderContains}`);
  }
  if (conditions.subjectContains) {
    parts.push(`with subject "${conditions.subjectContains}"`);
  }
  if (conditions.minAmount != null) {
    parts.push(`over ${conditions.minAmount}`);
  }
  if (conditions.olderThanDays != null) {
    const unit = conditions.olderThanDays === 1 ? 'day' : 'days';
    parts.push(`older than ${conditions.olderThanDays} ${unit}`);
  }

  const targetPhrase = parts.join(' ');
  let explanation: string;
  switch (actionType) {
    case 'archive':
      explanation = `Archive ${targetPhrase}`;
      break;
    case 'mark_read':
      explanation = `Mark ${targetPhrase} as read`;
      break;
    case 'star':
      explanation = `Star ${targetPhrase}`;
      break;
    case 'move_bucket':
      explanation = `Move ${targetPhrase} to ${targetBucket ?? 'other'}`;
      break;
  }

  const name =
    explanation.length <= MAX_RULE_NAME_LENGTH
      ? explanation
      : `${explanation.slice(0, MAX_RULE_NAME_LENGTH - 1).trimEnd()}…`;

  return { name, explanation };
}

export function parseAgentRulePrompt(prompt: string): ParsedAgentRule | { error: string } {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { error: 'Please enter a rule instruction.' };
  }

  // Safety guardrail: NEVER allow destructive actions in automated rules.
  if (DESTRUCTIVE_RE.test(trimmed) || DESTRUCTIVE_TARGET_RE.test(trimmed)) {
    return {
      error: 'Automated rules cannot delete or trash emails for safety. Use archive instead.',
    };
  }

  const conditions: AgentRuleConditions = {};
  let working = trimmed;

  // 1. Extract subject filter first so quoted subject words do not interfere with actions/buckets.
  const subjectRes = extractSubjectContains(working);
  if (subjectRes.value) {
    conditions.subjectContains = subjectRes.value;
    working = subjectRes.remaining;
  }

  // 2. Determine action type (and target bucket for move_bucket).
  let actionType: AgentRuleActionType | null = null;
  let targetBucket: string | null = null;

  if (MOVE_VERB_RE.test(working)) {
    if (MOVE_TO_ARCHIVE_RE.test(working)) {
      actionType = 'archive';
      working = working.replace(MOVE_TO_ARCHIVE_RE, ' ').trim();
    } else {
      const targetRes = extractTargetBucket(working);
      if (targetRes.bucket && VALID_BUCKETS.has(targetRes.bucket)) {
        actionType = 'move_bucket';
        targetBucket = targetRes.bucket;
        working = targetRes.remaining;
      } else {
        return {
          error:
            'Could not determine the destination stack. Supported stacks: personal, newsletters, notifications, receipts, marketing, social, other.',
        };
      }
    }
  } else if (MARK_READ_RE.test(working)) {
    actionType = 'mark_read';
  } else if (ARCHIVE_RE.test(working)) {
    actionType = 'archive';
  } else if (STAR_RE.test(working)) {
    actionType = 'star';
  }

  if (!actionType) {
    return {
      error:
        'Could not understand the action. Try starting with "Archive", "Mark as read", "Star", or "Move ... to <stack>".',
    };
  }

  // 3. Extract sender before bucket/kind so sender domains like `newsletter@foo.com` don't set bucket.
  const senderRes = extractSenderContains(working);
  if (senderRes.value) {
    conditions.senderContains = senderRes.value;
    working = senderRes.remaining;
  }

  // 4. Extract age condition before amount so `über 14 Tage` is parsed as days, not currency.
  const olderRes = extractOlderThanDays(working);
  if (olderRes.value != null) {
    conditions.olderThanDays = olderRes.value;
    working = olderRes.remaining;
  }

  // 5. Extract minimum amount condition.
  const amountRes = extractMinAmount(working);
  if (amountRes.value != null) {
    conditions.minAmount = amountRes.value;
    working = amountRes.remaining;
  }

  // 6. Extract unread filter.
  if (UNREAD_RE.test(working)) {
    conditions.unreadOnly = true;
    working = working.replace(UNREAD_RE, ' ').trim();
  }

  // 7. Extract structured extraction kind (otp, invoice, delivery, followup).
  const kindRes = extractExtractionKind(working);
  if (kindRes.kind) {
    conditions.extractionKind = kindRes.kind;
    working = kindRes.remaining;
  }

  // 8. Extract source bucket.
  const sourceBucket = extractSourceBucket(working);
  if (sourceBucket) {
    conditions.bucket = sourceBucket;
  }

  // Guardrail: refuse overly broad rules without at least one concrete condition.
  if (!hasAnyCondition(conditions)) {
    return {
      error:
        'Rule is too broad: add at least one condition (e.g. a stack like marketing/newsletters, sender, subject, age, amount, unread status, or type like invoices/OTP).',
    };
  }

  const { name, explanation } = buildRuleExplanationAndName(actionType, targetBucket, conditions);

  return {
    name,
    conditions,
    actionType,
    targetBucket,
    explanation,
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function isAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

export function findMatchingThreadsForRule(
  db: MailDatabase,
  conditions: AgentRuleConditions,
  now = Date.now(),
): MatchedRuleThread[] {
  if (!hasAnyCondition(conditions)) {
    return [];
  }

  const whereClauses: string[] = [];
  const params: Array<string | number> = [];

  if (conditions.bucket) {
    whereClauses.push('t.bucket = ?');
    params.push(conditions.bucket);
  }

  let postFilterSender: string | null = null;
  if (conditions.senderContains) {
    const needle = conditions.senderContains.trim().toLowerCase();
    if (needle) {
      if (isAscii(needle)) {
        const pattern = `%${escapeLike(needle)}%`;
        whereClauses.push(
          `(LOWER(lm.from_addr) LIKE ? ESCAPE '\\' OR LOWER(lm.from_name) LIKE ? ESCAPE '\\')`,
        );
        params.push(pattern, pattern);
      } else {
        postFilterSender = needle;
      }
    }
  }

  let postFilterSubject: string | null = null;
  if (conditions.subjectContains) {
    const needle = conditions.subjectContains.trim().toLowerCase();
    if (needle) {
      if (isAscii(needle)) {
        const pattern = `%${escapeLike(needle)}%`;
        whereClauses.push(`LOWER(t.subject) LIKE ? ESCAPE '\\'`);
        params.push(pattern);
      } else {
        postFilterSubject = needle;
      }
    }
  }

  if (conditions.olderThanDays != null && conditions.olderThanDays > 0) {
    const cutoff = now - conditions.olderThanDays * MS_PER_DAY;
    whereClauses.push('t.last_date <= ?');
    params.push(cutoff);
  }

  if (conditions.extractionKind) {
    whereClauses.push('te.kind = ?');
    params.push(conditions.extractionKind);
  }

  if (conditions.minAmount != null && conditions.minAmount > 0) {
    whereClauses.push('te.amount_value IS NOT NULL AND te.amount_value >= ?');
    params.push(conditions.minAmount);
  }

  if (conditions.unreadOnly) {
    whereClauses.push('t.unread_count > 0');
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const sql = `
    WITH latest_msg AS (
      SELECT
        t.id AS thread_id,
        COALESCE(
          (
            SELECT m.from_addr
            FROM messages m
            WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0
            ORDER BY m.date DESC, m.id DESC
            LIMIT 1
          ),
          ''
        ) AS from_addr,
        COALESCE(
          (
            SELECT m.from_name
            FROM messages m
            WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0
            ORDER BY m.date DESC, m.id DESC
            LIMIT 1
          ),
          ''
        ) AS from_name
      FROM threads t
      WHERE EXISTS (
        SELECT 1 FROM messages m
        WHERE m.thread_id = t.id AND m.in_inbox = 1 AND m.is_draft = 0
      )
    )
    SELECT
      t.id,
      t.subject,
      lm.from_name AS fromName,
      lm.from_addr AS fromAddr,
      t.bucket,
      t.last_date AS lastDate
    FROM threads t
    JOIN latest_msg lm ON lm.thread_id = t.id
    LEFT JOIN thread_extractions te ON te.thread_id = t.id
    ${whereSql}
    ORDER BY t.last_date DESC, t.id DESC
  `;

  const rows = db.prepare(sql).all(...params) as MatchedRuleThread[];

  const filtered = rows.filter((row) => {
    if (
      postFilterSender &&
      !row.fromAddr.toLowerCase().includes(postFilterSender) &&
      !row.fromName.toLowerCase().includes(postFilterSender)
    ) {
      return false;
    }
    if (postFilterSubject && !row.subject.toLowerCase().includes(postFilterSubject)) {
      return false;
    }
    return true;
  });

  return filtered.map((row) => ({
    id: row.id,
    subject: row.subject || '(No subject)',
    fromName: row.fromName,
    fromAddr: row.fromAddr,
    bucket: row.bucket,
    lastDate: row.lastDate,
  }));
}

function rowToAgentRule(row: AgentRuleRow): AgentRule {
  let conditions: AgentRuleConditions = {};
  try {
    conditions = JSON.parse(row.conditions_json) as AgentRuleConditions;
  } catch {
    conditions = {};
  }
  return {
    id: row.id,
    name: row.name,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    conditions,
    actionType: row.action_type as AgentRuleActionType,
    targetBucket: row.target_bucket ?? null,
    lastRunAt: row.last_run_at ?? null,
    totalAffected: row.total_affected,
    createdAt: row.created_at,
  };
}

function getAgentRule(db: MailDatabase, ruleId: number): AgentRule | null {
  const row = db.prepare('SELECT * FROM agent_rules WHERE id = ?').get(ruleId) as
    | AgentRuleRow
    | undefined;
  return row ? rowToAgentRule(row) : null;
}

export function listAgentRules(db: MailDatabase): AgentRule[] {
  const rows = db
    .prepare('SELECT * FROM agent_rules ORDER BY created_at DESC, id DESC')
    .all() as AgentRuleRow[];
  return rows.map(rowToAgentRule);
}

export function previewAgentRule(
  db: MailDatabase,
  prompt: string,
  now = Date.now(),
): AgentRulePreview {
  const parsed = parseAgentRulePrompt(prompt);
  if ('error' in parsed) {
    return {
      name: '',
      conditions: {},
      actionType: 'archive',
      targetBucket: null,
      explanation: '',
      matchedCount: 0,
      sampleThreads: [],
      error: parsed.error,
    };
  }

  const matched = findMatchingThreadsForRule(db, parsed.conditions, now);
  return {
    name: parsed.name,
    conditions: parsed.conditions,
    actionType: parsed.actionType,
    targetBucket: parsed.targetBucket ?? null,
    explanation: parsed.explanation,
    matchedCount: matched.length,
    sampleThreads: matched.slice(0, PREVIEW_SAMPLE_LIMIT),
  };
}

export function createAgentRule(
  db: MailDatabase,
  prompt: string,
): { rule?: AgentRule; error?: string } {
  const parsed = parseAgentRulePrompt(prompt);
  if ('error' in parsed) {
    return { error: parsed.error };
  }

  const createdAt = Date.now();
  const info = db
    .prepare(
      `INSERT INTO agent_rules (
         name, prompt, enabled, conditions_json, action_type, target_bucket, last_run_at, total_affected, created_at
       ) VALUES (?, ?, 1, ?, ?, ?, NULL, 0, ?)`,
    )
    .run(
      parsed.name,
      prompt.trim(),
      JSON.stringify(parsed.conditions),
      parsed.actionType,
      parsed.targetBucket ?? null,
      createdAt,
    );

  const rule = getAgentRule(db, Number(info.lastInsertRowid));
  if (!rule) {
    return { error: 'Failed to load created rule.' };
  }
  return { rule };
}

export function toggleAgentRule(
  db: MailDatabase,
  ruleId: number,
  enabled: boolean,
): AgentRule | null {
  const info = db
    .prepare('UPDATE agent_rules SET enabled = ? WHERE id = ?')
    .run(enabled ? 1 : 0, ruleId);
  if (info.changes === 0) {
    return null;
  }
  return getAgentRule(db, ruleId);
}

export function deleteAgentRule(db: MailDatabase, ruleId: number): void {
  db.prepare('DELETE FROM agent_rules WHERE id = ?').run(ruleId);
}

function maybeUpsertSenderOverride(
  db: MailDatabase,
  senderContains: string | null | undefined,
  targetBucket: string,
): void {
  if (!senderContains) return;
  const cleaned = senderContains.trim().toLowerCase().replace(/^@/, '');
  if (!cleaned) return;

  if (EMAIL_RE.test(cleaned)) {
    upsertStackOverride(db, { matchKind: 'address', matchValue: cleaned, bucket: targetBucket });
  } else if (DOMAIN_RE.test(cleaned)) {
    upsertStackOverride(db, { matchKind: 'domain', matchValue: cleaned, bucket: targetBucket });
  }
}

function buildRunSummary(
  actionType: AgentRuleActionType,
  targetBucket: string | null | undefined,
  matchedCount: number,
  affectedCount: number,
): string {
  if (matchedCount === 0) {
    return 'No matching inbox threads';
  }
  if (affectedCount === 0) {
    return `Matched ${matchedCount} ${matchedCount === 1 ? 'thread' : 'threads'}, none needed changes`;
  }
  const noun = affectedCount === 1 ? 'thread' : 'threads';
  switch (actionType) {
    case 'archive':
      return `Archived ${affectedCount} ${noun}`;
    case 'mark_read':
      return `Marked ${affectedCount} ${noun} as read`;
    case 'star':
      return `Starred ${affectedCount} ${noun}`;
    case 'move_bucket':
      return `Moved ${affectedCount} ${noun} to ${targetBucket ?? 'other'}`;
  }
}

export function runAgentRule(
  db: MailDatabase,
  ruleId: number,
  deps: RunAgentRuleDeps = {},
): AgentRuleRunResult {
  const rule = getAgentRule(db, ruleId);
  if (!rule) {
    return {
      ruleId,
      matchedCount: 0,
      affectedCount: 0,
      summary: 'Rule not found',
    };
  }

  const now = deps.now ?? Date.now();
  const matched = findMatchingThreadsForRule(db, rule.conditions, now);
  const matchedCount = matched.length;
  const ids = matched.map((t) => t.id);

  let affectedCount = 0;

  if (rule.actionType === 'archive') {
    if (ids.length > 0) {
      if (deps.outbox) {
        affectedCount = deps.outbox.archiveThreads(ids).affectedThreads;
      } else {
        const tx = db.transaction(() => {
          const stmt = db.prepare(
            'UPDATE messages SET in_inbox = 0 WHERE thread_id = ? AND in_inbox = 1 AND is_draft = 0',
          );
          for (const id of ids) {
            if (stmt.run(id).changes > 0) {
              affectedCount += 1;
            }
          }
          recomputeThreadsUnreadCounts(db, ids);
        });
        tx();
      }
    }
  } else if (rule.actionType === 'mark_read') {
    if (ids.length > 0) {
      if (deps.outbox) {
        affectedCount = deps.outbox.markThreadsRead(ids, true).affectedThreads;
      } else {
        const tx = db.transaction(() => {
          const msgStmt = db.prepare(
            'UPDATE messages SET is_read = 1 WHERE thread_id = ? AND is_read = 0 AND is_draft = 0',
          );
          const threadStmt = db.prepare(
            'UPDATE threads SET unread_count = 0 WHERE id = ? AND unread_count > 0',
          );
          for (const id of ids) {
            const msgChanges = msgStmt.run(id).changes;
            const threadChanges = threadStmt.run(id).changes;
            if (msgChanges > 0 || threadChanges > 0) {
              affectedCount += 1;
            }
          }
        });
        tx();
      }
    }
  } else if (rule.actionType === 'star') {
    if (ids.length > 0) {
      if (deps.outbox) {
        affectedCount = deps.outbox.starThreads(ids, true).affectedThreads;
      } else {
        const tx = db.transaction(() => {
          const stmt = db.prepare(
            'UPDATE messages SET is_starred = 1 WHERE thread_id = ? AND is_starred = 0 AND is_draft = 0',
          );
          for (const id of ids) {
            if (stmt.run(id).changes > 0) {
              affectedCount += 1;
            }
          }
        });
        tx();
      }
    }
  } else if (rule.actionType === 'move_bucket' && rule.targetBucket) {
    const targetBucket = rule.targetBucket;
    const tx = db.transaction(() => {
      if (ids.length > 0) {
        const stmt = db.prepare(
          `UPDATE threads
           SET bucket = ?, bucket_source = 'user'
           WHERE id = ? AND (bucket != ? OR bucket_source != 'user')`,
        );
        for (const id of ids) {
          if (stmt.run(targetBucket, id, targetBucket).changes > 0) {
            affectedCount += 1;
          }
        }
      }
      maybeUpsertSenderOverride(db, rule.conditions.senderContains, targetBucket);
    });
    tx();
  }

  const summary = buildRunSummary(rule.actionType, rule.targetBucket, matchedCount, affectedCount);

  const auditTx = db.transaction(() => {
    db.prepare(
      `UPDATE agent_rules
       SET last_run_at = ?, total_affected = total_affected + ?
       WHERE id = ?`,
    ).run(now, affectedCount, ruleId);

    db.prepare(
      `INSERT INTO agent_rule_runs (rule_id, matched_count, affected_count, summary, ran_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(ruleId, matchedCount, affectedCount, summary, now);
  });
  auditTx();

  if (affectedCount > 0) {
    deps.onThreadsChanged?.('*');
  }

  return {
    ruleId,
    matchedCount,
    affectedCount,
    summary,
  };
}

export function runAllEnabledAgentRules(
  db: MailDatabase,
  deps: RunAgentRuleDeps = {},
): AgentRuleRunResult[] {
  const rows = db
    .prepare('SELECT id FROM agent_rules WHERE enabled = 1 ORDER BY id ASC')
    .all() as Array<{ id: number }>;

  return rows.map((row) => runAgentRule(db, row.id, deps));
}
