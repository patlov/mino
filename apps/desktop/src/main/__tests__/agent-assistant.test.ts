import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtractionKind } from '../../shared/ipc.js';
import { askInbox, callChatLlm, draftReply } from '../agent/assistant.js';
import { type MailDatabase, openDatabase } from '../db/index.js';
import { insertAccount } from '../db/queries.js';
import type { SecretStore } from '../secrets.js';
import { getAppSettings, updateAppSettings } from '../settings.js';

const tempDirs: string[] = [];

function createTempDb(): MailDatabase {
  const dir = mkdtempSync(join(tmpdir(), 'mino-agent-assistant-'));
  tempDirs.push(dir);
  return openDatabase(join(dir, 'mail.db'));
}

function createMemorySecretStore(): SecretStore {
  const store = new Map<string, string>();
  return {
    get: (key) => store.get(key) ?? null,
    set: (key, value) => {
      store.set(key, value);
    },
    delete: (key) => {
      store.delete(key);
    },
  };
}

interface SeedThreadInput {
  accountId: string;
  remoteThreadId: string;
  subject: string;
  bucket?: string;
  unreadCount?: number;
  messages: Array<{
    remoteId: string;
    fromName: string;
    fromAddr: string;
    toText?: string;
    subject?: string;
    snippet: string;
    bodyText: string;
    date: number;
    isSent?: boolean;
    isRead?: boolean;
  }>;
  extraction?: {
    kind: ExtractionKind;
    label: string;
    code?: string | null;
    amountValue?: number | null;
    amountCurrency?: string | null;
    dueDate?: string | null;
    vendor?: string | null;
    carrier?: string | null;
    trackingNumber?: string | null;
    trackingUrl?: string | null;
    status?: string | null;
    followupDirection?: 'awaiting_reply' | 'needs_your_reply' | null;
    waitingDays?: number | null;
  };
}

