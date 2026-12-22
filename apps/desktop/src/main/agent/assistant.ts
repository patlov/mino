import type {
  AppSettings,
  AskInboxCitation,
  AskInboxResult,
  DraftReplyResult,
  ExtractionKind,
  ThreadExtraction,
} from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import type { SecretStore } from '../secrets.js';
import { getAppSettings, llmApiKeySecretName } from '../settings.js';

export interface ChatLlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatLlmResponse {
  text: string;
  model: string;
}

export interface CallChatLlmOptions {
  maxTokens?: number;
  temperature?: number;
  fetchImpl?: typeof fetch;
}

export interface AskInboxOptions {
  accountId?: string | null;
  fetchImpl?: typeof fetch;
  now?: number;
}

export interface DraftReplyOptions {
  instruction?: string;
  fetchImpl?: typeof fetch;
}

const CHAT_TIMEOUT_MS = 25_000;
const MAX_ASK_CITATIONS = 6;
const MAX_FTS_THREADS = 8;
const MAX_ASK_BODY_CHARS = 600;
const MAX_DRAFT_MESSAGES = 4;
const MAX_DRAFT_MSG_CHARS = 800;
const MAX_TONE_EXAMPLES = 3;
const MAX_TONE_CHARS = 200;

const STOP_WORDS: ReadonlySet<string> = new Set([
  // English stop words & question words
  'a',
  'about',
  'all',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'but',
  'by',
  'can',
  'check',
  'could',
  'did',
  'do',
  'does',
  'email',
  'emails',
  'find',
  'for',
  'from',
  'get',
  'got',
  'had',
  'has',
  'have',
  'he',
  'her',
  'here',
  'him',
  'his',
  'how',
  'in',
  'inbox',
  'into',
  'is',
  'it',
  'its',
  'mail',
  'mails',
  'many',
  'me',
  'message',
  'messages',
  'much',
  'my',
  'no',
  'not',
  'of',
  'on',
  'or',
  'our',
  'out',
  'please',
  'she',
  'should',
  'show',
  'some',
  'tell',
  'that',
  'the',
  'their',
  'them',
  'there',
  'these',
  'they',
  'this',
  'those',
  'thread',
  'threads',
  'time',
  'to',
  'us',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  // German stop words & question words
  'aber',
  'alle',
  'als',
  'am',
  'an',
  'auch',
  'auf',
  'aus',
  'bei',
  'bin',
  'bis',
  'bitte',
  'da',
  'das',
  'dein',
  'deine',
  'dem',
  'den',
  'der',
  'des',
  'dich',
  'die',
  'dir',
  'du',
  'durch',
  'ein',
  'eine',
  'einem',
  'einen',
  'einer',
  'er',
  'es',
  'euch',
  'finde',
  'für',
  'gegen',
  'hab',
  'habe',
  'haben',
  'hat',
  'hatte',
  'ich',
  'ihm',
  'ihn',
  'ihnen',
  'ihr',
  'ihre',
  'im',
  'ist',
  'kann',
  'können',
  'mein',
  'meine',
  'meinem',
  'meinen',
  'meiner',
  'mich',
  'mir',
  'mit',
  'nach',
  'nachricht',
  'nachrichten',
  'nicht',
  'noch',
  'oder',
  'ohne',
  'postfach',
  'sag',
  'schon',
  'sein',
  'seine',
  'sie',
  'sind',
  'suche',
  'über',
  'um',
  'und',
  'uns',
  'unser',
  'unsere',
  'unter',
  'viel',
  'viele',
  'von',
  'vor',
  'wann',
  'war',
  'waren',
  'warum',
  'was',
  'welche',
  'welchem',
  'welchen',
  'welcher',
  'welches',
  'wer',
  'werden',
  'wie',
  'wir',
  'wird',
  'wo',
  'zeig',
  'zeige',
  'zu',
  'zum',
  'zur',
]);

const INTENT_PATTERNS: ReadonlyArray<{ kind: ExtractionKind; pattern: RegExp }> = [
  {
    kind: 'invoice',
    pattern:
      /(?:€|\$)|\b(invoices?|bills?|receipts?|paid|pay|spent|spend|cost|costs|price|total|payment|payments|charge|charged|euro|eur|usd|rechnungen?|bezahlt|bezahlen|ausgegeben|kosten|betrag|zahlung|zahlungen|quittung|beleg)\b/i,
  },
  {
    kind: 'delivery',
    pattern:
      /\b(deliver(?:y|ies)|packages?|parcels?|ship(?:ping|ped|ment)?|track(?:ing)?|paket(?:e|s)?|lieferung(?:en)?|sendung(?:en)?|versand|versendet|zugestellt|dhl|hermes|dpd|ups|fedex|gls)\b/i,
  },
  {
    kind: 'otp',
    pattern:
      /\b(codes?|otps?|verif(?:y|ication)|2fa|mfa|pin|passcode|login\s*code|security\s*code|einmal[- ]?code|best[aä]tigungs[- ]?code|sicherheits[- ]?code|tan)\b/i,
  },
  {
    kind: 'followup',
    pattern:
      /\b(unanswered|waiting|follow[- ]?ups?|reply\s+needed|need(?:s)?\s+(?:a\s+)?reply|pending|respond|overdue|unbeantwortet|offen(?:e|en)?|warte(?:n|t|nd)?|antwort\s+n[oö]tig|nachfassen|zur[uü]ckschreiben)\b/i,
  },
];

