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

const SYSTEM_ONE_CRITERIA: Record<Exclude<BucketKey, 'other'>, string> = {
  personal:
    'A real human writing directly, or an important personal appointment, housing, or government message',
  receipts:
    'Order confirmations, invoices, receipts, payments, shipping updates, parcel delivery tracking (DHL, Hermes, UPS, DPD), and booking or reservation confirmations',
  notifications:
    'One-time verification codes (OTP/2FA), security alerts, account activation reminders, software/CI/CMS notifications',
  newsletters: 'Editorial newsletters, digests, blogs, essays, and journalism subscriptions',
  marketing:
    'Promotions, sales, discounts, real-estate/job listing alerts, product review requests, and marketing campaigns',
  social: 'Social network updates, likes, comments, mentions, and invitations',
};

/**
 * Parse an Ollama 0.35+ / TypeSafe Jev `/v1/systemone` response into `{ bucket, confidence }`.
 * Prefers the calibrated choice probability from `answers.bucket.probabilities[choice]` when present.
 */
export function parseSystemOneResponse(data: unknown): LlmClassificationDecision | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;

  let entry: Record<string, unknown> | null = null;
  if (obj.answers && typeof obj.answers === 'object' && !Array.isArray(obj.answers)) {
    const bucketAnswer = (obj.answers as Record<string, unknown>).bucket;
    if (bucketAnswer && typeof bucketAnswer === 'object') {
      entry = bucketAnswer as Record<string, unknown>;
    }
  } else if (Array.isArray(obj.results)) {
    const found = obj.results.find(
      (r) => r && typeof r === 'object' && (r as Record<string, unknown>).name === 'bucket',
    );
    if (found && typeof found === 'object') {
      entry = found as Record<string, unknown>;
    }
  } else if (obj.decisions && typeof obj.decisions === 'object' && !Array.isArray(obj.decisions)) {
    const bucketAnswer = (obj.decisions as Record<string, unknown>).bucket;
    if (bucketAnswer && typeof bucketAnswer === 'object') {
      entry = bucketAnswer as Record<string, unknown>;
    }
  }

  if (!entry) return null;
  const rawVal =
    typeof entry.choice === 'string'
      ? entry.choice
      : typeof entry.value === 'string'
        ? entry.value
        : typeof entry.answer === 'string'
          ? entry.answer
          : '';
  const bucket = rawVal.trim().toLowerCase();
  if (!VALID_BUCKETS.has(bucket as BucketKey)) return null;

  const probFromMap =
    entry.probabilities &&
    typeof entry.probabilities === 'object' &&
    typeof (entry.probabilities as Record<string, unknown>)[bucket] === 'number'
      ? ((entry.probabilities as Record<string, unknown>)[bucket] as number)
      : Number.NaN;

  const directProb =
    typeof entry.probability === 'number'
      ? entry.probability
      : typeof entry.confidence === 'number'
        ? entry.confidence
        : Number.NaN;

  let confidence = Number.isFinite(probFromMap)
    ? Number.isFinite(directProb)
      ? Math.max(probFromMap, directProb)
      : probFromMap
    : directProb;

  if (!Number.isFinite(confidence)) {
    confidence = 0.85;
  }
  if (confidence < 0 || confidence > 1) return null;

  return { bucket: bucket as BucketKey, confidence };
}

export interface LlmCallOutcome {
  decision: LlmClassificationDecision | null;
  error?: string;
}

async function readHttpErrorSnippet(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim();
    if (text) {
      return `HTTP ${res.status}: ${text.slice(0, 180)}`;
    }
  } catch {
    // ignore
  }
  return `HTTP ${res.status}`;
}

