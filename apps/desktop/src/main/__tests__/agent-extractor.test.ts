import { afterEach, describe, expect, it } from 'vitest';
import {
  extractAllThreadsIntelligence,
  extractFromThreadMessages,
  getExtractionsByThreadIds,
  getThreadExtraction,
} from '../agent/extractor.js';
import { type MailDatabase, openDatabase } from '../db/index.js';

const DAY_MS = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const openDbs: MailDatabase[] = [];

function createMemoryDb(): MailDatabase {
  const db = openDatabase(':memory:');
  openDbs.push(db);
  return db;
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

describe('extractFromThreadMessages — OTP / Verification Code', () => {
  it('extracts German Zazzle OTP and ignores years like 2026', () => {
    const result = extractFromThreadMessages({
      threadId: 1,
      subject: 'Einmal-Code zur Überprüfung',
      bucket: 'notifications',
      lastDate: NOW - 60_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'noreply@zazzle.com',
          fromName: 'Zazzle',
          subject: 'Einmal-Code zur Überprüfung',
          snippet: 'Dein Code ist 482910',
          bodyText:
            'Hallo,\n\n© 2026 Zazzle Inc. Alle Rechte vorbehalten.\nDein Code ist 482910.\nDieser Code läuft in 15 Minuten ab.',
          isSent: false,
          date: NOW - 60_000,
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('otp');
    expect(result?.code).toBe('482910');
    expect(result?.label).toBe('Code 482910');
    expect(result?.vendor).toBe('Zazzle');
  });

  it('does NOT falsely pick years like 2025, 2026, or 2027 as OTP codes', () => {
    const result = extractFromThreadMessages({
      threadId: 2,
      subject: 'Einmal-Code zur Überprüfung',
      bucket: 'notifications',
      lastDate: NOW - 60_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'noreply@zazzle.com',
          fromName: 'Zazzle',
          subject: 'Einmal-Code zur Überprüfung',
          snippet: 'Bitte fordere einen neuen Code an.',
          bodyText:
            'Stand 2025 / © 2026 Zazzle Inc. Gültig bis 2027. Bitte fordere auf der Website einen neuen Einmal-Code an.',
          isSent: false,
          date: NOW - 60_000,
        },
      ],
    });

    expect(result).toBeNull();
  });

  it('extracts English 6-char uppercase alphanumeric verification code', () => {
    const result = extractFromThreadMessages({
      threadId: 3,
      subject: 'Your verification code',
      bucket: 'notifications',
      lastDate: NOW - 120_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'security@acme.dev',
          fromName: 'Acme Security',
          subject: 'Your verification code',
          snippet: 'Use verification code K7M2P9',
          bodyText: 'To finish signing in, enter your verification code: K7M2P9',
          isSent: false,
          date: NOW - 120_000,
        },
      ],
    });

    expect(result?.kind).toBe('otp');
    expect(result?.code).toBe('K7M2P9');
    expect(result?.label).toBe('Code K7M2P9');
  });

  it('normalizes spaced 6-digit login codes', () => {
    const result = extractFromThreadMessages({
      threadId: 4,
      subject: 'Login code for your account',
      bucket: 'notifications',
      lastDate: NOW - 30_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'auth@example.com',
          fromName: 'Example',
          subject: 'Login code for your account',
          snippet: 'Your login code is 731 904',
          bodyText: 'Your login code is 731 904. Do not share it.',
          isSent: false,
          date: NOW - 30_000,
        },
      ],
    });

    expect(result?.kind).toBe('otp');
    expect(result?.code).toBe('731904');
    expect(result?.label).toBe('Code 731904');
  });
});

