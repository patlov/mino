import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simpleParser } from 'mailparser';
import { describe, expect, it } from 'vitest';
import {
  buildReferencesChain,
  buildReplyContext,
  buildRfc2822Mime,
  generateMessageId,
  type ReplyParentMessage,
} from '../mime.js';

describe('generateMessageId', () => {
  it('generates RFC 2822 Message-ID using sender domain', () => {
    const id = generateMessageId('alice@example.com');
    expect(id).toMatch(/^<[0-9a-f-]{36}@example\.com>$/i);
  });

  it('falls back to localhost when address has no domain', () => {
    const id = generateMessageId('localuser');
    expect(id).toMatch(/^<[0-9a-f-]{36}@localhost>$/i);
  });
});

describe('buildReferencesChain', () => {
  it('deduplicates references in order and appends parent message id', () => {
    const chain = buildReferencesChain(
      ['<msg-1@example.com>', '<msg-2@example.com>', '<msg-1@example.com>'],
      '<msg-3@example.com>',
    );
    expect(chain).toEqual(['<msg-1@example.com>', '<msg-2@example.com>', '<msg-3@example.com>']);
  });

  it('does not duplicate parent message id if already present and skips empty values', () => {
    const chain = buildReferencesChain(
      ['  ', '<msg-1@example.com>', '<msg-2@example.com>'],
      '<msg-2@example.com>',
    );
    expect(chain).toEqual(['<msg-1@example.com>', '<msg-2@example.com>']);
    expect(buildReferencesChain(['<msg-1@example.com>'], null)).toEqual(['<msg-1@example.com>']);
  });
});

