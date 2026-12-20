import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtractionKind } from '../../shared/ipc.js';
import {
  createAgentRule,
  deleteAgentRule,
  findMatchingThreadsForRule,
  listAgentRules,
  parseAgentRulePrompt,
  previewAgentRule,
  runAgentRule,
  runAllEnabledAgentRules,
  toggleAgentRule,
} from '../agent/rules.js';
import { type MailDatabase, openDatabase } from '../db/index.js';
import { insertAccount, loadStackOverrides } from '../db/queries.js';

const MS_PER_DAY = 86_400_000;
const tempDirs: string[] = [];

function createTempDb(): { db: MailDatabase; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'mino-agent-rules-'));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, 'mail.db'));
  insertAccount(db, {
    id: 'acc-1',
    kind: 'imap',
    email: 'me@example.com',
    displayName: 'Me',
  });
  return { db, dir };
}

interface SeedThreadOpts {
  subject: string;
  fromAddr: string;
  fromName?: string;
  bucket?: string;
  lastDate: number;
  isRead?: boolean;
  isStarred?: boolean;
  inInbox?: boolean;
  isDraft?: boolean;
  extraction?: {
    kind: ExtractionKind;
    label?: string;
    amountValue?: number | null;
    amountCurrency?: string | null;
    code?: string | null;
  };
}

let seedCounter = 0;