describe('extractFromThreadMessages — Invoice / Receipt', () => {
  it('extracts German ImmoScout24 invoice with Euro amount and due date', () => {
    const result = extractFromThreadMessages({
      threadId: 10,
      subject: 'Ihre Rechnung 143R2612254904',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'rechnung@immobilienscout24.de',
          fromName: 'ImmoScout24',
          subject: 'Ihre Rechnung 143R2612254904',
          snippet: 'Gesamtbetrag: 34,99 Euro, fällig am 15.01.2027',
          bodyText:
            'Sehr geehrte Kundin,\n\nanbei erhalten Sie Ihre Rechnung 143R2612254904 über 34,99 Euro.\nDer Betrag ist fällig am 15.01.2027.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('invoice');
    expect(result?.amountValue).toBe(34.99);
    expect(result?.amountCurrency).toBe('EUR');
    expect(result?.dueDate).toBe('15.01.2027');
    expect(result?.label).toBe('€34.99 · Due 15.01.2027');
    expect(result?.vendor).toBe('ImmoScout24');
  });

  it('extracts European thousands separator amounts (1.249,50 €)', () => {
    const result = extractFromThreadMessages({
      threadId: 11,
      subject: 'Rechnung Nr. 9001',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'billing@studio.de',
          fromName: 'Studio GmbH',
          subject: 'Rechnung Nr. 9001',
          snippet: 'Gesamtbetrag: 1.249,50 €',
          bodyText:
            'Netto: 1.050,00 €\nMwSt (19%): 199,50 €\nGesamtbetrag: 1.249,50 €\nZahlbar bis 20.05.2026.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });

    expect(result?.kind).toBe('invoice');
    expect(result?.amountValue).toBe(1249.5);
    expect(result?.amountCurrency).toBe('EUR');
    expect(result?.dueDate).toBe('20.05.2026');
    expect(result?.label).toBe('€1,249.50 · Due 20.05.2026');
  });

  it('extracts US dollar invoices ($120.00) with English due dates', () => {
    const result = extractFromThreadMessages({
      threadId: 12,
      subject: 'Invoice #INV-4420 from Linear',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'billing@linear.app',
          fromName: 'Linear',
          subject: 'Invoice #INV-4420 from Linear',
          snippet: 'Amount due: $120.00',
          bodyText: 'Your monthly invoice is ready.\nAmount due: $120.00\nDue Jan 15, 2027.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });

    expect(result?.kind).toBe('invoice');
    expect(result?.amountValue).toBe(120);
    expect(result?.amountCurrency).toBe('USD');
    expect(result?.dueDate).toBe('Jan 15, 2027');
    expect(result?.label).toBe('$120.00 · Due Jan 15, 2027');
  });

  it('supports GBP, CHF, and prefix EUR formats as well as invoices without amount', () => {
    const gbp = extractFromThreadMessages({
      threadId: 13,
      subject: 'Your receipt',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'receipts@ukshop.co.uk',
          fromName: 'UK Shop',
          subject: 'Your receipt',
          snippet: 'Total: £19.50',
          bodyText: 'Thanks for your order. Total: £19.50',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });
    expect(gbp?.amountValue).toBe(19.5);
    expect(gbp?.amountCurrency).toBe('GBP');
    expect(gbp?.label).toBe('£19.50');

    const chf = extractFromThreadMessages({
      threadId: 14,
      subject: 'Rechnung',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'info@swiss.ch',
          fromName: 'SwissCo',
          subject: 'Rechnung',
          snippet: 'Betrag: CHF 85.00',
          bodyText: 'Betrag: CHF 85.00, due 2027-01-15',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });
    expect(chf?.amountValue).toBe(85);
    expect(chf?.amountCurrency).toBe('CHF');
    expect(chf?.dueDate).toBe('2027-01-15');
    expect(chf?.label).toBe('CHF 85.00 · Due 2027-01-15');

    const noAmount = extractFromThreadMessages({
      threadId: 15,
      subject: 'Ihre Rechnung im Anhang',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'buchhaltung@firma.de',
          fromName: 'Firma GmbH',
          subject: 'Ihre Rechnung im Anhang',
          snippet: 'Bitte finden Sie die Rechnung im PDF.',
          bodyText: 'Bitte finden Sie die Rechnung als PDF-Anhang.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });
    expect(noAmount?.kind).toBe('invoice');
    expect(noAmount?.amountValue).toBeNull();
    expect(noAmount?.label).toBe('Invoice');
  });
});

describe('extractFromThreadMessages — Delivery / Parcel', () => {
  it('detects BMW German delivered email ("Bestellung wurde ausgeliefert")', () => {
    const result = extractFromThreadMessages({
      threadId: 20,
      subject: 'BMW Shop: Ihre Bestellung wurde ausgeliefert',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'shop@bmw.de',
          fromName: 'BMW Shop',
          subject: 'BMW Shop: Ihre Bestellung wurde ausgeliefert',
          snippet: 'Ihre Bestellung wurde ausgeliefert.',
          bodyText: 'Hallo, Ihre Bestellung 882190 wurde ausgeliefert. Vielen Dank!',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('delivery');
    expect(result?.status).toBe('Delivered');
    expect(result?.carrier).toBeNull();
    expect(result?.vendor).toBe('BMW Shop');
    expect(result?.label).toBe('Delivery · Delivered');
  });

  it('extracts DHL tracking number and builds a valid HTTPS DHL tracking URL', () => {
    const result = extractFromThreadMessages({
      threadId: 21,
      subject: 'Ihr DHL Paket wurde zugestellt',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'noreply@dhl.de',
          fromName: 'DHL Paket',
          subject: 'Ihr DHL Paket wurde zugestellt',
          snippet: 'Sendungsnummer: 00340434161094042557',
          bodyText:
            'Guten Tag,\n\nIhr Paket mit der Sendungsnummer: 00340434161094042557 wurde erfolgreich zugestellt.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });

    expect(result?.kind).toBe('delivery');
    expect(result?.carrier).toBe('DHL');
    expect(result?.status).toBe('Delivered');
    expect(result?.trackingNumber).toBe('00340434161094042557');
    expect(result?.trackingUrl).toBe(
      'https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=00340434161094042557',
    );
    expect(result?.label).toBe('DHL · Delivered');
  });

  it('extracts Hermes shipped and out-for-delivery statuses and UPS 1Z tracking URLs', () => {
    const hermes = extractFromThreadMessages({
      threadId: 22,
      subject: 'Hermes Sendungsverfolgung: Ihr Paket wurde versandt',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'info@myhermes.de',
          fromName: 'Hermes',
          subject: 'Hermes Sendungsverfolgung: Ihr Paket wurde versandt',
          snippet: 'Sendungsnummer 01234567890123',
          bodyText: 'Ihr Paket wurde versandt. Sendungsnummer: 01234567890123.',
          isSent: false,
          date: NOW - DAY_MS,
        },
      ],
    });
    expect(hermes?.kind).toBe('delivery');
    expect(hermes?.carrier).toBe('Hermes');
    expect(hermes?.status).toBe('Shipped');
    expect(hermes?.trackingNumber).toBe('01234567890123');
    expect(hermes?.trackingUrl).toMatch(/^https:\/\/www\.myhermes\.de\//);
    expect(hermes?.label).toBe('Hermes · Shipped');

    const outForDelivery = extractFromThreadMessages({
      threadId: 23,
      subject: 'DHL Paket: Zustellung heute',
      bucket: 'receipts',
      lastDate: NOW - 3_600_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'noreply@dhl.de',
          fromName: 'DHL',
          subject: 'DHL Paket: Zustellung heute',
          snippet: 'Ihr Paket wird heute zugestellt.',
          bodyText: 'Ihr DHL Paket befindet sich in Zustellung und wird heute zugestellt.',
          isSent: false,
          date: NOW - 3_600_000,
        },
      ],
    });
    expect(outForDelivery?.status).toBe('Out for delivery');
    expect(outForDelivery?.label).toBe('DHL · Out for delivery');

    const ups = extractFromThreadMessages({
      threadId: 24,
      subject: 'Your UPS package is out for delivery',
      bucket: 'receipts',
      lastDate: NOW - 3_600_000,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'pkginfo@ups.com',
          fromName: 'UPS',
          subject: 'Your UPS package is out for delivery',
          snippet: 'Tracking number 1Z999AA10123456784',
          bodyText: 'Tracking number: 1Z999AA10123456784 is out for delivery today.',
          isSent: false,
          date: NOW - 3_600_000,
        },
      ],
    });
    expect(ups?.carrier).toBe('UPS');
    expect(ups?.status).toBe('Out for delivery');
    expect(ups?.trackingNumber).toBe('1Z999AA10123456784');
    expect(ups?.trackingUrl).toBe('https://www.ups.com/track?tracknum=1Z999AA10123456784');
  });
});

describe('extractFromThreadMessages — Follow-up Radar', () => {
  it('flags awaiting_reply when user sent the latest personal message 5 days ago', () => {
    const fiveDaysAgo = NOW - 5 * DAY_MS;
    const result = extractFromThreadMessages({
      threadId: 30,
      subject: 'Contract review',
      bucket: 'personal',
      lastDate: fiveDaysAgo,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'anna@partner.de',
          fromName: 'Anna Weber',
          subject: 'Contract review',
          snippet: 'Here is the draft.',
          bodyText: 'Here is the draft for review.',
          isSent: false,
          date: NOW - 7 * DAY_MS,
        },
        {
          fromAddr: 'me@mino.app',
          fromName: 'Me',
          subject: 'Re: Contract review',
          snippet: 'Looks great, can we sign on Monday?',
          bodyText: 'Looks great, sent back my comments.',
          isSent: true,
          date: fiveDaysAgo,
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('followup');
    expect(result?.followupDirection).toBe('awaiting_reply');
    expect(result?.waitingDays).toBe(5);
    expect(result?.label).toBe('Waiting 5d');
  });

  it('flags needs_your_reply when an unread personal question is 2 days old', () => {
    const twoDaysAgo = NOW - 2 * DAY_MS;
    const result = extractFromThreadMessages({
      threadId: 31,
      subject: 'Coffee next week?',
      bucket: 'personal',
      lastDate: twoDaysAgo,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'max@friends.de',
          fromName: 'Max',
          subject: 'Coffee next week?',
          snippet: 'Are you free on Tuesday afternoon?',
          bodyText: 'Hey! Are you free on Tuesday afternoon for coffee?',
          isSent: false,
          date: twoDaysAgo,
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result?.kind).toBe('followup');
    expect(result?.followupDirection).toBe('needs_your_reply');
    expect(result?.waitingDays).toBe(2);
    expect(result?.label).toBe('Reply needed');
  });

  it('does NOT trigger Follow-up Radar on automated or marketing buckets', () => {
    const twoDaysAgo = NOW - 2 * DAY_MS;
    const fiveDaysAgo = NOW - 5 * DAY_MS;

    const marketingQuestion = extractFromThreadMessages({
      threadId: 32,
      subject: 'Ready for winter savings?',
      bucket: 'marketing',
      lastDate: twoDaysAgo,
      unreadCount: 1,
      now: NOW,
      messages: [
        {
          fromAddr: 'deals@store.com',
          fromName: 'Store Deals',
          subject: 'Ready for winter savings?',
          snippet: 'Want 20% off your next visit?',
          bodyText: 'Want 20% off your next visit?',
          isSent: false,
          date: twoDaysAgo,
        },
      ],
    });
    expect(marketingQuestion).toBeNull();

    const newsletterSent = extractFromThreadMessages({
      threadId: 33,
      subject: 'Re: Weekly Digest',
      bucket: 'newsletters',
      lastDate: fiveDaysAgo,
      unreadCount: 0,
      now: NOW,
      messages: [
        {
          fromAddr: 'me@mino.app',
          fromName: 'Me',
          subject: 'Re: Weekly Digest',
          snippet: 'Thanks for sharing!',
          bodyText: 'Thanks for sharing!',
          isSent: true,
          date: fiveDaysAgo,
        },
      ],
    });
    expect(newsletterSent).toBeNull();
  });

  it('respects follow-up age bounds and ignores URL query strings without real questions', () => {
    // Sent only 2 days ago (< 3d threshold) -> null
    expect(
      extractFromThreadMessages({
        threadId: 34,
        subject: 'Quick check-in',
        bucket: 'personal',
        lastDate: NOW - 2 * DAY_MS,
        unreadCount: 0,
        now: NOW,
        messages: [
          {
            fromAddr: 'me@mino.app',
            fromName: 'Me',
            subject: 'Quick check-in',
            snippet: 'Ping!',
            bodyText: 'Ping!',
            isSent: true,
            date: NOW - 2 * DAY_MS,
          },
        ],
      }),
    ).toBeNull();

    // Incoming personal message with "?" only inside a URL -> null
    expect(
      extractFromThreadMessages({
        threadId: 35,
        subject: 'Shared link',
        bucket: 'personal',
        lastDate: NOW - 2 * DAY_MS,
        unreadCount: 1,
        now: NOW,
        messages: [
          {
            fromAddr: 'alex@company.de',
            fromName: 'Alex',
            subject: 'Shared link',
            snippet: 'See https://example.com/doc?id=123',
            bodyText: 'Here is the link: https://example.com/doc?id=123',
            isSent: false,
            date: NOW - 2 * DAY_MS,
          },
        ],
      }),
    ).toBeNull();
  });
});

describe('SQLite persistence: extractAllThreadsIntelligence & stale cleanup', () => {
  function seedAccount(db: MailDatabase, accountId: string, email: string): void {
    db.prepare(
      `INSERT INTO accounts (id, kind, email, display_name, created_at)
       VALUES (?, 'imap', ?, ?, ?)`,
    ).run(accountId, email, email, NOW);
  }

  function seedThreadWithMessage(
    db: MailDatabase,
    opts: {
      accountId: string;
      remoteThreadId: string;
      subject: string;
      bucket: string;
      lastDate: number;
      unreadCount: number;
      fromAddr: string;
      fromName: string;
      bodyText: string;
      inInbox?: boolean;
      isSent?: boolean;
    },
  ): number {
    const threadInfo = db
      .prepare(
        `INSERT INTO threads (account_id, remote_thread_id, subject, last_date, unread_count, message_count, bucket)
         VALUES (?, ?, ?, ?, ?, 1, ?)`,
      )
      .run(
        opts.accountId,
        opts.remoteThreadId,
        opts.subject,
        opts.lastDate,
        opts.unreadCount,
        opts.bucket,
      );
    const threadId = Number(threadInfo.lastInsertRowid);

    db.prepare(
      `INSERT INTO messages (
        account_id, remote_id, thread_id, from_addr, from_name, subject, snippet, body_text,
        date, is_read, in_inbox, is_sent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      opts.accountId,
      `msg-${opts.remoteThreadId}`,
      threadId,
      opts.fromAddr,
      opts.fromName,
      opts.subject,
      opts.bodyText.slice(0, 80),
      opts.bodyText,
      opts.lastDate,
      opts.unreadCount === 0 ? 1 : 0,
      opts.inInbox === false ? 0 : 1,
      opts.isSent ? 1 : 0,
    );

    return threadId;
  }

  it('extracts inbox threads, queries by IDs, and removes stale rows on re-run', () => {
    const db = createMemoryDb();
    seedAccount(db, 'acc-1', 'me@example.com');
    seedAccount(db, 'acc-2', 'other@example.com');

    const otpThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-1',
      remoteThreadId: 't-otp',
      subject: 'Einmal-Code zur Überprüfung',
      bucket: 'notifications',
      lastDate: NOW - 60_000,
      unreadCount: 1,
      fromAddr: 'noreply@zazzle.com',
      fromName: 'Zazzle',
      bodyText: 'Dein Code ist 482910.',
    });

    const invoiceThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-1',
      remoteThreadId: 't-inv',
      subject: 'Rechnung 143R2612254904',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      fromAddr: 'rechnung@immobilienscout24.de',
      fromName: 'ImmoScout24',
      bodyText: 'Betrag: 34,99 Euro, fällig am 15.01.2027.',
    });

    const followupThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-1',
      remoteThreadId: 't-fu',
      subject: 'Lunch tomorrow?',
      bucket: 'personal',
      lastDate: NOW - 2 * DAY_MS,
      unreadCount: 1,
      fromAddr: 'lisa@example.de',
      fromName: 'Lisa',
      bodyText: 'Do you want to grab lunch tomorrow?',
    });

    const plainThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-1',
      remoteThreadId: 't-plain',
      subject: 'FYI notes',
      bucket: 'personal',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      fromAddr: 'colleague@example.de',
      fromName: 'Colleague',
      bodyText: 'Just sharing our notes from the sync.',
    });

    // Archived thread should not be extracted
    const archivedThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-1',
      remoteThreadId: 't-archived',
      subject: 'Your verification code',
      bucket: 'notifications',
      lastDate: NOW - 60_000,
      unreadCount: 0,
      fromAddr: 'auth@github.com',
      fromName: 'GitHub',
      bodyText: 'Your verification code is 998877.',
      inInbox: false,
    });

    // Other account's thread
    const otherAccThreadId = seedThreadWithMessage(db, {
      accountId: 'acc-2',
      remoteThreadId: 't-other',
      subject: 'DHL Paket zugestellt',
      bucket: 'receipts',
      lastDate: NOW - DAY_MS,
      unreadCount: 0,
      fromAddr: 'noreply@dhl.de',
      fromName: 'DHL',
      bodyText: 'Sendungsnummer: 00340434161094042557 wurde zugestellt.',
    });

    // First extract across all accounts
    const totalCount = extractAllThreadsIntelligence(db, null, NOW);
    expect(totalCount).toBe(4);

    const byIds = getExtractionsByThreadIds(db, [
      otpThreadId,
      invoiceThreadId,
      followupThreadId,
      plainThreadId,
      archivedThreadId,
      otherAccThreadId,
    ]);
    expect(byIds.size).toBe(4);
    expect(byIds.get(otpThreadId)?.kind).toBe('otp');
    expect(byIds.get(otpThreadId)?.code).toBe('482910');
    expect(byIds.get(invoiceThreadId)?.kind).toBe('invoice');
    expect(byIds.get(invoiceThreadId)?.amountValue).toBe(34.99);
    expect(byIds.get(followupThreadId)?.kind).toBe('followup');
    expect(byIds.get(followupThreadId)?.followupDirection).toBe('needs_your_reply');
    expect(byIds.get(otherAccThreadId)?.kind).toBe('delivery');
    expect(byIds.has(plainThreadId)).toBe(false);
    expect(byIds.has(archivedThreadId)).toBe(false);

    expect(getThreadExtraction(db, invoiceThreadId)?.dueDate).toBe('15.01.2027');
    expect(getThreadExtraction(db, plainThreadId)).toBeNull();

    // Now simulate stale conditions in acc-1:
    // 1. Archive the OTP thread
    db.prepare('UPDATE messages SET in_inbox = 0 WHERE thread_id = ?').run(otpThreadId);
    // 2. User replies immediately to the follow-up thread (now < 3 days old sent reply -> no extraction)
    db.prepare(
      `INSERT INTO messages (
        account_id, remote_id, thread_id, from_addr, from_name, subject, snippet, body_text,
        date, is_read, in_inbox, is_sent
      ) VALUES ('acc-1', 'msg-reply', ?, 'me@example.com', 'Me', 'Re: Lunch tomorrow?', 'Yes!', 'Yes, sounds great!', ?, 1, 0, 1)`,
    ).run(followupThreadId, NOW - 1_000);
    db.prepare('UPDATE threads SET last_date = ?, unread_count = 0 WHERE id = ?').run(
      NOW - 1_000,
      followupThreadId,
    );

    // Scoped re-extraction for acc-1 only: should clean up stale rows in acc-1 without touching acc-2
    const acc1Count = extractAllThreadsIntelligence(db, 'acc-1', NOW);
    expect(acc1Count).toBe(1);

    expect(getThreadExtraction(db, otpThreadId)).toBeNull();
    expect(getThreadExtraction(db, followupThreadId)).toBeNull();
    expect(getThreadExtraction(db, invoiceThreadId)?.kind).toBe('invoice');
    expect(getThreadExtraction(db, otherAccThreadId)?.kind).toBe('delivery');
  });

  it('does not falsely tag newsletter essays mentioning start-ups and delivered as UPS deliveries', () => {
    const essay = extractFromThreadMessages({
      threadId: 901,
      subject: 'The Pragmatic Engineer essay challenge: category winners (Part 2)',
      bucket: 'newsletters',
      lastDate: NOW,
      unreadCount: 1,
      messages: [
        {
          fromAddr:
            'pragmaticengineer+deepdives_at_substack_com_5xr9sswykc8802_be1c174e@icloud.com',
          fromName: 'The Pragmatic Engineer',
          subject: 'The Pragmatic Engineer essay challenge: category winners (Part 2)',
          snippet: 'Building software factories and continuous delivery for start-ups',
          bodyText:
            'Many start-ups and follow-ups delivered software faster with continuous delivery.',
          date: NOW,
          isSent: false,
        },
      ],
      now: NOW,
    });
    expect(essay).toBeNull();

    const personalProse = extractFromThreadMessages({
      threadId: 902,
      subject: 'Essay challenge notes',
      bucket: 'personal',
      lastDate: NOW,
      unreadCount: 0,
      messages: [
        {
          fromAddr: 'editor@example.com',
          fromName: 'Editor',
          subject: 'Essay challenge notes',
          snippet: 'Great reads from founders this week',
          bodyText: 'How European start-ups and scale-ups delivered huge impact this year.',
          date: NOW,
          isSent: false,
        },
      ],
      now: NOW,
    });
    expect(personalProse).toBeNull();
  });
});
