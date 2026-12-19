import type { AppSettings } from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import { getAccount, listAccounts, loadSenderStatsMap, loadStackOverrides } from '../db/queries.js';
import type { SecretStore } from '../secrets.js';
import {
  getAppSettings,
  getCachedLlmDecision,
  llmApiKeySecretName,
  setCachedLlmDecision,
} from '../settings.js';
import { type ClassifierMessage, classify } from './index.js';

export type BucketKey =
  'personal' | 'newsletters' | 'notifications' | 'receipts' | 'marketing' | 'social' | 'other';

export const LLM_CONFIDENCE_THRESHOLD = 0.7;
export const LLM_MAX_TEXT_CHARS = 500;

const VALID_BUCKETS: ReadonlySet<BucketKey> = new Set([
  'personal',
  'newsletters',
  'notifications',
  'receipts',
  'marketing',
  'social',
  'other',
]);

export interface LlmClassificationPayload {
  senderAddress: string;
  senderName: string;
  subject: string;
  textPreview: string;
  signals: string[];
}

export interface LlmClassificationDecision {
  bucket: BucketKey;
  confidence: number;
}

const SYSTEM_PROMPT = `You classify incoming email threads for an email client into exactly one bucket:
- personal (a real human writing directly)
- newsletters (editorial newsletters, digests, blogs)
- notifications (automated alerts, security codes, CI/calendar/system notices)
- receipts (orders, invoices, shipping, payments)
- marketing (promotions, sales, offers, campaigns)
- social (social network updates, likes, comments, invitations)
- other (unclear automated mail)

Respond ONLY with strict JSON matching {"bucket": "<one of the 7 buckets>", "confidence": <number 0 to 1>}. No prose, no markdown fences.`;

/**
 * Strictly build the minimal classification prompt payload:
 * sender, subject, first 500 chars of body text (or snippet), and deterministic signals.
 * Never includes attachments or full message bodies.
 */
export function buildLlmPayload(input: {
  senderAddress: string;
  senderName: string;
  subject: string;
  bodyText: string | null;
  snippet: string;
  signals: string[];
}): LlmClassificationPayload {
  const sourceText = (input.bodyText?.trim() || input.snippet || '').trim();
  return {
    senderAddress: input.senderAddress.trim().toLowerCase(),
    senderName: input.senderName.trim(),
    subject: input.subject.trim().slice(0, 200),
    textPreview: sourceText.slice(0, LLM_MAX_TEXT_CHARS),
    signals: input.signals.slice(0, 10),
  };
}

/**
 * Strictly parse and validate LLM JSON response `{ bucket, confidence }`.
 * Returns null for malformed JSON, unknown buckets, or invalid confidence values.
 */
export function parseLlmDecisionJson(rawText: string): LlmClassificationDecision | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // Allow stripping a single ```json ... ``` wrapper if a model emits one.
  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(unwrapped);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  const bucket = typeof obj.bucket === 'string' ? obj.bucket.trim().toLowerCase() : '';
  const confidence = typeof obj.confidence === 'number' ? obj.confidence : Number.NaN;

  if (!VALID_BUCKETS.has(bucket as BucketKey)) {
    return null;
  }
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    return null;
  }

  return {
    bucket: bucket as BucketKey,
    confidence,
  };
}