function seedThread(
  db: MailDatabase,
  opts: SeedThreadOpts,
): { threadId: number; messageId: number } {
  seedCounter += 1;
  const isRead = opts.isRead ?? false;
  const inInbox = opts.inInbox ?? true;
  const isDraft = opts.isDraft ?? false;
  const isStarred = opts.isStarred ?? false;
  const bucket = opts.bucket ?? 'personal';
  const fromName = opts.fromName ?? '';

  const threadInfo = db
    .prepare(
      `INSERT INTO threads (
         account_id, remote_thread_id, subject, last_date, unread_count, message_count, bucket, bucket_source
       ) VALUES ('acc-1', ?, ?, ?, ?, 1, ?, 'rule')`,
    )
    .run(`rt-${seedCounter}`, opts.subject, opts.lastDate, isRead ? 0 : 1, bucket);
  const threadId = Number(threadInfo.lastInsertRowid);

  const msgInfo = db
    .prepare(
      `INSERT INTO messages (
         account_id, remote_id, thread_id, from_addr, from_name, subject, snippet, date,
         is_read, is_starred, in_inbox, is_draft
       ) VALUES ('acc-1', ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)`,
    )
    .run(
      `rm-${seedCounter}`,
      threadId,
      opts.fromAddr,
      fromName,
      opts.subject,
      opts.lastDate,
      isRead ? 1 : 0,
      isStarred ? 1 : 0,
      inInbox ? 1 : 0,
      isDraft ? 1 : 0,
    );
  const messageId = Number(msgInfo.lastInsertRowid);

  if (opts.extraction) {
    db.prepare(
      `INSERT INTO thread_extractions (
         thread_id, kind, label, code, amount_value, amount_currency, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      threadId,
      opts.extraction.kind,
      opts.extraction.label ?? opts.extraction.kind,
      opts.extraction.code ?? null,
      opts.extraction.amountValue ?? null,
      opts.extraction.amountCurrency ?? null,
      opts.lastDate,
    );
  }

  return { threadId, messageId };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseAgentRulePrompt', () => {
  it('parses core English and German rules accurately', () => {
    const r1 = parseAgentRulePrompt('Archive marketing emails older than 7 days');
    expect('error' in r1).toBe(false);
    if (!('error' in r1)) {
      expect(r1.actionType).toBe('archive');
      expect(r1.conditions).toEqual({ bucket: 'marketing', olderThanDays: 7 });
      expect(r1.name.length).toBeLessThanOrEqual(60);
      expect(r1.explanation).toBe('Archive marketing threads older than 7 days');
    }

    const r2 = parseAgentRulePrompt('Move emails from riedel.com to marketing');
    expect('error' in r2).toBe(false);
    if (!('error' in r2)) {
      expect(r2.actionType).toBe('move_bucket');
      expect(r2.targetBucket).toBe('marketing');
      // Must NOT confuse target bucket `marketing` with source bucket!
      expect(r2.conditions).toEqual({ senderContains: 'riedel.com' });
    }

    const r3 = parseAgentRulePrompt('Star any invoice over 100 EUR');
    expect('error' in r3).toBe(false);
    if (!('error' in r3)) {
      expect(r3.actionType).toBe('star');
      expect(r3.conditions).toEqual({ extractionKind: 'invoice', minAmount: 100 });
    }

    const r4 = parseAgentRulePrompt('Mark newsletters from substack as read');
    expect('error' in r4).toBe(false);
    if (!('error' in r4)) {
      expect(r4.actionType).toBe('mark_read');
      expect(r4.conditions).toEqual({ bucket: 'newsletters', senderContains: 'substack' });
    }

    const r5 = parseAgentRulePrompt('Archiviere Werbung älter als 14 Tage');
    expect('error' in r5).toBe(false);
    if (!('error' in r5)) {
      expect(r5.actionType).toBe('archive');
      expect(r5.conditions).toEqual({ bucket: 'marketing', olderThanDays: 14 });
    }

    const r6 = parseAgentRulePrompt('Archive OTP codes older than 1 day');
    expect('error' in r6).toBe(false);
    if (!('error' in r6)) {
      expect(r6.actionType).toBe('archive');
      expect(r6.conditions).toEqual({ extractionKind: 'otp', olderThanDays: 1 });
    }
  });

  it('supports weeks/months, currency formats, quoted senders/subjects, unread, and German actions', () => {
    const weeks = parseAgentRulePrompt('Clean up promos older than 2 weeks');
    expect('error' in weeks).toBe(false);
    if (!('error' in weeks)) {
      expect(weeks.actionType).toBe('archive');
      expect(weeks.conditions).toEqual({ bucket: 'marketing', olderThanDays: 14 });
    }

    const months = parseAgentRulePrompt('Auto-archive notifications > 30d');
    expect('error' in months).toBe(false);
    if (!('error' in months)) {
      expect(months.actionType).toBe('archive');
      expect(months.conditions).toEqual({ bucket: 'notifications', olderThanDays: 30 });
    }

    const deAge = parseAgentRulePrompt('Aufräumen: Benachrichtigungen über 14 Tage alt');
    expect('error' in deAge).toBe(false);
    if (!('error' in deAge)) {
      expect(deAge.actionType).toBe('archive');
      expect(deAge.conditions).toEqual({ bucket: 'notifications', olderThanDays: 14 });
    }

    const deMove = parseAgentRulePrompt('Verschiebe E-Mails von amazon nach Bestellungen');
    expect('error' in deMove).toBe(false);
    if (!('error' in deMove)) {
      expect(deMove.actionType).toBe('move_bucket');
      expect(deMove.targetBucket).toBe('receipts');
      expect(deMove.conditions).toEqual({ senderContains: 'amazon' });
    }

    const deMarkRead = parseAgentRulePrompt('Markiere ungelesene Benachrichtigungen als gelesen');
    expect('error' in deMarkRead).toBe(false);
    if (!('error' in deMarkRead)) {
      expect(deMarkRead.actionType).toBe('mark_read');
      expect(deMarkRead.conditions).toEqual({ bucket: 'notifications', unreadOnly: true });
    }

    const quotedSender = parseAgentRulePrompt('Archive emails from "Dense Discovery" after 7 days');
    expect('error' in quotedSender).toBe(false);
    if (!('error' in quotedSender)) {
      expect(quotedSender.actionType).toBe('archive');
      expect(quotedSender.conditions).toEqual({
        senderContains: 'Dense Discovery',
        olderThanDays: 7,
      });
    }

    const atDomain = parseAgentRulePrompt('Star emails with subject "alert" from @substack.com');
    expect('error' in atDomain).toBe(false);
    if (!('error' in atDomain)) {
      expect(atDomain.actionType).toBe('star');
      expect(atDomain.conditions).toEqual({
        subjectContains: 'alert',
        senderContains: 'substack.com',
      });
    }

    const deSubject = parseAgentRulePrompt('Markiere E-Mails mit Betreff "Rechnung"');
    expect('error' in deSubject).toBe(false);
    if (!('error' in deSubject)) {
      expect(deSubject.actionType).toBe('star');
      // Quoted subject word "Rechnung" must NOT leak into extractionKind
      expect(deSubject.conditions).toEqual({ subjectContains: 'Rechnung' });
    }

    const euroSymbol = parseAgentRulePrompt('Flag bills over €100');
    expect('error' in euroSymbol).toBe(false);
    if (!('error' in euroSymbol)) {
      expect(euroSymbol.actionType).toBe('star');
      expect(euroSymbol.conditions).toEqual({ extractionKind: 'invoice', minAmount: 100 });
    }

    const dollar = parseAgentRulePrompt('Highlight invoices above $50');
    expect('error' in dollar).toBe(false);
    if (!('error' in dollar)) {
      expect(dollar.actionType).toBe('star');
      expect(dollar.conditions).toEqual({ extractionKind: 'invoice', minAmount: 50 });
    }

    const deAmount = parseAgentRulePrompt('Markiere Rechnungen über 200 Euro');
    expect('error' in deAmount).toBe(false);
    if (!('error' in deAmount)) {
      expect(deAmount.actionType).toBe('star');
      expect(deAmount.conditions).toEqual({ extractionKind: 'invoice', minAmount: 200 });
    }

    const gteEuro = parseAgentRulePrompt('Star invoices >= 100€');
    expect('error' in gteEuro).toBe(false);
    if (!('error' in gteEuro)) {
      expect(gteEuro.actionType).toBe('star');
      expect(gteEuro.conditions).toEqual({ extractionKind: 'invoice', minAmount: 100 });
    }

    const delivery = parseAgentRulePrompt('Archive deliveries older than 2 months');
    expect('error' in delivery).toBe(false);
    if (!('error' in delivery)) {
      expect(delivery.actionType).toBe('archive');
      expect(delivery.conditions).toEqual({ extractionKind: 'delivery', olderThanDays: 60 });
    }

    const followup = parseAgentRulePrompt('Star unanswered emails older than 3 days');
    expect('error' in followup).toBe(false);
    if (!('error' in followup)) {
      expect(followup.actionType).toBe('star');
      expect(followup.conditions).toEqual({ extractionKind: 'followup', olderThanDays: 3 });
    }
  });

  it('rejects overly broad rules with no conditions and refuses destructive delete/trash prompts', () => {
    const broad1 = parseAgentRulePrompt('archive everything');
    expect('error' in broad1).toBe(true);

    const broad2 = parseAgentRulePrompt('Archiviere alles');
    expect('error' in broad2).toBe(true);

    const broad3 = parseAgentRulePrompt('Move everything to marketing');
    expect('error' in broad3).toBe(true);

    const del1 = parseAgentRulePrompt('Delete marketing emails older than 7 days');
    expect('error' in del1).toBe(true);
    if ('error' in del1) {
      expect(del1.error.toLowerCase()).toContain('delete');
    }

    const del2 = parseAgentRulePrompt('Trash promos older than 14 days');
    expect('error' in del2).toBe(true);

    const del3 = parseAgentRulePrompt('Lösche Werbung älter als 7 Tage');
    expect('error' in del3).toBe(true);

    const del4 = parseAgentRulePrompt('Move emails from spam.com to trash');
    expect('error' in del4).toBe(true);

    const empty = parseAgentRulePrompt('   ');
    expect('error' in empty).toBe(true);
  });
});

describe('previewAgentRule (dry-run)', () => {
  it('returns exact matched counts and top 8 sample threads without mutating DB', () => {
    const { db } = createTempDb();
    try {
      const now = 1_750_000_000_000;

      // Seed 10 old marketing threads in inbox
      for (let i = 0; i < 10; i += 1) {
        seedThread(db, {
          subject: `Promo #${i + 1}`,
          fromAddr: `deals${i}@shop.com`,
          fromName: 'Shop Deals',
          bucket: 'marketing',
          lastDate: now - (8 + i) * MS_PER_DAY,
        });
      }
      // Seed 1 recent marketing thread (should NOT match olderThanDays: 7)
      seedThread(db, {
        subject: 'Fresh Promo',
        fromAddr: 'fresh@shop.com',
        bucket: 'marketing',
        lastDate: now - 2 * MS_PER_DAY,
      });
      // Seed 1 already-archived old marketing thread (should NOT match active inbox query)
      seedThread(db, {
        subject: 'Already Archived Promo',
        fromAddr: 'old@shop.com',
        bucket: 'marketing',
        lastDate: now - 30 * MS_PER_DAY,
        inInbox: false,
      });

      const preview = previewAgentRule(db, 'Archive marketing emails older than 7 days', now);
      expect(preview.error).toBeUndefined();
      expect(preview.actionType).toBe('archive');
      expect(preview.matchedCount).toBe(10);
      expect(preview.sampleThreads).toHaveLength(8);
      // Ordered by last_date DESC
      expect(preview.sampleThreads[0]?.subject).toBe('Promo #1');
      expect(preview.sampleThreads[7]?.subject).toBe('Promo #8');

      // Verify zero DB mutations occurred during preview
      const inboxCount = db
        .prepare('SELECT COUNT(*) AS c FROM messages WHERE in_inbox = 1')
        .get() as { c: number };
      expect(inboxCount.c).toBe(11);
      expect(listAgentRules(db)).toHaveLength(0);

      // Invalid prompt returns error in preview
      const badPreview = previewAgentRule(db, 'archive everything', now);
      expect(badPreview.error).toBeTruthy();
      expect(badPreview.matchedCount).toBe(0);
      expect(badPreview.sampleThreads).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