// Generic words associated with structured intents or time windows (not specific vendors/entities)
const INTENT_GENERIC_WORDS: ReadonlySet<string> = new Set([
  'invoice',
  'invoices',
  'bill',
  'bills',
  'receipt',
  'receipts',
  'paid',
  'pay',
  'spent',
  'spend',
  'cost',
  'costs',
  'price',
  'total',
  'payment',
  'payments',
  'charge',
  'charged',
  'amount',
  'money',
  'euro',
  'eur',
  'usd',
  'rechnung',
  'rechnungen',
  'bezahlt',
  'bezahlen',
  'ausgegeben',
  'kosten',
  'betrag',
  'zahlung',
  'zahlungen',
  'quittung',
  'beleg',
  'delivery',
  'deliveries',
  'package',
  'packages',
  'parcel',
  'parcels',
  'ship',
  'shipping',
  'shipped',
  'shipment',
  'track',
  'tracking',
  'order',
  'orders',
  'status',
  'arrive',
  'arriving',
  'paket',
  'pakete',
  'lieferung',
  'lieferungen',
  'sendung',
  'sendungen',
  'versand',
  'versendet',
  'zugestellt',
  'code',
  'codes',
  'otp',
  'otps',
  'verify',
  'verification',
  '2fa',
  'mfa',
  'pin',
  'passcode',
  'login',
  'security',
  'einmal',
  'einmalcode',
  'bestätigungscode',
  'sicherheitscode',
  'tan',
  'unanswered',
  'waiting',
  'followup',
  'followups',
  'follow',
  'up',
  'reply',
  'needed',
  'need',
  'needs',
  'pending',
  'respond',
  'overdue',
  'open',
  'unbeantwortet',
  'offen',
  'offene',
  'offenen',
  'warte',
  'warten',
  'wartet',
  'antwort',
  'nötig',
  'nachfassen',
  'zurückschreiben',
  'today',
  'yesterday',
  'week',
  'month',
  'year',
  'recent',
  'latest',
  'last',
  'current',
  'heute',
  'gestern',
  'woche',
  'monat',
  'jahr',
  'letzte',
  'letzten',
  'aktuell',
  'aktuelle',
  'gesamt',
]);

const GERMAN_WORD_REGEX =
  /\b(hallo|guten|vielen|danke|bitte|liebe|lieber|grüße|gruß|viele|was|wie|wo|wer|wann|warum|welche|welcher|welches|habe|hab|ich|mein|meine|meinen|meiner|meinem|mir|mich|ist|sind|war|für|von|mit|über|nicht|noch|schon|heute|morgen|gestern|rechnung|rechnungen|bezahlt|paket|pakete|lieferung|einmal|bestätigungscode|unbeantwortet|warte|antwort|nachricht|deine|ihre|unsere|können|könnten|würde|möchte|gerne|treffen|termin|wochenende|bis|bald)\b/gi;

const ENGLISH_WORD_REGEX =
  /\b(hi|hello|hey|thanks|thank|please|best|regards|cheers|what|how|where|who|when|why|which|did|does|have|has|had|my|your|our|is|are|was|were|for|from|with|about|not|still|today|tomorrow|yesterday|invoice|invoices|paid|pay|package|delivery|verification|code|unanswered|waiting|reply|message|email|could|would|should|let|meet|weekend|soon)\b/gi;

/**
 * Detect whether a text is predominantly German or English.
 */
export function detectLanguage(text: string): 'de' | 'en' {
  const sample = text.trim();
  if (!sample) return 'en';

  const umlautMatches = sample.match(/[äöüßÄÖÜ]/g)?.length ?? 0;
  const deWordMatches = sample.match(GERMAN_WORD_REGEX)?.length ?? 0;
  const enWordMatches = sample.match(ENGLISH_WORD_REGEX)?.length ?? 0;

  const deScore = deWordMatches + umlautMatches * 2;
  const enScore = enWordMatches;

  if (deScore >= 2 && deScore >= enScore) return 'de';
  if (deScore >= 1 && enScore === 0) return 'de';
  return 'en';
}

function stripThinkingTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/**
 * Call a configured generative chat LLM (`ollama`, `anthropic`, `openai`, or `custom`).
 * Cleanly returns `null` when LLM is disabled, misconfigured, or set to a decision-only
 * provider (`ollama-decision`, `jev`) so callers can seamlessly use deterministic local fallback.
 */