export async function callLlmClassifierDetailed(
  settings: AppSettings,
  apiKey: string | null,
  payload: LlmClassificationPayload,
  fetchImpl: typeof fetch = fetch,
  externalSignal?: AbortSignal,
): Promise<LlmCallOutcome> {
  const endpoint = settings.llmEndpoint.trim();
  if (!endpoint) return { decision: null, error: 'Missing endpoint URL' };

  const userContent = JSON.stringify(payload);
  const isLocal = settings.llmProvider === 'ollama' || settings.llmProvider === 'ollama-decision';
  const baseTimeout = AbortSignal.timeout(isLocal ? 45_000 : 15_000);
  const timeoutSignal = externalSignal
    ? AbortSignal.any([baseTimeout, externalSignal])
    : baseTimeout;

  // Jev-style decision models: local Ollama 0.35+ (`/v1/systemone`) or TypeSafe Jev API
  if (settings.llmProvider === 'ollama-decision' || settings.llmProvider === 'jev') {
    if (settings.llmProvider === 'jev' && !apiKey) {
      return { decision: null, error: 'API key required for Jev API' };
    }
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
        state: {
          senderName: payload.senderName,
          senderAddress: payload.senderAddress,
          subject: payload.subject,
          preview: payload.textPreview,
          signals: payload.signals,
        },
        questions: {
          bucket: {
            type: 'choice',
            instructions: 'Which inbox stack best fits this email?',
            criteria: SYSTEM_ONE_CRITERIA,
          },
        },
      }),
    });
    if (!res.ok) return { decision: null, error: await readHttpErrorSnippet(res) };
    const data = (await res.json()) as unknown;
    const decision = parseSystemOneResponse(data);
    return decision
      ? { decision }
      : { decision: null, error: 'Unexpected /v1/systemone response shape' };
  }

  if (settings.llmProvider === 'anthropic') {
    if (!apiKey) return { decision: null, error: 'API key required for Anthropic' };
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
    if (!res.ok) return { decision: null, error: await readHttpErrorSnippet(res) };
    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = data.content?.find((c) => c.type === 'text')?.text ?? '';
    const decision = parseLlmDecisionJson(text);
    return decision ? { decision } : { decision: null, error: 'Could not parse JSON decision' };
  }

  if (settings.llmProvider === 'ollama') {
    const isQwen3 = /qwen3/i.test(settings.llmModel);
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: timeoutSignal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: settings.llmModel,
        stream: false,
        format: {
          type: 'object',
          properties: {
            bucket: {
              type: 'string',
              enum: [
                'personal',
                'newsletters',
                'notifications',
                'receipts',
                'marketing',
                'social',
                'other',
              ],
            },
            confidence: { type: 'number' },
          },
          required: ['bucket', 'confidence'],
        },
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: isQwen3 ? `${userContent}\n/no_think` : userContent },
        ],
      }),
    });
    if (!res.ok) return { decision: null, error: await readHttpErrorSnippet(res) };
    const data = (await res.json()) as { message?: { content?: string } };
    const decision = parseLlmDecisionJson(data.message?.content ?? '');
    return decision ? { decision } : { decision: null, error: 'Could not parse JSON decision' };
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
  if (!res.ok) return { decision: null, error: await readHttpErrorSnippet(res) };
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const decision = parseLlmDecisionJson(data.choices?.[0]?.message?.content ?? '');
  return decision ? { decision } : { decision: null, error: 'Could not parse JSON decision' };
}