export async function callLlmClassifier(
  settings: AppSettings,
  apiKey: string | null,
  payload: LlmClassificationPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmClassificationDecision | null> {
  const endpoint = settings.llmEndpoint.trim();
  if (!endpoint) return null;

  const userContent = JSON.stringify(payload);

  const timeoutSignal = AbortSignal.timeout(10_000);

  if (settings.llmProvider === 'anthropic') {
    if (!apiKey) return null;
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: timeoutSignal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: settings.llmModel,
        max_tokens: 120,
        temperature: 0,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userContent }],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = data.content?.find((c) => c.type === 'text')?.text ?? '';
    return parseLlmDecisionJson(text);
  }

  if (settings.llmProvider === 'ollama') {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: timeoutSignal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: settings.llmModel,
        stream: false,
        format: 'json',
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: userContent },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { message?: { content?: string } };
    return parseLlmDecisionJson(data.message?.content ?? '');
  }

  // OpenAI or OpenAI-compatible custom endpoint
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    signal: timeoutSignal,
    headers,
    body: JSON.stringify({
      model: settings.llmModel,
      temperature: 0,
      max_tokens: 120,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return parseLlmDecisionJson(data.choices?.[0]?.message?.content ?? '');
}

/**
 * Run optional LLM classification fallback ONLY on threads where the deterministic classifier
 * landed in `other` with `weakSingleSoftSignal === true`.
 * - Off by default (returns immediately if `settings.llmEnabled === false`).
 * - Caches per sender address in `llm_sender_cache`.
 * - Applies result ONLY when `confidence >= 0.7`.
 * - Never sends attachments or more than 500 chars of message text.
 */
export async function runLlmFallbackForAccount(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  accountId: string,
  opts: { fetchImpl?: typeof fetch; maxNetworkCalls?: number } = {},
): Promise<{ updatedThreads: number; networkCalls: number }> {
  const settings = getAppSettings(db, secrets);
  if (!settings.llmEnabled) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const account = getAccount(db, accountId);
  if (!account) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const apiKey = secrets?.get(llmApiKeySecretName(settings.llmProvider))?.trim() || null;
  if (settings.llmProvider !== 'ollama' && !apiKey && settings.llmProvider !== 'custom') {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const allAccounts = listAccounts(db);
  const userAddresses = allAccounts.map((a) => a.email.toLowerCase());
  const senderStats = loadSenderStatsMap(db);
  const overrides = loadStackOverrides(db);

  // Inspect threads placed in `other` by rules or soft header fingerprints (ESP-only threads store source='header').
  // Strong headers & user overrides are still excluded by the weakSingleSoftSignal check below.
  const candidateThreads = db
    .prepare(
      `SELECT id, subject FROM threads WHERE account_id = ? AND bucket = 'other' AND bucket_source IN ('rule', 'header')`,
    )
    .all(accountId) as Array<{ id: number; subject: string }>;

  if (candidateThreads.length === 0) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const msgStmt = db.prepare(`
    SELECT from_addr, from_name, subject, snippet, body_text, is_sent, headers_json, flags_json
    FROM messages WHERE thread_id = ? ORDER BY date ASC, id ASC
  `);
  const updateThread = db.prepare(`
    UPDATE threads SET bucket = ?, bucket_source = 'llm', bucket_reasons_json = ? WHERE id = ?
  `);

  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxNetworkCalls = opts.maxNetworkCalls ?? 20;
  let networkCalls = 0;
  let updatedThreads = 0;

  for (const thread of candidateThreads) {
    const msgRows = msgStmt.all(thread.id) as Array<{
      from_addr: string;
      from_name: string;
      subject: string;
      snippet: string;
      body_text: string | null;
      is_sent: number;
      headers_json: string;
      flags_json: string;
    }>;
    if (msgRows.length === 0) continue;

    const messages: ClassifierMessage[] = msgRows.map((m) => {
      let headers: Record<string, string | string[]> = {};
      try {
        headers = JSON.parse(m.headers_json) as Record<string, string | string[]>;
      } catch {
        headers = {};
      }
      let flags: string[] = [];
      try {
        flags = JSON.parse(m.flags_json) as string[];
      } catch {
        flags = [];
      }
      return {
        fromAddr: m.from_addr,
        fromName: m.from_name,
        subject: m.subject,
        snippet: m.snippet,
        bodyText: m.body_text,
        isSent: m.is_sent === 1,
        headers,
        gmailCategories: flags.filter((f) => f.startsWith('CATEGORY_')),
      };
    });

    const deterministic = classify(
      {
        accountEmail: account.email,
        userAddresses,
        subject: thread.subject,
        messages,
      },
      senderStats,
      overrides,
    );

    // Strictly gate LLM calls to weakSingleSoftSignal ambiguous tail only!
    if (!deterministic.weakSingleSoftSignal) {
      continue;
    }

    const latestIncoming = [...msgRows].reverse().find((m) => m.is_sent === 0) ?? msgRows[0];
    if (!latestIncoming) continue;
    const senderAddr = latestIncoming.from_addr.trim().toLowerCase();
    if (!senderAddr) continue;

    let decision: LlmClassificationDecision | null = null;
    const cached = getCachedLlmDecision(db, senderAddr);
    if (cached) {
      decision = {
        bucket: VALID_BUCKETS.has(cached.bucket as BucketKey)
          ? (cached.bucket as BucketKey)
          : 'other',
        confidence: cached.confidence,
      };
    } else if (networkCalls < maxNetworkCalls) {
      networkCalls += 1;
      try {
        const payload = buildLlmPayload({
          senderAddress: senderAddr,
          senderName: latestIncoming.from_name,
          subject: latestIncoming.subject || thread.subject,
          bodyText: latestIncoming.body_text,
          snippet: latestIncoming.snippet,
          signals: deterministic.reasons,
        });
        decision = await callLlmClassifier(settings, apiKey, payload, fetchImpl);
        if (decision) {
          setCachedLlmDecision(db, senderAddr, decision.bucket, decision.confidence);
        }
      } catch {
        // LLM failure must never break local mail or deterministic fallback.
        decision = null;
      }
    }

    if (decision && decision.confidence >= LLM_CONFIDENCE_THRESHOLD) {
      const pct = Math.round(decision.confidence * 100);
      const reasons = [
        ...deterministic.reasons,
        `LLM fallback classified as ${decision.bucket} (${pct}% confidence, cached per sender)`,
      ];
      updateThread.run(decision.bucket, JSON.stringify(reasons), thread.id);
      updatedThreads += 1;
    }
  }

  return { updatedThreads, networkCalls };
}