export async function callChatLlm(
  settings: AppSettings,
  apiKey: string | null,
  messages: ChatLlmMessage[],
  opts: CallChatLlmOptions = {},
): Promise<ChatLlmResponse | null> {
  if (!settings.llmEnabled) return null;

  // Decision-only providers (/v1/systemone) only support fixed-choice classification, not freeform chat.
  if (settings.llmProvider === 'ollama-decision' || settings.llmProvider === 'jev') {
    return null;
  }

  const endpoint = settings.llmEndpoint.trim();
  const model = settings.llmModel.trim();
  if (!endpoint || !model) return null;

  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxTokens = opts.maxTokens ?? 450;
  const temperature = opts.temperature ?? 0.2;
  const trimmedKey = apiKey?.trim() || null;

  try {
    const signal = AbortSignal.timeout(CHAT_TIMEOUT_MS);

    if (settings.llmProvider === 'ollama') {
      const isQwen3 = /qwen3/i.test(model);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (trimmedKey) {
        headers.authorization = `Bearer ${trimmedKey}`;
      }
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        signal,
        headers,
        body: JSON.stringify({
          model,
          stream: false,
          ...(isQwen3 ? { think: false } : {}),
          options: {
            temperature,
            num_predict: maxTokens,
          },
          messages,
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        message?: { content?: string };
        response?: string;
      };
      const text = stripThinkingTags(data.message?.content ?? data.response ?? '');
      return text ? { text, model } : null;
    }

    if (settings.llmProvider === 'anthropic') {
      if (!trimmedKey) return null;
      const systemParts = messages
        .filter((m) => m.role === 'system')
        .map((m) => m.content.trim())
        .filter(Boolean);
      const chatMessages = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role, content: m.content }));
      if (chatMessages.length === 0) return null;

      const res = await fetchImpl(endpoint, {
        method: 'POST',
        signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': trimmedKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          temperature,
          ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
          messages: chatMessages,
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
      };
      const text = (data.content ?? [])
        .filter((block) => block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text ?? '')
        .join('\n')
        .trim();
      return text ? { text, model } : null;
    }

    // OpenAI or OpenAI-compatible custom endpoint
    if (settings.llmProvider === 'openai' && !trimmedKey) {
      return null;
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (trimmedKey) {
      headers.authorization = `Bearer ${trimmedKey}`;
    }
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal,
      headers,
      body: JSON.stringify({
        model,
        temperature,
        max_tokens: maxTokens,
        messages,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = stripThinkingTags(data.choices?.[0]?.message?.content ?? '');
    return text ? { text, model } : null;
  } catch {
    return null;
  }
}

/**
 * Extract meaningful keywords from a natural-language EN/DE question for FTS5 retrieval.
 */
function extractKeywords(question: string): string[] {
  const rawTokens = question.match(/[\p{L}\p{N}]+/gu) ?? [];
  const normalized = Array.from(
    new Set(rawTokens.map((t) => t.toLowerCase()).filter((t) => t.length >= 2)),
  );
  if (normalized.length === 0) return [];

  const filtered = normalized.filter((t) => !STOP_WORDS.has(t));
  const chosen = filtered.length > 0 ? filtered : normalized;
  return chosen.slice(0, 8);
}

function buildSafeFtsOrQuery(keywords: string[]): string | null {
  const parts: string[] = [];
  for (const kw of keywords) {
    const cleaned = kw.replace(/[^\p{L}\p{N}]/gu, '');
    if (cleaned.length < 2) continue;
    const escaped = cleaned.replace(/"/g, '""');
    parts.push(`"${escaped}"*`);
  }
  if (parts.length === 0) return null;
  return parts.join(' OR ');
}

function detectIntents(question: string): ExtractionKind[] {
  const intents: ExtractionKind[] = [];
  for (const { kind, pattern } of INTENT_PATTERNS) {
    if (pattern.test(question)) {
      intents.push(kind);
    }
  }
  return intents;
}

interface RetrievedThread {
  threadId: number;
  subject: string;
  fromName: string;
  fromAddr: string;
  date: number;
  snippet: string;
  bodyText: string;
  bucket: string;
  unreadCount: number;
  extraction: ThreadExtraction | null;
  ftsRank: number | null;
  fromIntent: boolean;
}

interface RawHydratedThreadRow {
  threadId: number;
  subject: string;
  date: number;
  bucket: string;
  unreadCount: number;
  fromName: string | null;
  fromAddr: string | null;
  snippet: string | null;
  bodyText: string | null;
  extKind: ExtractionKind | null;
  extLabel: string | null;
  extCode: string | null;
  extAmountValue: number | null;
  extAmountCurrency: string | null;
  extDueDate: string | null;
  extVendor: string | null;
  extCarrier: string | null;
  extTrackingNumber: string | null;
  extTrackingUrl: string | null;
  extStatus: string | null;
  extFollowupDirection: 'awaiting_reply' | 'needs_your_reply' | null;
  extWaitingDays: number | null;
  extUpdatedAt: number | null;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function hydrateRetrievedThreads(
  db: MailDatabase,
  threadIds: number[],
  matchedMessageTextByThread: Map<number, string>,
): Map<number, RetrievedThread> {
  const map = new Map<number, RetrievedThread>();
  if (threadIds.length === 0) return map;

  const placeholders = threadIds.map(() => '?').join(', ');
  const sql = `
    SELECT
      t.id AS threadId,
      t.subject AS subject,
      t.last_date AS date,
      t.bucket AS bucket,
      t.unread_count AS unreadCount,
      COALESCE(
        (SELECT m.from_name FROM messages m WHERE m.thread_id = t.id AND m.is_sent = 0 ORDER BY m.date DESC, m.id DESC LIMIT 1),
        (SELECT m.from_name FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1)
      ) AS fromName,
      COALESCE(
        (SELECT m.from_addr FROM messages m WHERE m.thread_id = t.id AND m.is_sent = 0 ORDER BY m.date DESC, m.id DESC LIMIT 1),
        (SELECT m.from_addr FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1)
      ) AS fromAddr,
      (SELECT m.snippet FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS snippet,
      (SELECT COALESCE(NULLIF(TRIM(m.body_text), ''), m.snippet) FROM messages m WHERE m.thread_id = t.id ORDER BY m.date DESC, m.id DESC LIMIT 1) AS bodyText,
      te.kind AS extKind,
      te.label AS extLabel,
      te.code AS extCode,
      te.amount_value AS extAmountValue,
      te.amount_currency AS extAmountCurrency,
      te.due_date AS extDueDate,
      te.vendor AS extVendor,
      te.carrier AS extCarrier,
      te.tracking_number AS extTrackingNumber,
      te.tracking_url AS extTrackingUrl,
      te.status AS extStatus,
      te.followup_direction AS extFollowupDirection,
      te.waiting_days AS extWaitingDays,
      te.updated_at AS extUpdatedAt
    FROM threads t
    LEFT JOIN thread_extractions te ON te.thread_id = t.id
    WHERE t.id IN (${placeholders})
  `;

  const rows = db.prepare(sql).all(...threadIds) as RawHydratedThreadRow[];
  for (const row of rows) {
    const extraction: ThreadExtraction | null = row.extKind
      ? {
          threadId: row.threadId,
          kind: row.extKind,
          label: row.extLabel ?? '',
          code: row.extCode,
          amountValue: row.extAmountValue,
          amountCurrency: row.extAmountCurrency,
          dueDate: row.extDueDate,
          vendor: row.extVendor,
          carrier: row.extCarrier,
          trackingNumber: row.extTrackingNumber,
          trackingUrl: row.extTrackingUrl,
          status: row.extStatus,
          followupDirection: row.extFollowupDirection,
          waitingDays: row.extWaitingDays,
          updatedAt: row.extUpdatedAt ?? 0,
        }
      : null;

    const preferredBody =
      matchedMessageTextByThread.get(row.threadId)?.trim() ||
      row.bodyText?.trim() ||
      row.snippet?.trim() ||
      '';

    map.set(row.threadId, {
      threadId: row.threadId,
      subject: row.subject || '(No subject)',
      fromName: row.fromName ?? '',
      fromAddr: row.fromAddr ?? '',
      date: row.date,
      snippet: (row.snippet?.trim() || collapseWhitespace(preferredBody).slice(0, 180)).trim(),
      bodyText: collapseWhitespace(preferredBody).slice(0, MAX_ASK_BODY_CHARS),
      bucket: row.bucket,
      unreadCount: row.unreadCount,
      extraction,
      ftsRank: null,
      fromIntent: false,
    });
  }

  return map;
}

function buildSearchableBlob(item: RetrievedThread): string {
  const parts = [
    item.subject,
    item.fromName,
    item.fromAddr,
    item.snippet,
    item.bodyText,
    item.extraction?.label ?? '',
    item.extraction?.vendor ?? '',
    item.extraction?.carrier ?? '',
    item.extraction?.status ?? '',
    item.extraction?.code ?? '',
    item.extraction?.trackingNumber ?? '',
  ];
  return parts.join(' ').toLowerCase();
}

function countKeywordHits(blob: string, keywords: string[]): number {
  let hits = 0;
  for (const kw of keywords) {
    if (blob.includes(kw)) hits += 1;
  }
  return hits;
}

function formatDateIso(timestampMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  return new Date(timestampMs).toISOString().slice(0, 10);
}

function formatCurrencyAmount(value: number, currency: string | null | undefined): string {
  const formatted = value.toFixed(2);
  const code = (currency ?? 'EUR').trim().toUpperCase();
  if (code === 'EUR' || code === '€') return `€${formatted}`;
  if (code === 'USD' || code === '$') return `$${formatted}`;
  if (code === 'GBP' || code === '£') return `£${formatted}`;
  return `${code} ${formatted}`;
}

function formatSenderDisplay(item: RetrievedThread): string {
  return item.fromName.trim() || item.fromAddr.trim() || 'Unknown sender';
}

function formatExtractionSummary(ext: ThreadExtraction): string {
  const parts: string[] = [ext.kind];
  if (ext.label) parts.push(`label=${ext.label}`);
  if (ext.vendor) parts.push(`vendor=${ext.vendor}`);
  if (ext.amountValue !== null && ext.amountValue !== undefined) {
    parts.push(`amount=${formatCurrencyAmount(ext.amountValue, ext.amountCurrency)}`);
  }
  if (ext.dueDate) parts.push(`dueDate=${ext.dueDate}`);
  if (ext.carrier) parts.push(`carrier=${ext.carrier}`);
  if (ext.status) parts.push(`status=${ext.status}`);
  if (ext.trackingNumber) parts.push(`tracking=${ext.trackingNumber}`);
  if (ext.code) parts.push(`code=${ext.code}`);
  if (ext.followupDirection) parts.push(`direction=${ext.followupDirection}`);
  if (ext.waitingDays !== null && ext.waitingDays !== undefined) {
    parts.push(`waitingDays=${ext.waitingDays}`);
  }
  return parts.join(' | ');
}

function buildLocalAskAnswer(
  threads: RetrievedThread[],
  intents: ExtractionKind[],
  lang: 'de' | 'en',
  now: number,
): string {
  const isDe = lang === 'de';
  const primaryIntent = intents[0] ?? null;

  if (primaryIntent === 'invoice') {
    const invoiceEntries = threads
      .map((item, idx) => ({ item, ref: idx + 1 }))
      .filter(({ item }) => item.extraction?.kind === 'invoice');

    if (invoiceEntries.length > 0) {
      const totalsByCurrency = new Map<string, number>();
      const lines = invoiceEntries.map(({ item, ref }) => {
        const ext = item.extraction;
        const vendor = ext?.vendor?.trim() || formatSenderDisplay(item);
        const amountStr =
          ext?.amountValue !== null && ext?.amountValue !== undefined
            ? formatCurrencyAmount(ext.amountValue, ext.amountCurrency)
            : ext?.label || (isDe ? 'Betrag unbekannt' : 'Amount not listed');
        if (ext?.amountValue !== null && ext?.amountValue !== undefined) {
          const cur = (ext.amountCurrency ?? 'EUR').trim().toUpperCase();
          totalsByCurrency.set(cur, (totalsByCurrency.get(cur) ?? 0) + ext.amountValue);
        }
        const duePart = ext?.dueDate
          ? isDe
            ? ` (fällig ${ext.dueDate})`
            : ` (due ${ext.dueDate})`
          : '';
        const datePart = formatDateIso(item.date);
        return `• ${vendor}: ${amountStr}${duePart}${datePart ? ` · ${datePart}` : ''} — "${item.subject}" [${ref}]`;
      });

      const header = isDe
        ? `${invoiceEntries.length === 1 ? '1 passende Rechnung' : `${invoiceEntries.length} passende Rechnungen`} gefunden:`
        : `Found ${invoiceEntries.length === 1 ? '1 matching invoice' : `${invoiceEntries.length} matching invoices`}:`;

      if (invoiceEntries.length > 1 && totalsByCurrency.size > 0) {
        const totals = Array.from(totalsByCurrency.entries())
          .map(([cur, sum]) => formatCurrencyAmount(sum, cur))
          .join(', ');
        const footer = isDe ? `Gesamt: ${totals}` : `Total: ${totals}`;
        return `${header}\n${lines.join('\n')}\n${footer}`;
      }
      return `${header}\n${lines.join('\n')}`;
    }
  }

  if (primaryIntent === 'delivery') {
    const deliveryEntries = threads
      .map((item, idx) => ({ item, ref: idx + 1 }))
      .filter(({ item }) => item.extraction?.kind === 'delivery');

    if (deliveryEntries.length > 0) {
      const lines = deliveryEntries.map(({ item, ref }) => {
        const ext = item.extraction;
        const carrier = ext?.carrier?.trim() || formatSenderDisplay(item);
        const status = ext?.status?.trim() || ext?.label || item.snippet;
        const trackingPart = ext?.trackingNumber
          ? isDe
            ? ` (Sendungsnr.: ${ext.trackingNumber})`
            : ` (tracking: ${ext.trackingNumber})`
          : '';
        const datePart = formatDateIso(item.date);
        return `• ${carrier}: ${status}${trackingPart}${datePart ? ` · ${datePart}` : ''} — "${item.subject}" [${ref}]`;
      });

      const header = isDe
        ? `${deliveryEntries.length === 1 ? '1 Lieferupdate' : `${deliveryEntries.length} Lieferupdates`} gefunden:`
        : `Found ${deliveryEntries.length === 1 ? '1 delivery update' : `${deliveryEntries.length} delivery updates`}:`;
      return `${header}\n${lines.join('\n')}`;
    }
  }

  if (primaryIntent === 'otp') {
    const otpEntries = threads
      .map((item, idx) => ({ item, ref: idx + 1 }))
      .filter(({ item }) => item.extraction?.kind === 'otp' && item.extraction.code);

    if (otpEntries.length > 0) {
      if (otpEntries.length === 1) {
        const only = otpEntries[0];
        if (only) {
          const sender = only.item.extraction?.vendor?.trim() || formatSenderDisplay(only.item);
          const code = only.item.extraction?.code ?? '';
          return isDe
            ? `Aktueller Bestätigungscode von ${sender}: ${code} — "${only.item.subject}" [${only.ref}]`
            : `Latest verification code from ${sender}: ${code} — "${only.item.subject}" [${only.ref}]`;
        }
      }

      const lines = otpEntries.map(({ item, ref }) => {
        const sender = item.extraction?.vendor?.trim() || formatSenderDisplay(item);
        const code = item.extraction?.code ?? item.extraction?.label ?? '';
        const datePart = formatDateIso(item.date);
        return `• ${sender}: ${code}${datePart ? ` · ${datePart}` : ''} — "${item.subject}" [${ref}]`;
      });
      const header = isDe
        ? `${otpEntries.length} Bestätigungscodes gefunden:`
        : `Found ${otpEntries.length} verification codes:`;
      return `${header}\n${lines.join('\n')}`;
    }
  }

  if (primaryIntent === 'followup') {
    const lines = threads.map((item, idx) => {
      const ref = idx + 1;
      const ext = item.extraction;
      const waitingDays =
        ext?.waitingDays ?? Math.max(0, Math.floor((now - item.date) / (24 * 60 * 60 * 1000)));
      const dirLabel =
        ext?.followupDirection === 'awaiting_reply'
          ? isDe
            ? 'wartet auf Antwort'
            : 'awaiting their reply'
          : isDe
            ? 'wartet auf deine Antwort'
            : 'needs your reply';
      const dayText = isDe
        ? `${waitingDays} ${waitingDays === 1 ? 'Tag' : 'Tage'}`
        : `${waitingDays} ${waitingDays === 1 ? 'day' : 'days'}`;
      return `• ${formatSenderDisplay(item)} — "${item.subject}" (${dirLabel}, ${dayText}) [${ref}]`;
    });
    const header = isDe
      ? `${threads.length === 1 ? '1 offener Thread' : `${threads.length} offene Threads`}:`
      : `${threads.length === 1 ? '1 thread' : `${threads.length} threads`} needing follow-up:`;
    return `${header}\n${lines.join('\n')}`;
  }

  // General FTS5 grounded summary
  const lines = threads.map((item, idx) => {
    const ref = idx + 1;
    const datePart = formatDateIso(item.date);
    const preview = collapseWhitespace(item.bodyText || item.snippet).slice(0, 180);
    const factBadge = item.extraction?.label ? ` (${item.extraction.label})` : '';
    return `• [${ref}] ${formatSenderDisplay(item)}${datePart ? ` (${datePart})` : ''} — "${item.subject}"${factBadge}${preview ? `: ${preview}` : ''}`;
  });

  const header = isDe
    ? `${threads.length === 1 ? '1 passende E-Mail' : `${threads.length} passende E-Mails`} im lokalen Archiv:`
    : `Found ${threads.length === 1 ? '1 matching email' : `${threads.length} matching emails`} in your local archive:`;
  return `${header}\n${lines.join('\n')}`;
}

/**
 * Local-first Ask Your Inbox engine combining structured extractions (`thread_extractions`)
 * with SQLite FTS5 full-text retrieval and optional generative chat LLM synthesis.
 */
export async function askInbox(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  question: string,
  opts: AskInboxOptions = {},
): Promise<AskInboxResult> {
  const trimmedQuestion = question.trim();
  const lang = detectLanguage(trimmedQuestion);
  const now = opts.now ?? Date.now();
  const accountId = opts.accountId?.trim() || null;

  if (!trimmedQuestion) {
    return {
      answer:
        lang === 'de'
          ? 'Bitte stelle eine Frage zu deinen E-Mails, Rechnungen, Paketen oder Bestätigungscodes.'
          : 'Please ask a question about your emails, invoices, packages, or verification codes.',
      citations: [],
      usedLlm: false,
    };
  }

  const intents = detectIntents(trimmedQuestion);
  const keywords = extractKeywords(trimmedQuestion);
  const entityKeywords = keywords.filter((kw) => !INTENT_GENERIC_WORDS.has(kw));

  const intentThreadIds = new Set<number>();
  const ftsRankByThread = new Map<number, number>();
  const matchedMessageTextByThread = new Map<number, string>();

  const excludeTrashSpamThreadSql = `
    AND EXISTS (
      SELECT 1 FROM messages m_ok
      WHERE m_ok.thread_id = t.id
        AND NOT EXISTS (
          SELECT 1 FROM message_folders mf_ok
          JOIN folders f_ok ON f_ok.id = mf_ok.folder_id
          WHERE mf_ok.message_id = m_ok.id AND f_ok.role IN ('trash', 'spam')
        )
    )
  `;

  // 1) Structured intent retrieval from thread_extractions
  if (intents.length > 0) {
    const kindPlaceholders = intents.map(() => '?').join(', ');
    const accountClause = accountId ? 'AND t.account_id = ?' : '';
    const params: unknown[] = [...intents, ...(accountId ? [accountId] : []), 24];
    const rows = db
      .prepare(
        `
        SELECT te.thread_id AS threadId
        FROM thread_extractions te
        JOIN threads t ON t.id = te.thread_id
        WHERE te.kind IN (${kindPlaceholders})
          ${accountClause}
          ${excludeTrashSpamThreadSql}
        ORDER BY t.last_date DESC, t.id DESC
        LIMIT ?
      `,
      )
      .all(...params) as Array<{ threadId: number }>;

    for (const row of rows) {
      intentThreadIds.add(row.threadId);
    }

    // For follow-up questions, also include personal unread threads as fallback if needed.
    if (intents.includes('followup') && intentThreadIds.size < MAX_ASK_CITATIONS) {
      const unreadParams: unknown[] = [...(accountId ? [accountId] : []), MAX_ASK_CITATIONS];
      const unreadRows = db
        .prepare(
          `
          SELECT t.id AS threadId
          FROM threads t
          WHERE t.bucket = 'personal'
            AND t.unread_count > 0
            ${accountId ? 'AND t.account_id = ?' : ''}
            ${excludeTrashSpamThreadSql}
          ORDER BY t.last_date DESC, t.id DESC
          LIMIT ?
        `,
        )
        .all(...unreadParams) as Array<{ threadId: number }>;

      for (const row of unreadRows) {
        intentThreadIds.add(row.threadId);
      }
    }
  }

  // 2) FTS5 keyword retrieval
  const ftsQuery = buildSafeFtsOrQuery(keywords);
  if (ftsQuery) {
    const ftsParams: unknown[] = [ftsQuery, ...(accountId ? [accountId] : []), 24];
    const ftsSql = `
      SELECT
        m.thread_id AS threadId,
        bm25(messages_fts) AS rank,
        COALESCE(NULLIF(TRIM(m.body_text), ''), m.snippet) AS messageText
      FROM messages_fts
      JOIN messages m ON m.id = messages_fts.rowid
      JOIN threads t ON t.id = m.thread_id
      WHERE messages_fts MATCH ?
        ${accountId ? 'AND t.account_id = ?' : ''}
        AND NOT EXISTS (
          SELECT 1 FROM message_folders mf_ex
          JOIN folders f_ex ON f_ex.id = mf_ex.folder_id
          WHERE mf_ex.message_id = m.id AND f_ex.role IN ('trash', 'spam')
        )
      ORDER BY rank ASC, t.last_date DESC, t.id DESC
      LIMIT ?
    `;

    try {
      const ftsRows = db.prepare(ftsSql).all(...ftsParams) as Array<{
        threadId: number;
        rank: number;
        messageText: string | null;
      }>;
      for (const row of ftsRows) {
        if (ftsRankByThread.size >= MAX_FTS_THREADS && !ftsRankByThread.has(row.threadId)) {
          continue;
        }
        const existingRank = ftsRankByThread.get(row.threadId);
        if (existingRank === undefined || row.rank < existingRank) {
          ftsRankByThread.set(row.threadId, row.rank);
          if (row.messageText) {
            matchedMessageTextByThread.set(row.threadId, row.messageText);
          }
        }
      }
    } catch {
      // Malformed FTS query fallback: ignore cleanly rather than crashing.
    }
  }

  // 3) Hydrate & rank candidates
  const candidateIds = Array.from(new Set([...intentThreadIds, ...ftsRankByThread.keys()]));
  if (candidateIds.length === 0) {
    return {
      answer:
        lang === 'de'
          ? 'Im lokalen E-Mail-Archiv wurden keine passenden E-Mails gefunden.'
          : 'No matching emails were found in your local archive.',
      citations: [],
      usedLlm: false,
    };
  }

  const hydratedMap = hydrateRetrievedThreads(db, candidateIds, matchedMessageTextByThread);
  const candidates: Array<{
    item: RetrievedThread;
    score: number;
    entityHits: number;
  }> = [];

  for (const item of hydratedMap.values()) {
    item.fromIntent = intentThreadIds.has(item.threadId);
    item.ftsRank = ftsRankByThread.get(item.threadId) ?? null;

    const blob = buildSearchableBlob(item);
    const keywordHits = countKeywordHits(blob, keywords);
    const entityHits = countKeywordHits(blob, entityKeywords);

    let score = 0;
    if (item.extraction && intents.includes(item.extraction.kind)) {
      score += 60;
    } else if (item.fromIntent) {
      score += 25;
    }
    if (entityHits > 0) {
      score += entityHits * 80;
    }
    if (keywordHits > 0) {
      score += keywordHits * 20;
    }
    if (item.ftsRank !== null) {
      // BM25 is negative for good matches; convert to a small positive tie-breaker
      score += Math.min(20, Math.max(1, -item.ftsRank));
    }

    candidates.push({ item, score, entityHits });
  }

  // If the user named specific entities (e.g. "ImmoScout24", "DHL", "Zazzle") and at least
  // one candidate matched an entity keyword, narrow to entity-matching threads.
  const hasEntityMatch = entityKeywords.length > 0 && candidates.some((c) => c.entityHits > 0);
  const filteredCandidates = hasEntityMatch
    ? candidates.filter((c) => c.entityHits > 0)
    : candidates;

  filteredCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.item.date - a.item.date;
  });

  const topThreads = filteredCandidates.slice(0, MAX_ASK_CITATIONS).map((c) => c.item);
  const citations: AskInboxCitation[] = topThreads.map((item) => ({
    threadId: item.threadId,
    subject: item.subject,
    fromName: item.fromName,
    fromAddr: item.fromAddr,
    date: item.date,
    snippet: item.snippet,
    bucket: item.bucket,
  }));

  // 4) Try generative chat LLM if enabled & supported
  const settings = getAppSettings(db, secrets);
  const apiKey = secrets?.get(llmApiKeySecretName(settings.llmProvider))?.trim() || null;

  const contextBlocks = topThreads
    .map((item, idx) => {
      const lines = [
        `[${idx + 1}] From: ${formatSenderDisplay(item)}${item.fromAddr ? ` <${item.fromAddr}>` : ''}`,
        `Date: ${formatDateIso(item.date)}`,
        `Subject: ${item.subject}`,
        `Bucket: ${item.bucket}`,
      ];
      if (item.extraction) {
        lines.push(`Extracted: ${formatExtractionSummary(item.extraction)}`);
      }
      lines.push(`Content: ${item.bodyText || item.snippet}`);
      return lines.join('\n');
    })
    .join('\n\n');

  const systemPrompt =
    'You are Mino, a private local-first email assistant. Answer the user question concisely using ONLY the numbered email excerpts and extracted facts provided. Respond in the same language as the user question. Reference supporting emails inline using [1], [2], etc. Never invent details that are not present in the excerpts.';
  const userPrompt = `Question: ${trimmedQuestion}\n\nRetrieved emails:\n${contextBlocks}`;

  const llmResponse = await callChatLlm(
    settings,
    apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    {
      maxTokens: 450,
      temperature: 0.2,
      fetchImpl: opts.fetchImpl,
    },
  );

  if (llmResponse) {
    return {
      answer: llmResponse.text,
      citations,
      usedLlm: true,
      model: llmResponse.model,
    };
  }

  // 5) Grounded local deterministic synthesis fallback
  const answer = buildLocalAskAnswer(topThreads, intents, lang, now);
  return {
    answer,
    citations,
    usedLlm: false,
  };
}

const GENERIC_SENDER_NAMES: ReadonlySet<string> = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'info',
  'support',
  'service',
  'team',
  'hello',
  'mail',
  'notifications',
  'notification',
  'billing',
  'orders',
  'admin',
]);