export async function callLlmClassifier(
  settings: AppSettings,
  apiKey: string | null,
  payload: LlmClassificationPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmClassificationDecision | null> {
  const outcome = await callLlmClassifierDetailed(settings, apiKey, payload, fetchImpl);
  return outcome.decision;
}

export interface TestAiClassifierResult {
  ok: boolean;
  bucket?: string;
  confidence?: number;
  latencyMs: number;
  error?: string;
}

export async function testLlmClassifierConnection(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  fetchImpl: typeof fetch = fetch,
): Promise<TestAiClassifierResult> {
  const start = Date.now();
  const settings = getAppSettings(db, secrets);
  const apiKey = secrets?.get(llmApiKeySecretName(settings.llmProvider))?.trim() || null;

  try {
    const outcome = await callLlmClassifierDetailed(
      settings,
      apiKey,
      {
        senderAddress: 'service@immobilienscout24.de',
        senderName: 'ImmoScout24',
        subject: 'Rechnung 143R2612254904 vom 08.12.2026',
        textPreview: 'Guten Tag, anbei erhalten Sie Ihre Rechnung in Höhe von 34,99 Euro.',
        signals: ['Connection test'],
      },
      fetchImpl,
    );
    const latencyMs = Date.now() - start;
    if (outcome.decision) {
      return {
        ok: true,
        bucket: outcome.decision.bucket,
        confidence: outcome.decision.confidence,
        latencyMs,
      };
    }
    return {
      ok: false,
      latencyMs,
      error: outcome.error ?? 'Model returned no decision',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

/**
 * Run optional LLM classification fallback ONLY on threads where the deterministic classifier
 * landed in `other` with `weakSingleSoftSignal === true`.
 * - Off by default (returns immediately if `settings.llmEnabled === false`).
 * - Caches per sender address in `llm_sender_cache`.
 * - Applies result ONLY when `confidence >= 0.7`.
 * - Never sends attachments or more than 500 chars of message text.
 */
export interface LlmFallbackProgress {
  processed: number;
  total: number;
  updatedThreads: number;
  networkCalls: number;
  currentSender?: string;
  failedCalls?: number;
  lastError?: string;
}

export async function runLlmFallbackForAccount(
  db: MailDatabase,
  secrets: SecretStore | undefined,
  accountId: string,
  opts: {
    fetchImpl?: typeof fetch;
    maxNetworkCalls?: number;
    signal?: AbortSignal;
    onProgress?: (progress: LlmFallbackProgress) => void;
  } = {},
): Promise<{
  updatedThreads: number;
  networkCalls: number;
  failedCalls?: number;
  lastError?: string;
  cancelled?: boolean;
}> {
  const settings = getAppSettings(db, secrets);
  if (!settings.llmEnabled) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const account = getAccount(db, accountId);
  if (!account) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const apiKey = secrets?.get(llmApiKeySecretName(settings.llmProvider))?.trim() || null;
  const requiresApiKey =
    settings.llmProvider !== 'ollama' &&
    settings.llmProvider !== 'ollama-decision' &&
    settings.llmProvider !== 'custom';
  if (requiresApiKey && !apiKey) {
    return { updatedThreads: 0, networkCalls: 0 };
  }

  const allAccounts = listAccounts(db);
  const userAddresses = allAccounts.map((a) => a.email.toLowerCase());
  const senderStats = loadSenderStatsMap(db);
  const overrides = loadStackOverrides(db);

  // Inspect ambiguous `other` threads and (when enabled) unknown un-replied `personal` threads.
  // Strong headers, replied-to humans, participated threads, and user overrides are always excluded below.
  const candidateBuckets = settings.llmClassifyUnknownPersonal
    ? `bucket IN ('other', 'personal')`
    : `bucket = 'other'`;
  const candidateThreads = db
    .prepare(
      `SELECT id, subject
       FROM threads
       WHERE account_id = ?
         AND ${candidateBuckets}
         AND bucket_source IN ('rule', 'header')
         AND EXISTS (
           SELECT 1 FROM messages m
           WHERE m.thread_id = threads.id AND m.in_inbox = 1 AND m.is_draft = 0
         )`,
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
  let failedCalls = 0;
  let lastError: string | undefined;
  let cancelled = false;

  const eligible: Array<{
    thread: { id: number; subject: string };
    latestIncoming: {
      from_addr: string;
      from_name: string;
      subject: string;
      snippet: string;
      body_text: string | null;
    };
    senderAddr: string;
    reasons: string[];
  }> = [];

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

    const isUnknownUnrepliedPersonal =
      settings.llmClassifyUnknownPersonal &&
      deterministic.bucket === 'personal' &&
      deterministic.source === 'rule' &&
      deterministic.reasons.includes('No automation signals detected');
    if (!deterministic.weakSingleSoftSignal && !isUnknownUnrepliedPersonal) {
      continue;
    }

    const latestIncoming = [...msgRows].reverse().find((m) => m.is_sent === 0) ?? msgRows[0];
    if (!latestIncoming) continue;
    const senderAddr = latestIncoming.from_addr.trim().toLowerCase();
    if (!senderAddr) continue;

    eligible.push({
      thread,
      latestIncoming,
      senderAddr,
      reasons: deterministic.reasons,
    });
  }

  const totalEligible = eligible.length;
  let processed = 0;

  opts.onProgress?.({
    processed: 0,
    total: totalEligible,
    updatedThreads: 0,
    networkCalls: 0,
  });

  for (const item of eligible) {
    if (opts.signal?.aborted) {
      cancelled = true;
      break;
    }

    const { thread, latestIncoming, senderAddr, reasons: baseReasons } = item;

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
      opts.onProgress?.({
        processed,
        total: totalEligible,
        updatedThreads,
        networkCalls,
        currentSender: senderAddr,
        ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
      });
      try {
        const payload = buildLlmPayload({
          senderAddress: senderAddr,
          senderName: latestIncoming.from_name,
          subject: latestIncoming.subject || thread.subject,
          bodyText: latestIncoming.body_text,
          snippet: latestIncoming.snippet,
          signals: baseReasons,
        });
        const outcome = await callLlmClassifierDetailed(
          settings,
          apiKey,
          payload,
          fetchImpl,
          opts.signal,
        );
        if (opts.signal?.aborted) {
          cancelled = true;
          break;
        }
        networkCalls += 1;
        decision = outcome.decision;
        if (decision) {
          setCachedLlmDecision(db, senderAddr, decision.bucket, decision.confidence);
        } else if (outcome.error) {
          failedCalls += 1;
          lastError = outcome.error;
        }
      } catch (err) {
        if (opts.signal?.aborted) {
          cancelled = true;
          break;
        }
        networkCalls += 1;
        // LLM failure must never break local mail or deterministic fallback.
        decision = null;
        failedCalls += 1;
        lastError = err instanceof Error ? err.message : 'Network error';
      }
    }

    if (opts.signal?.aborted) {
      cancelled = true;
      break;
    }

    processed += 1;

    if (decision && decision.confidence >= LLM_CONFIDENCE_THRESHOLD) {
      const pct = Math.round(decision.confidence * 100);
      const reasons = [
        ...baseReasons,
        `LLM fallback classified as ${decision.bucket} (${pct}% confidence, cached per sender)`,
      ];
      updateThread.run(decision.bucket, JSON.stringify(reasons), thread.id);
      updatedThreads += 1;
    }

    opts.onProgress?.({
      processed,
      total: totalEligible,
      updatedThreads,
      networkCalls,
      currentSender: senderAddr,
      ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
    });
  }

  return {
    updatedThreads,
    networkCalls,
    ...(failedCalls > 0 ? { failedCalls, lastError } : {}),
    ...(cancelled ? { cancelled: true } : {}),
  };
}
