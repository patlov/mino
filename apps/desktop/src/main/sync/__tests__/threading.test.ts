import { describe, expect, it } from 'vitest';
import {
  computeJwzThreads,
  normalizeMessageId,
  normalizeSubject,
  type ThreadableMessage,
} from '../threading.js';

const DAY_MS = 86_400_000;
const BASE_TS = Date.UTC(2026, 0, 1, 10, 0, 0);

function msg(
  id: number,
  overrides: Partial<Omit<ThreadableMessage, 'id'>> = {},
): ThreadableMessage {
  return {
    id,
    rfcMessageId: `<msg-${id}@example.com>`,
    inReplyTo: null,
    references: [],
    subject: `Subject ${id}`,
    date: BASE_TS + id * 60_000,
    fromAddr: `user${id}@example.com`,
    fromName: `User ${id}`,
    ...overrides,
  };
}

describe('normalizeSubject', () => {
  it('strips repeated localized prefixes and numeric markers', () => {
    expect(normalizeSubject('Re: Project Plan')).toBe('project plan');
    expect(normalizeSubject('Re: Fwd: AW:   Project   Plan  ')).toBe('project plan');
    expect(normalizeSubject('Re[2]: Fw(3): WG: Antwort: SV[1]: Quarterly Review')).toBe(
      'quarterly review',
    );
    expect(normalizeSubject('  Re (4):   AW [2]: Budget ')).toBe('budget');
  });

  it('handles empty and placeholder subjects cleanly', () => {
    expect(normalizeSubject('')).toBe('');
    expect(normalizeSubject('   ')).toBe('');
    expect(normalizeSubject('Re:   ')).toBe('');
    expect(normalizeSubject('(No subject)')).toBe('(no subject)');
  });
});

describe('normalizeMessageId', () => {
  it('normalizes angle-bracketed, bare, and empty message-ids', () => {
    expect(normalizeMessageId('<ABC@Example.COM>')).toBe('<abc@example.com>');
    expect(normalizeMessageId('  comment <Foo.Bar@Mail.Net> trailing  ')).toBe(
      '<foo.bar@mail.net>',
    );
    expect(normalizeMessageId('Bare-Id@Example.Org')).toBe('<bare-id@example.org>');
    expect(normalizeMessageId(null)).toBeNull();
    expect(normalizeMessageId(undefined)).toBeNull();
    expect(normalizeMessageId('   ')).toBeNull();
    expect(normalizeMessageId('<>')).toBeNull();
  });
});