function extractFirstName(displayName: string, emailAddress: string): string {
  const cleanedName = displayName.replace(/["'<>]/g, '').trim();
  if (cleanedName) {
    // Handle "Last, First" format
    const namePart = cleanedName.includes(',')
      ? (cleanedName.split(',')[1] ?? '').trim()
      : cleanedName;
    const firstToken = namePart.split(/\s+/)[0]?.trim() ?? '';
    if (firstToken && !GENERIC_SENDER_NAMES.has(firstToken.toLowerCase())) {
      return firstToken;
    }
  }

  const localPart = emailAddress.split('@')[0]?.trim() ?? '';
  const firstSegment = localPart.split(/[._+-]/)[0]?.trim() ?? '';
  if (
    firstSegment &&
    firstSegment.length >= 2 &&
    /^[\p{L}]+$/u.test(firstSegment) &&
    !GENERIC_SENDER_NAMES.has(firstSegment.toLowerCase())
  ) {
    return firstSegment.charAt(0).toUpperCase() + firstSegment.slice(1).toLowerCase();
  }
  return '';
}

function stripReplyPrefix(subject: string): string {
  return subject.replace(/^(?:(?:re|aw|fwd|wg)\s*:\s*)+/gi, '').trim() || subject.trim();
}

function ensureSentencePunctuation(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (/[.!?…]$/.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

function cleanLlmDraftText(raw: string): string {
  let cleaned = stripThinkingTags(raw)
    .replace(/^```(?:text|markdown)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  cleaned = cleaned.replace(/^(?:subject|betreff)\s*:[^\n]*\n+/i, '').trim();
  return cleaned;
}

function buildLocalDraftReply(input: {
  lang: 'de' | 'en';
  recipientFirstName: string;
  senderFirstName: string;
  subject: string;
  instruction?: string;
}): string {
  const { lang, recipientFirstName, senderFirstName, subject, instruction } = input;
  const cleanSubject = stripReplyPrefix(subject);
  const trimmedInstruction = instruction?.trim() ?? '';

  if (lang === 'de') {
    const greeting = recipientFirstName ? `Hallo ${recipientFirstName},` : 'Hallo,';
    const body = trimmedInstruction
      ? `vielen Dank für deine Nachricht. ${ensureSentencePunctuation(trimmedInstruction)}`
      : cleanSubject
        ? `vielen Dank für deine Nachricht zu „${cleanSubject}“. Ich melde mich in Kürze ausführlicher dazu zurück.`
        : 'vielen Dank für deine Nachricht. Ich melde mich in Kürze ausführlicher dazu zurück.';
    const signOff = senderFirstName ? `Viele Grüße\n${senderFirstName}` : 'Viele Grüße';
    return `${greeting}\n\n${body}\n\n${signOff}`;
  }

  const greeting = recipientFirstName ? `Hi ${recipientFirstName},` : 'Hi,';
  const body = trimmedInstruction
    ? `Thanks for reaching out. ${ensureSentencePunctuation(trimmedInstruction)}`
    : cleanSubject
      ? `Thanks for reaching out regarding "${cleanSubject}". I'll follow up with more details shortly.`
      : "Thanks for reaching out. I'll follow up with more details shortly.";
  const signOff = senderFirstName ? `Best,\n${senderFirstName}` : 'Best,';
  return `${greeting}\n\n${body}\n\n${signOff}`;
}

/**
 * Generate a plain-text smart reply draft for a thread using the last 4 messages,
 * recent sent-mail tone examples, language detection (DE/EN), and optional LLM synthesis.
 */
export async function draftReply(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  threadId: number,
  opts: DraftReplyOptions = {},
): Promise<DraftReplyResult> {
  const thread = db
    .prepare('SELECT id, account_id AS accountId, subject FROM threads WHERE id = ?')
    .get(threadId) as { id: number; accountId: string; subject: string } | undefined;

  if (!thread) {
    return {
      bodyText: '',
      usedLlm: false,
      error: 'Thread not found',
    };
  }

  const recentMsgRows = db
    .prepare(
      `
      SELECT
        from_name AS fromName,
        from_addr AS fromAddr,
        subject,
        snippet,
        body_text AS bodyText,
        date,
        is_sent AS isSent
      FROM messages
      WHERE thread_id = ?
      ORDER BY date DESC, id DESC
      LIMIT ?
    `,
    )
    .all(threadId, MAX_DRAFT_MESSAGES) as Array<{
    fromName: string;
    fromAddr: string;
    subject: string;
    snippet: string;
    bodyText: string | null;
    date: number;
    isSent: number;
  }>;

  if (recentMsgRows.length === 0) {
    return {
      bodyText: '',
      usedLlm: false,
      error: 'Thread has no messages',
    };
  }

  const chronologicalMessages = [...recentMsgRows].reverse();
  const latestIncoming =
    recentMsgRows.find((m) => m.isSent === 0) ?? recentMsgRows[0] ?? chronologicalMessages[0];

  const account = db
    .prepare('SELECT display_name AS displayName, email FROM accounts WHERE id = ?')
    .get(thread.accountId) as { displayName: string; email: string } | undefined;

  const toneRows = db
    .prepare(
      `
      SELECT body_text AS bodyText, snippet
      FROM messages
      WHERE account_id = ?
        AND is_sent = 1
        AND is_draft = 0
        AND COALESCE(NULLIF(TRIM(body_text), ''), NULLIF(TRIM(snippet), '')) IS NOT NULL
      ORDER BY date DESC, id DESC
      LIMIT ?
    `,
    )
    .all(thread.accountId, MAX_TONE_EXAMPLES) as Array<{
    bodyText: string | null;
    snippet: string;
  }>;

  const incomingTextForLang = [
    thread.subject,
    latestIncoming?.subject ?? '',
    latestIncoming?.bodyText?.trim() || latestIncoming?.snippet || '',
  ].join('\n');
  const lang = detectLanguage(incomingTextForLang);

  const recipientFirstName = latestIncoming
    ? extractFirstName(latestIncoming.fromName, latestIncoming.fromAddr)
    : '';
  const senderFirstName = account ? extractFirstName(account.displayName, account.email) : '';

  const settings = getAppSettings(db, secrets);
  const apiKey = secrets?.get(llmApiKeySecretName(settings.llmProvider))?.trim() || null;

  const threadHistory = chronologicalMessages
    .map((msg, idx) => {
      const sender = msg.fromName.trim() || msg.fromAddr.trim() || 'Unknown';
      const content = (msg.bodyText?.trim() || msg.snippet || '').slice(0, MAX_DRAFT_MSG_CHARS);
      return `[Message ${idx + 1}] From: ${sender} <${msg.fromAddr}> (${formatDateIso(msg.date)})\n${content}`;
    })
    .join('\n\n');

  const toneExamples = toneRows
    .map((row) => (row.bodyText?.trim() || row.snippet || '').trim().slice(0, MAX_TONE_CHARS))
    .filter(Boolean);

  const instruction = opts.instruction?.trim() || '';
  const languageLabel = lang === 'de' ? 'German' : 'English';

  const systemPrompt = [
    `You draft concise, natural email replies in ${languageLabel} for ${account?.displayName?.trim() || account?.email || 'the user'}.`,
    'Output ONLY the plain-text reply body. Do NOT include a subject line, markdown code fences, quotes of the previous email, or any commentary.',
  ].join(' ');

  const promptSections = [`Thread subject: ${thread.subject}`];
  if (toneExamples.length > 0) {
    promptSections.push(
      `User writing style examples:\n${toneExamples.map((ex, idx) => `(${idx + 1}) ${ex}`).join('\n')}`,
    );
  }
  promptSections.push(`Thread messages:\n${threadHistory}`);
  if (instruction) {
    promptSections.push(`User instruction for this reply: ${instruction}`);
  }
  promptSections.push(`Write the plain-text reply body in ${languageLabel}:`);

  const llmResponse = await callChatLlm(
    settings,
    apiKey,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: promptSections.join('\n\n') },
    ],
    {
      maxTokens: 350,
      temperature: 0.4,
      fetchImpl: opts.fetchImpl,
    },
  );

  if (llmResponse) {
    const cleaned = cleanLlmDraftText(llmResponse.text);
    if (cleaned) {
      return {
        bodyText: cleaned,
        usedLlm: true,
        model: llmResponse.model,
      };
    }
  }

  return {
    bodyText: buildLocalDraftReply({
      lang,
      recipientFirstName,
      senderFirstName,
      subject: thread.subject,
      instruction,
    }),
    usedLlm: false,
  };
}