function seedThread(db: MailDatabase, input: SeedThreadInput): number {
  const lastDate = Math.max(...input.messages.map((m) => m.date));
  const unreadCount =
    input.unreadCount ?? input.messages.filter((m) => !m.isSent && !m.isRead).length;

  const threadInfo = db
    .prepare(
      `
      INSERT INTO threads (
        account_id, remote_thread_id, subject, last_date, unread_count, message_count,
        participants_json, bucket, bucket_source
      )
      VALUES (?, ?, ?, ?, ?, ?, '[]', ?, 'rule')
    `,
    )
    .run(
      input.accountId,
      input.remoteThreadId,
      input.subject,
      lastDate,
      unreadCount,
      input.messages.length,
      input.bucket ?? 'personal',
    );

  const threadId = Number(threadInfo.lastInsertRowid);

  const insertMsg = db.prepare(
    `
    INSERT INTO messages (
      account_id, remote_id, thread_id, from_addr, from_name, to_text,
      subject, snippet, date, body_text, is_read, in_inbox, is_sent
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `,
  );

  for (const msg of input.messages) {
    insertMsg.run(
      input.accountId,
      msg.remoteId,
      threadId,
      msg.fromAddr,
      msg.fromName,
      msg.toText ?? 'alex@example.com',
      msg.subject ?? input.subject,
      msg.snippet,
      msg.date,
      msg.bodyText,
      msg.isRead ? 1 : 0,
      msg.isSent ? 1 : 0,
    );
  }

  if (input.extraction) {
    const ext = input.extraction;
    db.prepare(
      `
      INSERT INTO thread_extractions (
        thread_id, kind, label, code, amount_value, amount_currency, due_date,
        vendor, carrier, tracking_number, tracking_url, status,
        followup_direction, waiting_days, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
    ).run(
      threadId,
      ext.kind,
      ext.label,
      ext.code ?? null,
      ext.amountValue ?? null,
      ext.amountCurrency ?? null,
      ext.dueDate ?? null,
      ext.vendor ?? null,
      ext.carrier ?? null,
      ext.trackingNumber ?? null,
      ext.trackingUrl ?? null,
      ext.status ?? null,
      ext.followupDirection ?? null,
      ext.waitingDays ?? null,
      lastDate,
    );
  }

  return threadId;
}

const BASE_TIME = Date.UTC(2026, 11, 18, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

function seedSampleInbox(db: MailDatabase): {
  accountId: string;
  immoThreadId: number;
  spotifyThreadId: number;
  dhlThreadId: number;
  zazzleThreadId: number;
  hikeThreadId: number;
  germanThreadId: number;
  followupThreadId: number;
} {
  const accountId = 'acc-main';
  insertAccount(db, {
    id: accountId,
    kind: 'imap',
    email: 'alex@example.com',
    displayName: 'Alex Weber',
  });

  const immoThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-immo',
    subject: 'Rechnung 143R2612254904 vom 08.12.2026',
    bucket: 'receipts',
    messages: [
      {
        remoteId: 'msg-immo-1',
        fromName: 'ImmoScout24',
        fromAddr: 'service@immobilienscout24.de',
        snippet: 'Ihre Rechnung über 34,99 EUR ist verfügbar.',
        bodyText:
          'Guten Tag, anbei erhalten Sie Ihre ImmoScout24 Rechnung in Höhe von 34,99 EUR, fällig am 15.12.2026.',
        date: BASE_TIME - 10 * DAY_MS,
        isRead: true,
      },
    ],
    extraction: {
      kind: 'invoice',
      label: '€34.99 · ImmoScout24',
      amountValue: 34.99,
      amountCurrency: 'EUR',
      dueDate: '2026-12-15',
      vendor: 'ImmoScout24',
    },
  });

  const spotifyThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-spotify',
    subject: 'Your Spotify receipt',
    bucket: 'receipts',
    messages: [
      {
        remoteId: 'msg-spotify-1',
        fromName: 'Spotify',
        fromAddr: 'billing@spotify.com',
        snippet: 'Thanks for your payment of €10.99.',
        bodyText: 'Receipt for Spotify Premium Individual: €10.99 charged on 2026-12-05.',
        date: BASE_TIME - 13 * DAY_MS,
        isRead: true,
      },
    ],
    extraction: {
      kind: 'invoice',
      label: '€10.99 · Spotify',
      amountValue: 10.99,
      amountCurrency: 'EUR',
      vendor: 'Spotify',
    },
  });

  const dhlThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-dhl',
    subject: 'Ihr DHL Paket ist in Zustellung',
    bucket: 'receipts',
    messages: [
      {
        remoteId: 'msg-dhl-1',
        fromName: 'DHL Paket',
        fromAddr: 'noreply@dhl.de',
        snippet: 'Ihr Paket wird heute zwischen 11:00 und 13:30 Uhr zugestellt.',
        bodyText:
          'Guten Tag, Ihre DHL Sendung 00340434161094042557 befindet sich im Zustellfahrzeug und kommt heute an.',
        date: BASE_TIME - 1 * DAY_MS,
        isRead: true,
      },
    ],
    extraction: {
      kind: 'delivery',
      label: 'DHL · Out for delivery',
      carrier: 'DHL',
      trackingNumber: '00340434161094042557',
      status: 'Out for delivery',
    },
  });

  const zazzleThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-zazzle',
    subject: 'Your Zazzle verification code',
    bucket: 'notifications',
    messages: [
      {
        remoteId: 'msg-zazzle-1',
        fromName: 'Zazzle Security',
        fromAddr: 'no-reply@zazzle.com',
        snippet: 'Use verification code 482910 to sign in.',
        bodyText: 'Your Zazzle one-time verification code is 482910. It expires in 10 minutes.',
        date: BASE_TIME - 2 * 60 * 1000,
        isRead: false,
      },
    ],
    extraction: {
      kind: 'otp',
      label: 'Code 482910',
      code: '482910',
      vendor: 'Zazzle',
    },
  });

  const hikeThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-hike',
    subject: 'Weekend hike plan',
    bucket: 'personal',
    messages: [
      {
        remoteId: 'msg-hike-1',
        fromName: 'Jonas Meyer',
        fromAddr: 'jonas.meyer@example.com',
        snippet: 'Let us meet at 8:30 AM at the main station for the weekend hike!',
        bodyText:
          'Hey Alex, looking forward to the weekend hike on Saturday! Let us meet at 8:30 AM sharp at platform 4 and grab coffee before the train.',
        date: BASE_TIME - 2 * DAY_MS,
        isRead: false,
      },
    ],
  });

  const germanThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-german',
    subject: 'Kaffeetreffen nächste Woche',
    bucket: 'personal',
    messages: [
      {
        remoteId: 'msg-german-1',
        fromName: 'Clara Schulz',
        fromAddr: 'clara.schulz@example.com',
        snippet: 'Hallo Alex, hast du am Donnerstag Nachmittag Zeit für einen Kaffee?',
        bodyText:
          'Hallo Alex, hast du nächste Woche am Donnerstag Nachmittag Zeit für einen Kaffee? Ich würde mich sehr freuen, mal wieder zu plaudern. Liebe Grüße, Clara',
        date: BASE_TIME - 3 * DAY_MS,
        isRead: false,
      },
    ],
  });

  const followupThreadId = seedThread(db, {
    accountId,
    remoteThreadId: 'th-followup',
    subject: 'Contract review feedback',
    bucket: 'personal',
    messages: [
      {
        remoteId: 'msg-followup-1',
        fromName: 'Maya Patel',
        fromAddr: 'maya@studio.example',
        snippet: 'Could you confirm whether section 4 looks good before Friday?',
        bodyText:
          'Hi Alex, just checking in on the contract draft. Could you confirm whether section 4 looks good before Friday?',
        date: BASE_TIME - 4 * DAY_MS,
        isRead: false,
      },
    ],
    extraction: {
      kind: 'followup',
      label: 'Needs your reply · 4d',
      followupDirection: 'needs_your_reply',
      waitingDays: 4,
    },
  });

  // Add two sent messages for draft tone examples
  seedThread(db, {
    accountId,
    remoteThreadId: 'th-sent-1',
    subject: 'Re: Dinner tonight',
    bucket: 'personal',
    unreadCount: 0,
    messages: [
      {
        remoteId: 'msg-sent-1',
        fromName: 'Alex Weber',
        fromAddr: 'alex@example.com',
        snippet: 'Sounds great, see you at 7!',
        bodyText: 'Sounds great, see you at 7 at the Italian place! Cheers, Alex',
        date: BASE_TIME - 5 * DAY_MS,
        isSent: true,
        isRead: true,
      },
    ],
  });

  seedThread(db, {
    accountId,
    remoteThreadId: 'th-sent-2',
    subject: 'Re: Projektupdate',
    bucket: 'personal',
    unreadCount: 0,
    messages: [
      {
        remoteId: 'msg-sent-2',
        fromName: 'Alex Weber',
        fromAddr: 'alex@example.com',
        snippet: 'Danke dir, passt perfekt!',
        bodyText: 'Danke dir, das passt perfekt für mich. Bis morgen! LG Alex',
        date: BASE_TIME - 6 * DAY_MS,
        isSent: true,
        isRead: true,
      },
    ],
  });

  return {
    accountId,
    immoThreadId,
    spotifyThreadId,
    dhlThreadId,
    zazzleThreadId,
    hikeThreadId,
    germanThreadId,
    followupThreadId,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('askInbox — local deterministic mode (LLM disabled)', () => {
  it('answers invoice questions using structured extractions and returns clickable citation', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { immoThreadId } = seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'How much did I pay ImmoScout24?', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('€34.99');
    expect(result.answer).toContain('ImmoScout24');
    expect(result.citations.length).toBeGreaterThanOrEqual(1);
    expect(result.citations[0]?.threadId).toBe(immoThreadId);
    expect(result.citations[0]?.fromAddr).toBe('service@immobilienscout24.de');
  });

  it('aggregates totals for broad invoice queries across multiple invoices', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'Show my recent invoices', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('€34.99');
    expect(result.answer).toContain('€10.99');
    expect(result.answer).toContain('€45.98');
    expect(result.citations.length).toBe(2);
  });

  it('answers delivery questions with carrier status, tracking number, and citation', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { dhlThreadId } = seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'Where is my DHL package?', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('DHL');
    expect(result.answer).toContain('Out for delivery');
    expect(result.answer).toContain('00340434161094042557');
    expect(result.citations[0]?.threadId).toBe(dhlThreadId);
  });

  it('answers OTP questions with the exact verification code and citation', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { zazzleThreadId } = seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'What is my Zazzle code?', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('482910');
    expect(result.answer).toContain('Zazzle');
    expect(result.citations[0]?.threadId).toBe(zazzleThreadId);
  });

  it('answers follow-up questions using followup extractions and personal unread threads', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { followupThreadId } = seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'Which emails are unanswered?', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.citations.some((c) => c.threadId === followupThreadId)).toBe(true);
    expect(result.answer).toContain('Maya Patel');
    expect(result.answer).toContain('4 days');
  });

  it('finds general threads via FTS5 retrieval and cites them', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { hikeThreadId } = seedSampleInbox(db);

    const result = await askInbox(db, secrets, 'What time is the weekend hike?', {
      now: BASE_TIME,
    });

    expect(result.usedLlm).toBe(false);
    expect(result.citations[0]?.threadId).toBe(hikeThreadId);
    expect(result.citations[0]?.fromName).toBe('Jonas Meyer');
    expect(result.answer).toContain('8:30 AM');
    expect(result.answer).toContain('Jonas Meyer');
  });

  it('returns clean empty result without crashing on weird punctuation or no matches', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    seedSampleInbox(db);

    const weirdResult = await askInbox(db, secrets, '??? "test" ()*', {
      now: BASE_TIME,
    });
    expect(weirdResult.usedLlm).toBe(false);
    expect(weirdResult.citations).toEqual([]);
    expect(weirdResult.answer.toLowerCase()).toContain('no matching emails');

    const punctOnly = await askInbox(db, secrets, '??? ()* ::: ""', {
      now: BASE_TIME,
    });
    expect(punctOnly.usedLlm).toBe(false);
    expect(punctOnly.citations).toEqual([]);
  });

  it('respects accountId scoping across accounts', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    seedSampleInbox(db);

    insertAccount(db, {
      id: 'acc-work',
      kind: 'gmail',
      email: 'alex@work.example',
      displayName: 'Alex Work',
    });

    const result = await askInbox(db, secrets, 'What time is the weekend hike?', {
      accountId: 'acc-work',
      now: BASE_TIME,
    });

    expect(result.citations).toEqual([]);
    expect(result.usedLlm).toBe(false);
  });
});

describe('askInbox — chat LLM providers & decision-only fallback', () => {
  it('uses mocked Ollama /api/chat (with think: false for qwen3) and returns grounded LLM answer', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { hikeThreadId } = seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'ollama',
      llmEndpoint: 'http://127.0.0.1:11434/api/chat',
      llmModel: 'qwen3:4b',
    });

    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          message: {
            content: 'The weekend hike meets at 8:30 AM at platform 4 per Jonas Meyer [1].',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await askInbox(db, secrets, 'What time is the weekend hike?', {
      fetchImpl: fetchMock,
      now: BASE_TIME,
    });

    const capturedBody = capturedBodies[0];
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedBody).toBeDefined();
    expect(capturedBody?.stream).toBe(false);
    expect(capturedBody?.think).toBe(false);
    expect(capturedBody?.model).toBe('qwen3:4b');
    expect(result.usedLlm).toBe(true);
    expect(result.model).toBe('qwen3:4b');
    expect(result.answer).toContain('8:30 AM');
    expect(result.answer).toContain('[1]');
    expect(result.citations[0]?.threadId).toBe(hikeThreadId);
  });

  it('uses mocked Anthropic /v1/messages with required headers and returns grounded LLM answer', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { immoThreadId } = seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'anthropic',
      llmEndpoint: 'https://api.anthropic.com/v1/messages',
      llmModel: 'claude-haiku-4-5',
      llmApiKey: 'sk-ant-test-key',
    });

    let capturedHeaders: Record<string, string> = {};
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: 'You were billed €34.99 by ImmoScout24 (due 2026-12-15) [1].',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await askInbox(db, secrets, 'How much did I pay ImmoScout24?', {
      fetchImpl: fetchMock,
      now: BASE_TIME,
    });

    const capturedBody = capturedBodies[0];
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedHeaders['x-api-key']).toBe('sk-ant-test-key');
    expect(capturedHeaders['anthropic-version']).toBe('2023-06-01');
    expect(typeof capturedBody?.system).toBe('string');
    expect(result.usedLlm).toBe(true);
    expect(result.model).toBe('claude-haiku-4-5');
    expect(result.answer).toContain('€34.99');
    expect(result.citations[0]?.threadId).toBe(immoThreadId);
  });

  it('cleanly falls back to local synthesis when llmProvider is ollama-decision without calling fetch', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { immoThreadId } = seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'ollama-decision',
      llmEndpoint: 'http://127.0.0.1:11434/v1/systemone',
      llmModel: 'nimble',
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('Should never make a network call for decision-only models');
    });

    const result = await askInbox(db, secrets, 'How much did I pay ImmoScout24?', {
      fetchImpl: fetchMock,
      now: BASE_TIME,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('€34.99');
    expect(result.citations[0]?.threadId).toBe(immoThreadId);
  });

  it('returns null from callChatLlm for jev decision provider without making network calls', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'jev',
      llmEndpoint: 'https://api.typesafe.ai/v1/systemone',
      llmModel: 'jev-1',
      llmApiKey: 'jev-secret-key',
    });

    const fetchMock = vi.fn<typeof fetch>();
    const settings = getAppSettings(db, secrets);
    const res = await callChatLlm(
      settings,
      'jev-secret-key',
      [{ role: 'user', content: 'Hello' }],
      {
        fetchImpl: fetchMock,
      },
    );

    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to local synthesis gracefully when the chat LLM request fails', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'openai',
      llmEndpoint: 'https://api.openai.com/v1/chat/completions',
      llmModel: 'gpt-4o-mini',
      llmApiKey: 'sk-openai-test',
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('Internal server error', { status: 500 });
    });

    const result = await askInbox(db, secrets, 'What is my Zazzle code?', {
      fetchImpl: fetchMock,
      now: BASE_TIME,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.usedLlm).toBe(false);
    expect(result.answer).toContain('482910');
  });
});

describe('draftReply — local fallback and chat LLM modes', () => {
  it('generates a German local starter reply with and without instruction', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { germanThreadId } = seedSampleInbox(db);

    const basic = await draftReply(db, secrets, germanThreadId);
    expect(basic.usedLlm).toBe(false);
    expect(basic.bodyText).toContain('Hallo Clara,');
    expect(basic.bodyText).toContain('vielen Dank für deine Nachricht');
    expect(basic.bodyText).toContain('Viele Grüße\nAlex');

    const withInstruction = await draftReply(db, secrets, germanThreadId, {
      instruction: 'Donnerstag um 15 Uhr passt mir super',
    });
    expect(withInstruction.usedLlm).toBe(false);
    expect(withInstruction.bodyText).toContain('Hallo Clara,');
    expect(withInstruction.bodyText).toContain('Donnerstag um 15 Uhr passt mir super.');
  });

  it('generates an English local starter reply with and without instruction', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { hikeThreadId } = seedSampleInbox(db);

    const basic = await draftReply(db, secrets, hikeThreadId);
    expect(basic.usedLlm).toBe(false);
    expect(basic.bodyText).toContain('Hi Jonas,');
    expect(basic.bodyText).toContain('Thanks for reaching out');
    expect(basic.bodyText).toContain('Best,\nAlex');

    const withInstruction = await draftReply(db, secrets, hikeThreadId, {
      instruction: 'Count me in, I will bring sandwiches for everyone',
    });
    expect(withInstruction.usedLlm).toBe(false);
    expect(withInstruction.bodyText).toContain('Hi Jonas,');
    expect(withInstruction.bodyText).toContain(
      'Count me in, I will bring sandwiches for everyone.',
    );
  });

  it('generates an English reply via mocked OpenAI chat LLM including tone examples and instruction', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { hikeThreadId } = seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'openai',
      llmEndpoint: 'https://api.openai.com/v1/chat/completions',
      llmModel: 'gpt-4o-mini',
      llmApiKey: 'sk-test-openai',
    });

    let capturedHeaders: Record<string, string> = {};
    let capturedPrompt = '';
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedPrompt = parsed.messages.map((m) => m.content).join('\n');
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```text\nSubject: Re: Weekend hike plan\n\nHi Jonas,\n\n8:30 AM at platform 4 sounds great — I will bring snacks!\n\nCheers,\nAlex\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await draftReply(db, secrets, hikeThreadId, {
      instruction: 'Say 8:30 works and I will bring snacks',
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedHeaders.authorization).toBe('Bearer sk-test-openai');
    expect(capturedPrompt).toContain('Sounds great, see you at 7');
    expect(capturedPrompt).toContain('Say 8:30 works and I will bring snacks');
    expect(result.usedLlm).toBe(true);
    expect(result.model).toBe('gpt-4o-mini');
    expect(result.bodyText).not.toContain('```');
    expect(result.bodyText).not.toContain('Subject:');
    expect(result.bodyText).toContain('Hi Jonas,');
    expect(result.bodyText).toContain('bring snacks');
  });

  it('generates a German reply via mocked Ollama chat LLM', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();
    const { germanThreadId } = seedSampleInbox(db);

    updateAppSettings(db, secrets, {
      llmEnabled: true,
      llmProvider: 'ollama',
      llmEndpoint: 'http://127.0.0.1:11434/api/chat',
      llmModel: 'qwen3:4b',
    });

    let capturedPrompt = '';
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ role: string; content: string }>;
      };
      capturedPrompt = parsed.messages.map((m) => m.content).join('\n');
      return new Response(
        JSON.stringify({
          message: {
            content:
              'Hallo Clara,\n\nja, Donnerstag um 15 Uhr passt mir super! Wollen wir uns im Café am Markt treffen?\n\nLG Alex',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const result = await draftReply(db, secrets, germanThreadId, {
      instruction: 'Donnerstag 15 Uhr im Café am Markt vorschlagen',
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(capturedPrompt).toContain('German');
    expect(result.usedLlm).toBe(true);
    expect(result.model).toBe('qwen3:4b');
    expect(result.bodyText).toContain('Hallo Clara,');
    expect(result.bodyText).toContain('Café am Markt');
  });

  it('returns an error when the thread does not exist', async () => {
    const db = createTempDb();
    const secrets = createMemorySecretStore();

    const result = await draftReply(db, secrets, 999999);
    expect(result.usedLlm).toBe(false);
    expect(result.bodyText).toBe('');
    expect(result.error).toBe('Thread not found');
  });
});