describe('computeJwzThreads', () => {
  it('threads a standard Message-ID / In-Reply-To chain chronologically', () => {
    const m1 = msg(1, {
      rfcMessageId: '<root@example.com>',
      subject: 'Launch Checklist',
      date: BASE_TS,
      fromAddr: 'Alice@Example.com',
      fromName: 'Alice',
    });
    const m2 = msg(2, {
      rfcMessageId: '<reply-1@example.com>',
      inReplyTo: '<ROOT@example.com>',
      references: ['<root@example.com>'],
      subject: 'Re: Launch Checklist',
      date: BASE_TS + 5 * 60_000,
      fromAddr: 'bob@example.com',
      fromName: 'Bob',
    });
    const m3 = msg(3, {
      rfcMessageId: '<reply-2@example.com>',
      inReplyTo: '<reply-1@example.com>',
      references: ['<root@example.com>', '<reply-1@example.com>'],
      subject: 'Re: Launch Checklist',
      date: BASE_TS + 10 * 60_000,
      fromAddr: 'alice@example.com',
      fromName: 'Alice',
    });

    // Pass out of chronological order to verify deterministic sorting.
    const threads = computeJwzThreads([m3, m1, m2]);

    expect(threads).toHaveLength(1);
    expect(threads[0]).toEqual({
      key: '<root@example.com>',
      messageIds: [1, 2, 3],
      subject: 'Launch Checklist',
      lastDate: BASE_TS + 10 * 60_000,
      participants: [
        { name: 'Alice', address: 'alice@example.com' },
        { name: 'Bob', address: 'bob@example.com' },
      ],
    });
  });

  it('threads A and C together when middle message B is missing via References', () => {
    const a = msg(10, {
      rfcMessageId: '<a@example.com>',
      subject: 'Design Doc',
      date: BASE_TS,
      fromAddr: 'alice@example.com',
      fromName: 'Alice',
    });
    // Message B (<b@example.com>) was deleted / never synced.
    const c = msg(12, {
      rfcMessageId: '<c@example.com>',
      inReplyTo: '<b@example.com>',
      references: ['<a@example.com>', '<b@example.com>'],
      subject: 'Re: Design Doc',
      date: BASE_TS + 2 * DAY_MS,
      fromAddr: 'carol@example.com',
      fromName: 'Carol',
    });

    const threads = computeJwzThreads([c, a]);

    expect(threads).toHaveLength(1);
    expect(threads[0].key).toBe('<a@example.com>');
    expect(threads[0].messageIds).toEqual([10, 12]);
    expect(threads[0].subject).toBe('Design Doc');
    expect(threads[0].participants).toEqual([
      { name: 'Alice', address: 'alice@example.com' },
      { name: 'Carol', address: 'carol@example.com' },
    ]);
  });

  it('keeps sibling replies grouped when the root message itself is missing', () => {
    const b = msg(20, {
      rfcMessageId: '<b@example.com>',
      inReplyTo: '<missing-root@example.com>',
      references: ['<missing-root@example.com>'],
      subject: 'Re: Sprint Planning',
      date: BASE_TS + 1_000,
      fromAddr: 'bob@example.com',
      fromName: 'Bob',
    });
    const c = msg(21, {
      rfcMessageId: '<c@example.com>',
      inReplyTo: '<missing-root@example.com>',
      references: ['<missing-root@example.com>'],
      subject: 'Re: Sprint Planning',
      date: BASE_TS + 2_000,
      fromAddr: 'carol@example.com',
      fromName: 'Carol',
    });

    const threads = computeJwzThreads([c, b]);

    expect(threads).toHaveLength(1);
    expect(threads[0].messageIds).toEqual([20, 21]);
  });

  it('groups multiple replies branching from a single root into one thread', () => {
    const root = msg(1, {
      rfcMessageId: '<root@example.com>',
      subject: 'Team Offsite',
      date: BASE_TS,
      fromAddr: 'lead@example.com',
      fromName: 'Lead',
    });
    const branchA = msg(2, {
      rfcMessageId: '<branch-a@example.com>',
      inReplyTo: '<root@example.com>',
      references: ['<root@example.com>'],
      subject: 'Re: Team Offsite',
      date: BASE_TS + 1_000,
      fromAddr: 'alice@example.com',
      fromName: 'Alice',
    });
    const branchB = msg(3, {
      rfcMessageId: '<branch-b@example.com>',
      inReplyTo: '<root@example.com>',
      references: ['<root@example.com>'],
      subject: 'Re: Team Offsite',
      date: BASE_TS + 2_000,
      fromAddr: 'bob@example.com',
      fromName: 'Bob',
    });
    const branchAReply = msg(4, {
      rfcMessageId: '<branch-a-2@example.com>',
      inReplyTo: '<branch-a@example.com>',
      references: ['<root@example.com>', '<branch-a@example.com>'],
      subject: 'Re: Team Offsite',
      date: BASE_TS + 3_000,
      fromAddr: 'carol@example.com',
      fromName: 'Carol',
    });

    const threads = computeJwzThreads([branchAReply, branchB, root, branchA]);

    expect(threads).toHaveLength(1);
    expect(threads[0].key).toBe('<root@example.com>');
    expect(threads[0].messageIds).toEqual([1, 2, 3, 4]);
    expect(threads[0].participants.map((p) => p.address)).toEqual([
      'lead@example.com',
      'alice@example.com',
      'bob@example.com',
      'carol@example.com',
    ]);
  });

  it('merges Re: and AW: replies by normalized subject within 30 days without In-Reply-To', () => {
    const m1 = msg(1, {
      rfcMessageId: '<plan-1@example.com>',
      subject: 'Project Plan',
      date: BASE_TS,
      fromAddr: 'alice@example.com',
      fromName: 'Alice',
    });
    const m2 = msg(2, {
      rfcMessageId: '<plan-2@example.com>',
      inReplyTo: null,
      references: [],
      subject: 'Re: Project Plan',
      date: BASE_TS + 4 * DAY_MS,
      fromAddr: 'bob@example.com',
      fromName: 'Bob',
    });
    const m3 = msg(3, {
      rfcMessageId: '<plan-3@example.com>',
      inReplyTo: null,
      references: [],
      subject: 'AW: Project Plan',
      date: BASE_TS + 12 * DAY_MS,
      fromAddr: 'clara@example.de',
      fromName: 'Clara',
    });

    const threads = computeJwzThreads([m3, m1, m2]);

    expect(threads).toHaveLength(1);
    expect(threads[0].key).toBe('<plan-1@example.com>');
    expect(threads[0].messageIds).toEqual([1, 2, 3]);
    expect(threads[0].subject).toBe('Project Plan');
    expect(threads[0].lastDate).toBe(BASE_TS + 12 * DAY_MS);
  });

  it('does NOT merge identical subjects more than 30 days apart', () => {
    const janInvoice = msg(1, {
      rfcMessageId: '<inv-jan@billing.example>',
      subject: 'Invoice',
      date: BASE_TS,
      fromAddr: 'billing@vendor.example',
      fromName: 'Vendor Billing',
    });
    const febInvoice = msg(2, {
      rfcMessageId: '<inv-feb@billing.example>',
      subject: 'Invoice',
      date: BASE_TS + 45 * DAY_MS,
      fromAddr: 'billing@vendor.example',
      fromName: 'Vendor Billing',
    });

    const threads = computeJwzThreads([janInvoice, febInvoice]);

    expect(threads).toHaveLength(2);
    // Returned threads sorted by lastDate DESC.
    expect(threads[0].messageIds).toEqual([2]);
    expect(threads[1].messageIds).toEqual([1]);
  });

  it('never merges empty or (No subject) messages by subject', () => {
    const empty1 = msg(1, {
      rfcMessageId: '<empty-1@example.com>',
      subject: '',
      date: BASE_TS,
    });
    const empty2 = msg(2, {
      rfcMessageId: '<empty-2@example.com>',
      subject: '   ',
      date: BASE_TS + 1_000,
    });
    const noSubj1 = msg(3, {
      rfcMessageId: '<nosubj-1@example.com>',
      subject: '(No subject)',
      date: BASE_TS + 2_000,
    });
    const noSubj2 = msg(4, {
      rfcMessageId: '<nosubj-2@example.com>',
      subject: 'Re: (no subject)',
      date: BASE_TS + 3_000,
    });

    const threads = computeJwzThreads([empty1, empty2, noSubj1, noSubj2]);

    expect(threads).toHaveLength(4);
    expect(threads.map((t) => t.messageIds)).toEqual([[4], [3], [2], [1]]);
  });

  it('generates deterministic fallback keys when rfcMessageId is missing and handles cycles safely', () => {
    const noIdWithSubj = msg(50, {
      rfcMessageId: null,
      subject: 'Re: Hello World',
      date: BASE_TS,
    });
    const noIdNoSubj = msg(51, {
      rfcMessageId: null,
      subject: '(No subject)',
      date: BASE_TS + 1_000,
    });
    const cycleA = msg(52, {
      rfcMessageId: '<cyc-a@example.com>',
      inReplyTo: '<cyc-b@example.com>',
      date: BASE_TS + 2_000,
    });
    const cycleB = msg(53, {
      rfcMessageId: '<cyc-b@example.com>',
      inReplyTo: '<cyc-a@example.com>',
      date: BASE_TS + 3_000,
    });

    const threads = computeJwzThreads([noIdWithSubj, noIdNoSubj, cycleA, cycleB]);

    expect(threads).toHaveLength(3);
    expect(threads.find((t) => t.messageIds.includes(50))?.key).toBe('subj:hello world:50');
    expect(threads.find((t) => t.messageIds.includes(51))?.key).toBe('msg:51');
    expect(threads.find((t) => t.messageIds.includes(52))?.messageIds).toEqual([52, 53]);
  });
});