describe('buildRfc2822Mime', () => {
  it('builds valid RFC 2822 MIME with multipart/alternative, threading headers, and attachments', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stack-mail-mime-test-'));
    const diskAttachmentPath = join(dir, 'notes.txt');
    writeFileSync(diskAttachmentPath, 'Attachment from disk', 'utf8');

    try {
      const { mime, messageId } = await buildRfc2822Mime({
        from: { name: 'Patrick', address: 'patrick@example.com' },
        to: ['alice@studio.example'],
        cc: ['bob@studio.example', 'carol@studio.example'],
        subject: 'Re: Quarterly roadmap',
        bodyText: 'Hello Alice,\nHere is the updated roadmap.',
        bodyHtml: '<p>Hello <strong>Alice</strong>,</p><p>Here is the updated roadmap.</p>',
        inReplyTo: '<parent-2@studio.example>',
        references: ['<root-1@studio.example>', '<parent-2@studio.example>'],
        attachments: [
          {
            filename: 'inline-buf.bin',
            content: Buffer.from('binary-payload-123', 'utf8'),
            contentType: 'application/octet-stream',
          },
          {
            filename: 'notes.txt',
            path: diskAttachmentPath,
            contentType: 'text/plain',
          },
        ],
      });

      expect(Buffer.isBuffer(mime)).toBe(true);
      expect(messageId).toMatch(/^<[0-9a-f-]{36}@example\.com>$/i);

      const rawText = mime.toString('utf8');
      expect(rawText).toContain('multipart/alternative');

      const parsed = await simpleParser(mime);
      expect(parsed.messageId).toBe(messageId);
      expect(parsed.inReplyTo).toBe('<parent-2@studio.example>');
      expect(parsed.references).toEqual(['<root-1@studio.example>', '<parent-2@studio.example>']);
      expect(parsed.subject).toBe('Re: Quarterly roadmap');
      expect(parsed.from?.value[0]).toMatchObject({
        name: 'Patrick',
        address: 'patrick@example.com',
      });

      const toAddrs = (Array.isArray(parsed.to) ? parsed.to : parsed.to ? [parsed.to] : []).flatMap(
        (a) => a.value.map((v) => v.address),
      );
      const ccAddrs = (Array.isArray(parsed.cc) ? parsed.cc : parsed.cc ? [parsed.cc] : []).flatMap(
        (a) => a.value.map((v) => v.address),
      );
      expect(toAddrs).toEqual(['alice@studio.example']);
      expect(ccAddrs).toEqual(['bob@studio.example', 'carol@studio.example']);

      expect(parsed.text).toContain('Hello Alice,');
      expect(parsed.text).toContain('Here is the updated roadmap.');
      expect(parsed.html).toContain('<strong>Alice</strong>');

      expect(parsed.attachments).toHaveLength(2);
      const bufAtt = parsed.attachments.find((a) => a.filename === 'inline-buf.bin');
      const diskAtt = parsed.attachments.find((a) => a.filename === 'notes.txt');
      expect(bufAtt?.content.toString('utf8')).toBe('binary-payload-123');
      expect(diskAtt?.content.toString('utf8')).toBe('Attachment from disk');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('respects a caller-supplied messageId', async () => {
    const customId = '<custom-id-42@example.com>';
    const { mime, messageId } = await buildRfc2822Mime({
      from: { name: '', address: 'sender@example.com' },
      to: ['recipient@example.com'],
      subject: 'Plain + HTML test',
      bodyText: 'Plain body',
      bodyHtml: '<p>HTML body</p>',
      messageId: customId,
    });

    expect(messageId).toBe(customId);
    const parsed = await simpleParser(mime);
    expect(parsed.messageId).toBe(customId);
    expect(parsed.text?.trim()).toBe('Plain body');
    expect(parsed.html).toContain('<p>HTML body</p>');
  });

  it('includes Bcc header in RFC 2822 MIME and allows empty To when Bcc is present', async () => {
    const { mime } = await buildRfc2822Mime({
      from: { name: 'Patrick', address: 'patrick@example.com' },
      to: [],
      cc: [],
      bcc: ['hidden-1@studio.example', ' hidden-2@studio.example '],
      subject: 'Blind copy update',
      bodyText: 'Hello everyone',
      bodyHtml: '<p>Hello everyone</p>',
    });

    const rawText = mime.toString('utf8');
    expect(rawText).toMatch(/^Bcc:/im);

    const parsed = await simpleParser(mime);
    const bccAddrs = (
      Array.isArray(parsed.bcc) ? parsed.bcc : parsed.bcc ? [parsed.bcc] : []
    ).flatMap((a) => a.value.map((v) => v.address));
    expect(bccAddrs).toEqual(['hidden-1@studio.example', 'hidden-2@studio.example']);
  });

  it('builds text/calendar; method=REPLY MIME part when icalEvent is provided', async () => {
    const icsReply = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Mino//Mail//EN',
      'METHOD:REPLY',
      'BEGIN:VEVENT',
      'UID:event-123@example.com',
      'ATTENDEE;PARTSTAT=ACCEPTED:mailto:patrick@example.com',
      'SUMMARY:Design Sync',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const { mime } = await buildRfc2822Mime({
      from: { name: 'Patrick', address: 'patrick@example.com' },
      to: ['organizer@example.com'],
      subject: 'Accepted: Design Sync',
      bodyText: 'Patrick has accepted this invitation.',
      bodyHtml: '',
      inReplyTo: '<invite-1@example.com>',
      references: ['<invite-1@example.com>'],
      icalEvent: {
        method: 'REPLY',
        content: icsReply,
      },
    });

    const rawText = mime.toString('utf8');
    expect(rawText).toMatch(/Content-Type:\s*text\/calendar;[^\r\n]*method=REPLY/i);
    expect(rawText).toContain('METHOD:REPLY');
    expect(rawText).toContain('PARTSTAT=ACCEPTED');

    const parsed = await simpleParser(mime);
    expect(parsed.inReplyTo).toBe('<invite-1@example.com>');
    expect(parsed.text).toContain('Patrick has accepted this invitation.');
  });
});

describe('buildReplyContext', () => {
  const baseParent: ReplyParentMessage = {
    fromAddr: 'alice@studio.example',
    fromName: 'Alice <Design>',
    to: [
      { name: 'Patrick', address: 'Patrick@Example.com' },
      { name: 'Bob', address: 'Bob@Studio.Example' },
    ],
    cc: [
      { name: 'Carol', address: 'carol@studio.example' },
      { name: 'Bob Dup', address: 'bob@studio.example' },
      { name: 'Alice', address: 'ALICE@studio.example' },
    ],
    subject: 'Design review',
    date: Date.UTC(2026, 11, 19, 10, 30, 0),
    rfcMessageId: '<msg-2@studio.example>',
    references: ['<msg-1@studio.example>'],
    bodyText: 'Line one\n<script>alert("xss")</script>',
    bodyHtml: null,
  };

  it('builds reply context with Re: prefix, threading headers, and quoted text/blockquote', () => {
    const ctx = buildReplyContext({
      mode: 'reply',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 42,
      parent: baseParent,
    });

    expect(ctx.mode).toBe('reply');
    expect(ctx.accountId).toBe('acc-1');
    expect(ctx.threadId).toBe(42);
    expect(ctx.to).toEqual(['alice@studio.example']);
    expect(ctx.cc).toEqual([]);
    expect(ctx.subject).toBe('Re: Design review');
    expect(ctx.inReplyTo).toBe('<msg-2@studio.example>');
    expect(ctx.references).toEqual(['<msg-1@studio.example>', '<msg-2@studio.example>']);
    expect(ctx.quotedText).toContain(
      'On Sat, 19 Dec 2026 10:30:00 GMT, Alice <Design> <alice@studio.example> wrote:',
    );
    expect(ctx.quotedText).toContain('\n> Line one\n> <script>alert("xss")</script>');
    expect(ctx.quotedHtml).toContain('<blockquote>');
    expect(ctx.quotedHtml).toContain('Alice &lt;Design&gt; &lt;alice@studio.example&gt;');
    expect(ctx.quotedHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(ctx.quotedHtml).not.toContain('<script>');
  });

  it('replies to parent recipients when replying to own sent message and avoids duplicate Re:', () => {
    const ctx = buildReplyContext({
      mode: 'reply',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 7,
      parent: {
        ...baseParent,
        fromAddr: 'PATRICK@example.com',
        fromName: 'Patrick',
        to: [
          { name: 'Alice', address: 'alice@studio.example' },
          { name: 'Bob', address: 'bob@studio.example' },
        ],
        subject: 're: Already prefixed',
      },
    });

    expect(ctx.to).toEqual(['alice@studio.example', 'bob@studio.example']);
    expect(ctx.cc).toEqual([]);
    expect(ctx.subject).toBe('re: Already prefixed');
  });

  it('builds reply-all context excluding self and To recipients while deduplicating lowercase Cc', () => {
    const ctx = buildReplyContext({
      mode: 'reply-all',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 42,
      parent: baseParent,
    });

    expect(ctx.mode).toBe('reply-all');
    expect(ctx.to).toEqual(['alice@studio.example']);
    expect(ctx.cc).toEqual(['bob@studio.example', 'carol@studio.example']);
    expect(ctx.subject).toBe('Re: Design review');
    expect(ctx.inReplyTo).toBe('<msg-2@studio.example>');
    expect(ctx.references).toEqual(['<msg-1@studio.example>', '<msg-2@studio.example>']);
  });

  it('builds forward context with Fwd: prefix, empty recipients/threading, and safe HTML escaping', () => {
    const ctx = buildReplyContext({
      mode: 'forward',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 42,
      parent: {
        ...baseParent,
        subject: 'Q4 <script>Report</script>',
      },
    });

    expect(ctx.mode).toBe('forward');
    expect(ctx.threadId).toBeNull();
    expect(ctx.to).toEqual([]);
    expect(ctx.cc).toEqual([]);
    expect(ctx.subject).toBe('Fwd: Q4 <script>Report</script>');
    expect(ctx.inReplyTo).toBeNull();
    expect(ctx.references).toEqual([]);
    expect(ctx.quotedText).toContain('---------- Forwarded message ---------');
    expect(ctx.quotedText).toContain('From: Alice <Design> <alice@studio.example>');
    expect(ctx.quotedText).toContain('Date: Sat, 19 Dec 2026 10:30:00 GMT');
    expect(ctx.quotedText).toContain('Subject: Q4 <script>Report</script>');
    expect(ctx.quotedText).toContain('\n\nLine one\n<script>alert("xss")</script>');

    expect(ctx.quotedHtml).toContain('---------- Forwarded message ---------');
    expect(ctx.quotedHtml).toContain('Q4 &lt;script&gt;Report&lt;/script&gt;');
    expect(ctx.quotedHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(ctx.quotedHtml).not.toContain('<script>');
  });

  it('does not duplicate Fwd: or Fw: prefix on forward', () => {
    const fwd = buildReplyContext({
      mode: 'forward',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 42,
      parent: { ...baseParent, subject: 'Fwd: Already forwarded' },
    });
    expect(fwd.subject).toBe('Fwd: Already forwarded');

    const fw = buildReplyContext({
      mode: 'forward',
      accountId: 'acc-1',
      selfEmail: 'patrick@example.com',
      threadId: 42,
      parent: { ...baseParent, subject: 'fw: Short prefix' },
    });
    expect(fw.subject).toBe('fw: Short prefix');
  });
});
