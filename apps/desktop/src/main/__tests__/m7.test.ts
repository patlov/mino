import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLlmPayload,
  LLM_MAX_TEXT_CHARS,
  parseLlmDecisionJson,
  parseSystemOneResponse,
  runLlmFallbackForAccount,
} from '../classify/llm.js';
import { type MailDatabase, openDatabase } from '../db/index.js';
import {
  classifyAccountThreads,
  insertAccount,
  rebuildImapThreads,
  upsertFolders,
  upsertMessagesBatch,
} from '../db/queries.js';
import {
  buildGitHubNewIssueUrl,
  formatPaperCutIssueBody,
  isValidGitHubRepoSlug,
  submitPaperCut,
} from '../papercut.js';
import type { RawMessage } from '../providers/types.js';
import type { SecretStore } from '../secrets.js';
import {
  allowImageSender,
  getAppSettings,
  listAllowedImageSenders,
  llmApiKeySecretName,
  revokeImageSender,
  updateAppSettings,
} from '../settings.js';

const tempDirs: string[] = [];

function createTempDb(): { db: MailDatabase; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'stack-mail-m7-'));
  tempDirs.push(dir);
  return { db: openDatabase(join(dir, 'mail.db')), dir };
}

function createMemorySecretStore(): SecretStore {
  const store = new Map<string, string>();
  return {
    get: (k) => store.get(k) ?? null,
    set: (k, v) => {
      store.set(k, v);
    },
    delete: (k) => {
      store.delete(k);
    },
  };
}