function mustCreateRule(db: MailDatabase, prompt: string) {
  const created = createAgentRule(db, prompt);
  expect(created.error).toBeUndefined();
  expect(created.rule).toBeDefined();
  if (!created.rule) {
    throw new Error(`Expected rule to be created for prompt: ${prompt}`);
  }
  return created.rule;
}

describe('Agent rule CRUD and execution', () => {
  it('supports create, list, toggle, delete, and runAgentRule for archive, star, move_bucket, and mark_read', () => {
    const { db } = createTempDb();
    try {
      const now = 1_750_000_000_000;

      // 1. Archive rule (old marketing)
      const oldPromo = seedThread(db, {
        subject: 'Summer Sale',
        fromAddr: 'offers@brand.com',
        fromName: 'Brand',
        bucket: 'marketing',
        lastDate: now - 10 * MS_PER_DAY,
      });
      const recentPromo = seedThread(db, {
        subject: 'Today Deal',
        fromAddr: 'offers@brand.com',
        fromName: 'Brand',
        bucket: 'marketing',
        lastDate: now - 2 * MS_PER_DAY,
      });

      const archiveRule = mustCreateRule(db, 'Archive marketing emails older than 7 days');
      expect(archiveRule.enabled).toBe(true);
      expect(archiveRule.totalAffected).toBe(0);
      expect(archiveRule.lastRunAt).toBeNull();

      const onThreadsChanged = vi.fn();
      const archiveRun = runAgentRule(db, archiveRule.id, { now, onThreadsChanged });
      expect(archiveRun.matchedCount).toBe(1);
      expect(archiveRun.affectedCount).toBe(1);
      expect(onThreadsChanged).toHaveBeenCalledWith('*');

      const oldPromoMsg = db
        .prepare('SELECT in_inbox FROM messages WHERE id = ?')
        .get(oldPromo.messageId) as { in_inbox: number };
      const recentPromoMsg = db
        .prepare('SELECT in_inbox FROM messages WHERE id = ?')
        .get(recentPromo.messageId) as { in_inbox: number };
      expect(oldPromoMsg.in_inbox).toBe(0);
      expect(recentPromoMsg.in_inbox).toBe(1);

      // Verify audit row & totalAffected update
      const archiveRuns = db
        .prepare('SELECT * FROM agent_rule_runs WHERE rule_id = ?')
        .all(archiveRule.id) as Array<{
        matched_count: number;
        affected_count: number;
        summary: string;
        ran_at: number;
      }>;
      expect(archiveRuns).toHaveLength(1);
      expect(archiveRuns[0]?.matched_count).toBe(1);
      expect(archiveRuns[0]?.affected_count).toBe(1);
      expect(archiveRuns[0]?.ran_at).toBe(now);

      const refreshedArchive = listAgentRules(db).find((r) => r.id === archiveRule.id);
      expect(refreshedArchive?.totalAffected).toBe(1);
      expect(refreshedArchive?.lastRunAt).toBe(now);

      // 2. Star rule with minAmount joined against thread_extractions
      const bigInvoice = seedThread(db, {
        subject: 'Invoice #2026-01',
        fromAddr: 'billing@vendor.de',
        fromName: 'Vendor GmbH',
        bucket: 'receipts',
        lastDate: now - MS_PER_DAY,
        extraction: {
          kind: 'invoice',
          label: '€249.00',
          amountValue: 249,
          amountCurrency: 'EUR',
        },
      });
      const smallInvoice = seedThread(db, {
        subject: 'Invoice #2026-02',
        fromAddr: 'billing@vendor.de',
        fromName: 'Vendor GmbH',
        bucket: 'receipts',
        lastDate: now - MS_PER_DAY,
        extraction: {
          kind: 'invoice',
          label: '€45.00',
          amountValue: 45,
          amountCurrency: 'EUR',
        },
      });

      const starRule = mustCreateRule(db, 'Star any invoice over 100 EUR');
      const starRun = runAgentRule(db, starRule.id, { now });
      expect(starRun.matchedCount).toBe(1);
      expect(starRun.affectedCount).toBe(1);

      const bigMsg = db
        .prepare('SELECT is_starred FROM messages WHERE id = ?')
        .get(bigInvoice.messageId) as { is_starred: number };
      const smallMsg = db
        .prepare('SELECT is_starred FROM messages WHERE id = ?')
        .get(smallInvoice.messageId) as { is_starred: number };
      expect(bigMsg.is_starred).toBe(1);
      expect(smallMsg.is_starred).toBe(0);

      // 3. Move bucket rule updates thread bucket + upserts stack_override for domain sender
      const riedelThread = seedThread(db, {
        subject: 'New Glassware Collection',
        fromAddr: 'news@riedel.com',
        fromName: 'Riedel',
        bucket: 'personal',
        lastDate: now - MS_PER_DAY,
      });

      const moveRule = mustCreateRule(db, 'Move emails from riedel.com to marketing');
      const moveRun = runAgentRule(db, moveRule.id, { now });
      expect(moveRun.matchedCount).toBe(1);
      expect(moveRun.affectedCount).toBe(1);

      const movedRow = db
        .prepare('SELECT bucket, bucket_source FROM threads WHERE id = ?')
        .get(riedelThread.threadId) as { bucket: string; bucket_source: string };
      expect(movedRow.bucket).toBe('marketing');
      expect(movedRow.bucket_source).toBe('user');

      const overrides = loadStackOverrides(db);
      expect(overrides).toContainEqual({
        matchKind: 'domain',
        matchValue: 'riedel.com',
        bucket: 'marketing',
      });

      // 4. Mark read rule updates is_read and thread unread_count
      const substackThread = seedThread(db, {
        subject: 'Weekly Issue #42',
        fromAddr: 'writer@substack.com',
        fromName: 'Substack Writer',
        bucket: 'newsletters',
        lastDate: now - MS_PER_DAY,
        isRead: false,
      });

      const readRule = mustCreateRule(db, 'Mark newsletters from substack as read');
      const readRun = runAgentRule(db, readRule.id, { now });
      expect(readRun.matchedCount).toBe(1);
      expect(readRun.affectedCount).toBe(1);

      const substackMsg = db
        .prepare('SELECT is_read FROM messages WHERE id = ?')
        .get(substackThread.messageId) as { is_read: number };
      const substackT = db
        .prepare('SELECT unread_count FROM threads WHERE id = ?')
        .get(substackThread.threadId) as { unread_count: number };
      expect(substackMsg.is_read).toBe(1);
      expect(substackT.unread_count).toBe(0);

      // 5. Toggle + runAllEnabledAgentRules skips disabled rules
      const toggled = toggleAgentRule(db, readRule.id, false);
      expect(toggled?.enabled).toBe(false);

      // Seed another unread substack thread — disabled rule must NOT touch it
      const substackThread2 = seedThread(db, {
        subject: 'Weekly Issue #43',
        fromAddr: 'writer@substack.com',
        fromName: 'Substack Writer',
        bucket: 'newsletters',
        lastDate: now - MS_PER_DAY,
        isRead: false,
      });

      const allResults = runAllEnabledAgentRules(db, { now });
      expect(allResults.map((r) => r.ruleId)).not.toContain(readRule.id);

      const substackMsg2 = db
        .prepare('SELECT is_read FROM messages WHERE id = ?')
        .get(substackThread2.messageId) as { is_read: number };
      expect(substackMsg2.is_read).toBe(0);

      // 6. Delete rule cascades audit rows
      deleteAgentRule(db, archiveRule.id);
      expect(listAgentRules(db).find((r) => r.id === archiveRule.id)).toBeUndefined();
      const cascadedRuns = db
        .prepare('SELECT COUNT(*) AS c FROM agent_rule_runs WHERE rule_id = ?')
        .get(archiveRule.id) as { c: number };
      expect(cascadedRuns.c).toBe(0);
    } finally {
      db.close();
    }
  });

  it('delegates archive/mark_read/star to outbox when provided', () => {
    const { db } = createTempDb();
    try {
      const now = 1_750_000_000_000;
      const otp = seedThread(db, {
        subject: 'Your verification code',
        fromAddr: 'noreply@auth.io',
        bucket: 'notifications',
        lastDate: now - 3 * MS_PER_DAY,
        extraction: { kind: 'otp', code: '123456' },
      });

      const rule = mustCreateRule(db, 'Archive OTP codes older than 1 day');
      const outbox = {
        archiveThreads: vi.fn().mockReturnValue({
          actionId: 'a1',
          label: 'Archived',
          affectedThreads: 1,
          undoable: true,
        }),
        markThreadsRead: vi.fn(),
        starThreads: vi.fn(),
      };

      const res = runAgentRule(db, rule.id, { outbox, now });
      expect(outbox.archiveThreads).toHaveBeenCalledWith([otp.threadId]);
      expect(res.matchedCount).toBe(1);
      expect(res.affectedCount).toBe(1);

      // Guardrail: findMatchingThreadsForRule with empty conditions never matches anything
      expect(findMatchingThreadsForRule(db, {}, now)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