function makeRaw(overrides: Partial<RawMessage> & { remoteId: string }): RawMessage {
  return {
    folderRemoteId: 'INBOX',
    folderRole: 'inbox',
    references: [],
    from: { name: 'Sender', address: 'sender@example.com' },
    to: [{ name: 'Me', address: 'me@example.com' }],
    cc: [],
    subject: 'Test',
    snippet: '',
    date: Date.now(),
    size: 1024,
    flags: [],
    hasAttachments: false,
    headers: {},
    isRead: false,
    isStarred: false,
    inInbox: true,
    isDraft: false,
    isSent: false,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('Settings & Remote-image Allowlist', () => {
  it('stores settings safely and keeps LLM API keys out of SQLite', () => {
    const { db } = createTempDb();
    const secrets = createMemorySecretStore();
    try {
      const defaults = getAppSettings(db, secrets);
      expect(defaults.syncWindowDays).toBe(90);
      expect(defaults.llmEnabled).toBe(false);
      expect(defaults.llmHasApiKey).toBe(false);

      const updated = updateAppSettings(db, secrets, {
        syncWindowDays: 180,
        paperCutRepo: 'acme/stack-mail',
        llmEnabled: true,
        llmProvider: 'openai',
        llmModel: 'gpt-4o-mini',
        llmApiKey: 'sk-test-secret-123',
      });
      expect(updated.syncWindowDays).toBe(180);
      expect(updated.paperCutRepo).toBe('acme/stack-mail');
      expect(updated.llmEnabled).toBe(true);
      expect(updated.llmHasApiKey).toBe(true);
      expect(secrets.get(llmApiKeySecretName('openai'))).toBe('sk-test-secret-123');

      // Switching provider does not reuse OpenAI's API key for Anthropic
      const switched = updateAppSettings(db, secrets, { llmProvider: 'anthropic' });
      expect(switched.llmHasApiKey).toBe(false);
      updateAppSettings(db, secrets, { llmProvider: 'openai' });

      // Verify secret is NEVER stored in SQLite app_settings table
      const rows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{
        key: string;
        value: string;
      }>;
      expect(rows.some((r) => r.value.includes('sk-test-secret-123'))).toBe(false);

      const cleared = updateAppSettings(db, secrets, { llmApiKey: null });
      expect(cleared.llmHasApiKey).toBe(false);
      expect(secrets.get(llmApiKeySecretName('openai'))).toBeNull();
    } finally {
      db.close();
    }
  });

  it('normalizes, persists, and revokes per-sender image allowlist entries', () => {
    const { db } = createTempDb();
    try {
      expect(listAllowedImageSenders(db)).toEqual([]);
      allowImageSender(db, '  Newsletter@Studio.DE ');
      allowImageSender(db, 'newsletter@studio.de');
      expect(listAllowedImageSenders(db).map((s) => s.address)).toEqual(['newsletter@studio.de']);

      revokeImageSender(db, 'NEWSLETTER@STUDIO.DE');
      expect(listAllowedImageSenders(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('Optional LLM Classifier Fallback', () => {
  it('truncates payload text to 500 chars and parses strict JSON decisions', () => {
    const payload = buildLlmPayload({
      senderAddress: 'Hello@Startup.io',
      senderName: 'Startup Team',
      subject: 'Quick note',
      bodyText: 'A'.repeat(1200),
      snippet: 'short',
      signals: ['Role address: hello@'],
    });
    expect(payload.senderAddress).toBe('hello@startup.io');
    expect(payload.textPreview.length).toBe(LLM_MAX_TEXT_CHARS);

    expect(parseLlmDecisionJson('{"bucket":"newsletters","confidence":0.85}')).toEqual({
      bucket: 'newsletters',
      confidence: 0.85,
    });
    expect(parseLlmDecisionJson('```json\n{"bucket":"personal","confidence":0.9}\n```')).toEqual({
      bucket: 'personal',
      confidence: 0.9,
    });
    expect(parseLlmDecisionJson('{"bucket":"unknown","confidence":0.9}')).toBeNull();
    expect(parseLlmDecisionJson('{"bucket":"personal","confidence":1.5}')).toBeNull();
    expect(parseLlmDecisionJson('not json')).toBeNull();
  });

  it('stays off by default, gates strictly to weakSingleSoftSignal, checks threshold >= 0.7, and caches per sender', async () => {
    const { db } = createTempDb();
    const secrets = createMemorySecretStore();
    try {
      const accountId = 'acc-llm-1';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });
      const folderMap = upsertFolders(db, accountId, [
        { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
      ]);

      const now = Date.now();
      // 1 & 2: Two threads from same weak-single-soft-signal sender (`hello@` with neutral subject)
      // 3: Low-confidence weak sender (`team@`) -> should NOT override `other`
      // 4: Strong `noreply@` sender (`weakSingleSoftSignal === false`) -> should NEVER call LLM
      upsertMessagesBatch(
        db,
        accountId,
        [
          makeRaw({
            remoteId: 'INBOX:1',
            rfcMessageId: '<w1@craft.example>',
            from: { name: 'Craft Studio', address: 'hello@craft.example' },
            subject: 'Autumn thoughts from Berlin',
            snippet: 'Sharing a few notes on our studio work.',
            date: now - 1000,
          }),
          makeRaw({
            remoteId: 'INBOX:2',
            rfcMessageId: '<w2@craft.example>',
            from: { name: 'Craft Studio', address: 'hello@craft.example' },
            subject: 'Follow-up studio notes',
            snippet: 'Another quick note.',
            date: now - 2000,
          }),
          makeRaw({
            remoteId: 'INBOX:3',
            rfcMessageId: '<w3@unclear.example>',
            from: { name: 'Team', address: 'team@unclear.example' },
            subject: 'Quick update',
            snippet: 'Something vague.',
            date: now - 3000,
          }),
          makeRaw({
            remoteId: 'INBOX:4',
            rfcMessageId: '<nr1@system.example>',
            from: { name: 'System', address: 'noreply@system.example' },
            subject: 'Status log',
            snippet: 'Automated status.',
            date: now - 4000,
          }),
          makeRaw({
            remoteId: 'INBOX:5',
            rfcMessageId: '<esp1@founder.example>',
            from: { name: 'Anna Founder', address: 'anna@founder.example' },
            subject: 'Checking in after demo',
            snippet: 'Great chatting yesterday!',
            headers: { received: 'from o2.ptr123.sendgrid.net' },
            date: now - 5000,
          }),
        ],
        folderMap,
      );

      rebuildImapThreads(db, accountId);
      classifyAccountThreads(db, accountId);

      const mockFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const userPayload = JSON.parse(
          body.messages?.find((m) => m.role === 'user')?.content ?? '{}',
        ) as { senderAddress?: string };

        const decision =
          userPayload.senderAddress === 'hello@craft.example' ||
          userPayload.senderAddress === 'anna@founder.example'
            ? { bucket: 'personal', confidence: 0.88 }
            : { bucket: 'marketing', confidence: 0.52 }; // below 0.7 threshold

        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify(decision) } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      // Off by default -> 0 calls
      const offRes = await runLlmFallbackForAccount(db, secrets, accountId, {
        fetchImpl: mockFetch,
      });
      expect(offRes).toEqual({ updatedThreads: 0, networkCalls: 0 });
      expect(mockFetch).not.toHaveBeenCalled();

      // Enable LLM fallback
      updateAppSettings(db, secrets, {
        llmEnabled: true,
        llmProvider: 'openai',
        llmApiKey: 'sk-test',
      });

      const onRes = await runLlmFallbackForAccount(db, secrets, accountId, {
        fetchImpl: mockFetch,
      });
      // 3 unique weak-signal senders called (`hello@craft.example`, `team@unclear.example`, and ESP-only `anna@founder.example` whose source is 'header').
      // `noreply@system.example` was NOT called because weakSingleSoftSignal is false!
      expect(onRes.networkCalls).toBe(3);
      // Both threads from `hello@craft.example` + ESP-only `anna@founder.example` updated (0.88 >= 0.7); `team@unclear.example` stayed `other` (0.52 < 0.7)
      expect(onRes.updatedThreads).toBe(3);

      const rows = db
        .prepare('SELECT subject, bucket, bucket_source AS source FROM threads ORDER BY id ASC')
        .all() as Array<{ subject: string; bucket: string; source: string }>;
      const bySubject = new Map(rows.map((r) => [r.subject, r]));
      expect(bySubject.get('Autumn thoughts from Berlin')).toMatchObject({
        bucket: 'personal',
        source: 'llm',
      });
      expect(bySubject.get('Follow-up studio notes')).toMatchObject({
        bucket: 'personal',
        source: 'llm',
      });
      expect(bySubject.get('Quick update')).toMatchObject({
        bucket: 'other',
        source: 'rule',
      });
      expect(bySubject.get('Status log')).toMatchObject({
        bucket: 'other',
        source: 'rule',
      });

      // Running again makes 0 network calls because both senders are cached!
      const secondRes = await runLlmFallbackForAccount(db, secrets, accountId, {
        fetchImpl: mockFetch,
      });
      expect(secondRes.networkCalls).toBe(0);
    } finally {
      db.close();
    }
  });

  it('supports local Ollama Decision Models (Jev /v1/systemone) and classifies unknown un-replied personal senders while preserving replied threads', async () => {
    expect(
      parseSystemOneResponse({
        answers: { bucket: { value: 'receipts', probability: 0.94 } },
      }),
    ).toEqual({ bucket: 'receipts', confidence: 0.94 });

    expect(
      parseSystemOneResponse({
        results: [{ name: 'bucket', choice: 'marketing', probabilities: { marketing: 0.87 } }],
      }),
    ).toEqual({ bucket: 'marketing', confidence: 0.87 });

    const { db } = createTempDb();
    const secrets = createMemorySecretStore();

    try {
      const accountId = 'acc-jev-1';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });

      const folderMap = upsertFolders(db, accountId, [
        { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
      ]);
      const now = Date.now();
      upsertMessagesBatch(
        db,
        accountId,
        [
          // Unknown sender that slipped into personal (no automation headers or regex hit)
          makeRaw({
            remoteId: 'INBOX:1',
            rfcMessageId: '<unknown@boutique.de>',
            from: { name: 'Anna Boutique', address: 'anna@boutique.de' },
            subject: 'Frühjahrskollektion ist da',
            snippet: 'Entdecke unsere handgefertigten Keramik-Stücke ab heute im Shop.',
            date: now - 1000,
          }),
          // Known friend we previously replied to — MUST NEVER be sent to AI
          makeRaw({
            remoteId: 'INBOX:2',
            rfcMessageId: '<friend@personal.de>',
            from: { name: 'Max', address: 'max@personal.de' },
            subject: 'Kaffee morgen?',
            snippet: 'Hast du morgen Nachmittag kurz Zeit?',
            date: now - 2000,
          }),
        ],
        folderMap,
      );
      db.prepare(
        `INSERT INTO senders (address, domain, display_name, received_count, user_replied_count, last_seen)
         VALUES ('max@personal.de', 'personal.de', 'Max', 3, 2, ?)`,
      ).run(now);

      rebuildImapThreads(db, accountId);
      classifyAccountThreads(db, accountId);

      // Enable local Ollama Decision Model (no API key required!)
      updateAppSettings(db, secrets, {
        llmEnabled: true,
        llmProvider: 'ollama-decision',
        llmModel: 'nimble',
        llmEndpoint: 'http://127.0.0.1:11434/v1/systemone',
        llmClassifyUnknownPersonal: true,
      });

      const seenSenders: string[] = [];
      const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          model?: string;
          state?: { senderAddress?: string };
          questions?: {
            bucket?: {
              type?: string;
              instructions?: string;
              criteria?: Record<string, string>;
            };
          };
        };
        expect(body.model).toBe('nimble');
        expect(body.questions?.bucket?.type).toBe('choice');
        expect(typeof body.questions?.bucket?.instructions).toBe('string');
        expect(body.questions?.bucket?.criteria?.receipts).toBeTruthy();
        const sender = body.state?.senderAddress ?? '';
        seenSenders.push(sender);

        return new Response(
          JSON.stringify({
            model: 'nimble',
            answers: {
              bucket: {
                type: 'choice',
                choice: sender === 'anna@boutique.de' ? 'marketing' : 'personal',
                probabilities:
                  sender === 'anna@boutique.de'
                    ? { marketing: 0.93, personal: 0.04 }
                    : { personal: 0.95, marketing: 0.02 },
                confidence: 0.88,
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const res = await runLlmFallbackForAccount(db, secrets, accountId, {
        fetchImpl: mockFetch,
      });

      // Only unknown sender was sent to AI; replied friend was skipped!
      expect(seenSenders).toEqual(['anna@boutique.de']);
      expect(res).toEqual({ updatedThreads: 1, networkCalls: 1 });

      const rows = db
        .prepare('SELECT subject, bucket, bucket_source AS source FROM threads')
        .all() as Array<{ subject: string; bucket: string; source: string }>;
      const bySubject = new Map(rows.map((r) => [r.subject, r]));
      expect(bySubject.get('Frühjahrskollektion ist da')).toMatchObject({
        bucket: 'marketing',
        source: 'llm',
      });
      expect(bySubject.get('Kaffee morgen?')).toMatchObject({
        bucket: 'personal',
        source: 'rule',
      });
    } finally {
      db.close();
    }
  });

  it('streams onProgress updates and stops cleanly when aborted mid-run while keeping completed updates', async () => {
    const { db } = createTempDb();
    const secrets = createMemorySecretStore();
    try {
      const accountId = 'acc-abort-1';
      insertAccount(db, {
        id: accountId,
        kind: 'imap',
        email: 'me@example.com',
        displayName: 'Me',
      });
      const folderMap = upsertFolders(db, accountId, [
        { remoteId: 'INBOX', name: 'Inbox', role: 'inbox' },
      ]);
      const now = Date.now();
      upsertMessagesBatch(
        db,
        accountId,
        [
          makeRaw({
            remoteId: 'INBOX:101',
            rfcMessageId: '<abort1@shop-one.example>',
            from: { name: 'Atelier Nord', address: 'hello@shop-one.example' },
            subject: 'Fruehjahrskollektion',
            snippet: 'Unsere neuen Keramik-Stuecke sind im Studio.',
            date: now - 1000,
          }),
          makeRaw({
            remoteId: 'INBOX:102',
            rfcMessageId: '<abort2@shop-two.example>',
            from: { name: 'Studio Zwei', address: 'hello@shop-two.example' },
            subject: 'Willkommen bei Studio Zwei',
            snippet: 'Schoen dass du dabei bist.',
            date: now - 2000,
          }),
          makeRaw({
            remoteId: 'INBOX:103',
            rfcMessageId: '<abort3@shop-three.example>',
            from: { name: 'Werk Drei', address: 'hello@shop-three.example' },
            subject: 'Neuheiten im April',
            snippet: 'Unsere neuen Stuecke sind da.',
            date: now - 3000,
          }),
        ],
        folderMap,
      );

      rebuildImapThreads(db, accountId);
      classifyAccountThreads(db, accountId);

      updateAppSettings(db, secrets, {
        llmEnabled: true,
        llmProvider: 'ollama-decision',
        llmEndpoint: 'http://127.0.0.1:11434/v1/systemone',
        llmModel: 'nimble',
        llmClassifyUnknownPersonal: true,
      });

      const controller = new AbortController();
      const progressEvents: Array<{
        processed: number;
        total: number;
        updatedThreads: number;
        currentSender?: string;
      }> = [];

      let callCount = 0;
      const mockFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (init?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        callCount += 1;
        if (callCount === 2) {
          controller.abort();
          throw new DOMException('Aborted', 'AbortError');
        }
        return new Response(
          JSON.stringify({
            answers: {
              bucket: {
                choice: 'receipts',
                probabilities: { receipts: 0.92, personal: 0.08 },
                confidence: 0.92,
              },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const res = await runLlmFallbackForAccount(db, secrets, accountId, {
        fetchImpl: mockFetch,
        signal: controller.signal,
        onProgress: (p) => progressEvents.push(p),
      });

      expect(res.cancelled).toBe(true);
      expect(res.networkCalls).toBe(1);
      expect(res.updatedThreads).toBe(1);
      expect(res.failedCalls ?? 0).toBe(0);
      expect(progressEvents.length).toBeGreaterThanOrEqual(2);
      expect(progressEvents[0]?.total).toBe(3);

      // The first sender's update was preserved and cached despite aborting on sender #2
      const updated = db
        .prepare('SELECT bucket, bucket_source AS source FROM threads WHERE subject = ?')
        .get('Fruehjahrskollektion') as { bucket: string; source: string };
      expect(updated).toEqual({ bucket: 'receipts', source: 'llm' });

      const untouched = db
        .prepare('SELECT bucket, bucket_source AS source FROM threads WHERE subject = ?')
        .get('Neuheiten im April') as { bucket: string; source: string };
      expect(untouched).toEqual({ bucket: 'other', source: 'rule' });
    } finally {
      db.close();
    }
  });
});

describe('Paper-Cut Reporter', () => {
  it('validates repo slug, formats issue body, and opens pre-filled GitHub issue URL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-mail-pc-'));
    tempDirs.push(dir);

    expect(isValidGitHubRepoSlug('acme/stack-mail')).toBe(true);
    expect(isValidGitHubRepoSlug('not a repo')).toBe(false);
    expect(isValidGitHubRepoSlug('../..')).toBe(false);
    expect(isValidGitHubRepoSlug('./repo')).toBe(false);

    const body = formatPaperCutIssueBody({
      description: 'Search focus shortcut misses when reader iframe was clicked.',
      appVersion: '0.1.0',
      electronVersion: '45.8.2',
      osInfo: 'darwin 24.0.0 (arm64)',
    });
    expect(body).toContain('Mino 0.1.0');
    expect(body).toContain('darwin 24.0.0 (arm64)');

    const url = buildGitHubNewIssueUrl('acme/stack-mail', 'Search focus paper cut', body);
    expect(url).toContain('https://github.com/acme/stack-mail/issues/new?');
    expect(url).toContain('labels=paper-cut');

    const openedUrls: string[] = [];
    const tinyPng =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    const resWithShot = await submitPaperCut(
      {
        title: 'Small focus glitch',
        description: 'Details here',
        repo: 'acme/stack-mail',
        includeScreenshot: true,
        screenshotDataUrl: tinyPng,
        appVersion: '0.1.0',
        electronVersion: '45.8.2',
        osInfo: 'darwin (arm64)',
      },
      {
        openExternal: async (u) => {
          openedUrls.push(u);
        },
        tempDir: dir,
      },
    );
    expect(resWithShot.ok).toBe(true);
    expect(resWithShot.mode).toBe('browser');
    expect(resWithShot.screenshotPath).toBeTruthy();
    expect(existsSync(resWithShot.screenshotPath ?? '')).toBe(true);
    expect(openedUrls).toHaveLength(1);

    const resWithoutShot = await submitPaperCut(
      {
        title: 'No screenshot report',
        description: 'Details here',
        repo: 'acme/stack-mail',
        includeScreenshot: false,
        screenshotDataUrl: tinyPng,
        appVersion: '0.1.0',
        electronVersion: '45.8.2',
        osInfo: 'darwin (arm64)',
      },
      {
        openExternal: async (u) => {
          openedUrls.push(u);
        },
        tempDir: dir,
      },
    );
    expect(resWithoutShot.ok).toBe(true);
    expect(resWithoutShot.screenshotPath).toBeUndefined();
  });
});
