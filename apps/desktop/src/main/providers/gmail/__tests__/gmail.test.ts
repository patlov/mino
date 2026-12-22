import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../../db/index.js';
import { getAccount, insertAccount, listInboxMessages } from '../../../db/queries.js';
import { SyncManager } from '../../../sync/manager.js';
import type { MailProvider, RawMessage } from '../../types.js';
import { GmailProvider, mapGmailMessageToRaw } from '../index.js';
import { generatePkcePair, runGmailOAuthLoopback } from '../oauth.js';

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

describe('Gmail OAuth PKCE loopback flow', () => {
  it('generates valid PKCE pair and completes real loopback callback + token exchange', async () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(codeChallenge).not.toBe(codeVerifier);

    // Local mock token endpoint
    const tokenServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe('demo-auth-code');
      expect(form.get('code_verifier')).toBeTruthy();

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'access-123',
          refresh_token: 'refresh-456',
          expires_in: 3600,
        }),
      );
    });

    await new Promise<void>((resolve) => tokenServer.listen(0, '127.0.0.1', resolve));
    const addr = tokenServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Bad address');

    try {
      const tokens = await runGmailOAuthLoopback(
        {
          clientId: 'test-client-id',
          tokenUrl: `http://127.0.0.1:${addr.port}/token`,
        },
        async (authUrl) => {
          const parsed = new URL(authUrl);
          expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
          expect(parsed.searchParams.get('client_id')).toBe('test-client-id');
          const redirectUri = parsed.searchParams.get('redirect_uri');
          const state = parsed.searchParams.get('state');
          if (!redirectUri || !state) throw new Error('Missing OAuth params');

          // Simulate browser redirect back to 127.0.0.1:<port>/oauth2callback
          const cb = await fetch(`${redirectUri}?code=demo-auth-code&state=${state}`);
          expect(cb.status).toBe(200);
        },
      );

      expect(tokens.accessToken).toBe('access-123');
      expect(tokens.refreshToken).toBe('refresh-456');
    } finally {
      tokenServer.close();
    }
  });

  it('rejects callback with mismatched state', async () => {
    await expect(
      runGmailOAuthLoopback(
        { clientId: 'test-client-id' },
        async (authUrl) => {
          const redirectUri = new URL(authUrl).searchParams.get('redirect_uri');
          await fetch(`${redirectUri}?code=abc&state=wrong-state`);
        },
        { timeoutMs: 3000 },
      ),
    ).rejects.toThrow(/Invalid OAuth callback state/);
  });
});

describe('GmailProvider sync, history fallback, MIME body, and unified inbox', () => {
  it('maps Gmail metadata including threadId and category labels', () => {
    const raw = mapGmailMessageToRaw({
      id: 'gm-1',
      threadId: 'thr-99',
      labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS'],
      snippet: 'Big spring sale',
      internalDate: '1700000005000',
      sizeEstimate: 2048,
      payload: {
        headers: [
          { name: 'From', value: '"Acme Shop" <deals@acme.example>' },
          { name: 'To', value: 'Patrick <patrick@gmail.com>' },
          { name: 'Subject', value: '50% off today' },
          { name: 'List-Unsubscribe', value: '<https://acme.example/unsub>' },
        ],
      },
    });

    expect(raw.remoteId).toBe('gm-1');
    expect(raw.remoteThreadId).toBe('thr-99');
    expect(raw.isRead).toBe(false);
    expect(raw.inInbox).toBe(true);
    expect(raw.gmailCategories).toEqual(['CATEGORY_PROMOTIONS']);
    expect(raw.headers['x-gmail-categories']).toEqual(['CATEGORY_PROMOTIONS']);
    expect(raw.headers['list-unsubscribe']).toBe('<https://acme.example/unsub>');
    expect(raw.from).toEqual({ name: 'Acme Shop', address: 'deals@acme.example' });
  });

  it('maps SPAM and TRASH labels before ARCHIVE with inInbox=false', () => {
    const spam = mapGmailMessageToRaw({
      id: 'gm-spam',
      threadId: 'thr-spam',
      labelIds: ['SPAM', 'UNREAD'],
      snippet: 'You won a prize',
      internalDate: '1700000006000',
      payload: { headers: [{ name: 'Subject', value: 'Free Prize' }] },
    });
    expect(spam.folderRemoteId).toBe('SPAM');
    expect(spam.folderRole).toBe('spam');
    expect(spam.inInbox).toBe(false);

    const trash = mapGmailMessageToRaw({
      id: 'gm-trash',
      threadId: 'thr-trash',
      labelIds: ['TRASH'],
      snippet: 'Deleted note',
      internalDate: '1700000007000',
      payload: { headers: [{ name: 'Subject', value: 'Old Note' }] },
    });
    expect(trash.folderRemoteId).toBe('TRASH');
    expect(trash.folderRole).toBe('trash');
    expect(trash.inInbox).toBe(false);
  });

  it('syncs trash and spam in initialSync with includeSpamTrash=true, 30-day cap, and deduplication', async () => {
    const listCalls: Array<{ q: string | null; includeSpamTrash: string | null }> = [];
    const fetchedMetadataIds: string[] = [];

    const mockMessages: Record<string, Record<string, unknown>> = {
      'm-inbox': {
        id: 'm-inbox',
        threadId: 't-inbox',
        labelIds: ['INBOX'],
        internalDate: '1700000001000',
        payload: { headers: [{ name: 'Subject', value: 'Inbox Mail' }] },
      },
      'm-trash': {
        id: 'm-trash',
        threadId: 't-trash',
        labelIds: ['TRASH'],
        internalDate: '1700000002000',
        payload: { headers: [{ name: 'Subject', value: 'Trashed Mail' }] },
      },
      'm-spam': {
        id: 'm-spam',
        threadId: 't-spam',
        labelIds: ['SPAM'],
        internalDate: '1700000003000',
        payload: { headers: [{ name: 'Subject', value: 'Spam Mail' }] },
      },
    };

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname.endsWith('/profile')) {
        return new Response(JSON.stringify({ emailAddress: 'me@gmail.com', historyId: '999' }), {
          status: 200,
        });
      }
      if (url.pathname.endsWith('/messages')) {
        const q = url.searchParams.get('q');
        const includeSpamTrash = url.searchParams.get('includeSpamTrash');
        listCalls.push({ q, includeSpamTrash });
        if (q === 'newer_than:90d') {
          return new Response(JSON.stringify({ messages: [{ id: 'm-inbox' }] }), { status: 200 });
        }
        if (q === 'newer_than:90d has:attachment') {
          return new Response(JSON.stringify({ messages: [] }), { status: 200 });
        }
        if (q === 'in:trash newer_than:30d') {
          return new Response(
            JSON.stringify({ messages: [{ id: 'm-trash' }, { id: 'm-inbox' }] }),
            {
              status: 200,
            },
          );
        }
        if (q === 'in:spam newer_than:30d') {
          return new Response(JSON.stringify({ messages: [{ id: 'm-spam' }, { id: 'm-trash' }] }), {
            status: 200,
          });
        }
        return new Response(`unexpected q: ${q}`, { status: 500 });
      }
      if (url.pathname.includes('/messages/')) {
        const id = url.pathname.split('/messages/')[1] ?? '';
        fetchedMetadataIds.push(id);
        return new Response(JSON.stringify(mockMessages[id]), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    const provider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000 },
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: mockFetch,
    });

    const synced: RawMessage[] = [];
    await provider.initialSync({ sinceDays: 90 }, (batch) => {
      synced.push(...batch);
    });

    expect(listCalls).toContainEqual({ q: 'newer_than:90d', includeSpamTrash: null });
    expect(listCalls).toContainEqual({
      q: 'newer_than:90d has:attachment',
      includeSpamTrash: null,
    });
    expect(listCalls).toContainEqual({ q: 'in:trash newer_than:30d', includeSpamTrash: 'true' });
    expect(listCalls).toContainEqual({ q: 'in:spam newer_than:30d', includeSpamTrash: 'true' });

    // Deduplicated across primary, trash, and spam lists
    expect(fetchedMetadataIds).toEqual(['m-inbox', 'm-trash', 'm-spam']);
    expect(synced.map((m) => ({ id: m.remoteId, role: m.folderRole, inInbox: m.inInbox }))).toEqual(
      [
        { id: 'm-inbox', role: 'inbox', inInbox: true },
        { id: 'm-trash', role: 'trash', inInbox: false },
        { id: 'm-spam', role: 'spam', inInbox: false },
      ],
    );
  });

  it('applies spam and unspam label modifications via POST /messages/:id/modify', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify({ id: 'ok' }), { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000 },
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: mockFetch,
    });

    await provider.apply({ type: 'spam', remoteIds: ['gm-1'] });
    await provider.apply({ type: 'unspam', remoteIds: ['gm-2'] });

    expect(calls).toEqual([
      {
        url: 'https://mock.local/gmail/v1/users/me/messages/gm-1/modify',
        method: 'POST',
        body: { addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] },
      },
      {
        url: 'https://mock.local/gmail/v1/users/me/messages/gm-2/modify',
        method: 'POST',
        body: { removeLabelIds: ['SPAM'], addLabelIds: ['INBOX'] },
      },
    ]);
  });

  it('permanently deletes messages via batchDelete (chunked at 500), falls back on 400, and handles 403 gracefully', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const provider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000 },
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: mockFetch,
    });

    const largeIds = Array.from({ length: 502 }, (_, i) => `gm-${i + 1}`);
    await provider.apply({ type: 'delete_permanently', remoteIds: largeIds });

    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      url: 'https://mock.local/gmail/v1/users/me/messages/batchDelete',
      method: 'POST',
      body: { ids: largeIds.slice(0, 500) },
    });
    expect(calls[1]).toEqual({
      url: 'https://mock.local/gmail/v1/users/me/messages/batchDelete',
      method: 'POST',
      body: { ids: largeIds.slice(500) },
    });

    // Falls back to individual DELETE when batchDelete fails with 400
    const fallbackCalls: Array<{ url: string; method: string }> = [];
    const fallbackFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      fallbackCalls.push({ url, method });
      if (url.endsWith('/messages/batchDelete')) {
        return new Response('Bad Request', { status: 400 });
      }
      if (url.endsWith('/messages/gm-missing')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const fallbackProvider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000 },
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: fallbackFetch,
    });

    await expect(
      fallbackProvider.apply({
        type: 'delete_permanently',
        remoteIds: ['gm-ok', 'gm-missing'],
      }),
    ).resolves.toBeUndefined();

    expect(fallbackCalls).toEqual([
      { url: 'https://mock.local/gmail/v1/users/me/messages/batchDelete', method: 'POST' },
      { url: 'https://mock.local/gmail/v1/users/me/messages/gm-ok', method: 'DELETE' },
      { url: 'https://mock.local/gmail/v1/users/me/messages/gm-missing', method: 'DELETE' },
    ]);

    // Handles 403 (e.g. gmail.modify scope without permanent delete) gracefully without throwing
    const forbiddenCalls: Array<{ url: string; method: string }> = [];
    const forbiddenFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      forbiddenCalls.push({ url, method: init?.method ?? 'GET' });
      return new Response('Insufficient Permission', { status: 403 });
    }) as unknown as typeof fetch;

    const forbiddenProvider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid' },
      tokens: { accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000 },
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: forbiddenFetch,
    });

    await expect(
      forbiddenProvider.apply({
        type: 'delete_permanently',
        remoteIds: ['gm-1', 'gm-2'],
      }),
    ).resolves.toBeUndefined();

    expect(forbiddenCalls).toEqual([
      { url: 'https://mock.local/gmail/v1/users/me/messages/batchDelete', method: 'POST' },
      { url: 'https://mock.local/gmail/v1/users/me/messages/gm-1', method: 'DELETE' },
    ]);
  });

  it('syncs metadata, runs history incremental sync, handles 404 expired historyId, and parses raw MIME', async () => {
    let historyExpired = false;
    const messages = new Map<string, Record<string, unknown>>([
      [
        'm1',
        {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX', 'UNREAD'],
          snippet: 'Hello from Gmail',
          internalDate: '1700000001000',
          payload: {
            headers: [
              { name: 'From', value: 'Alice <alice@example.com>' },
              { name: 'To', value: 'me@gmail.com' },
              { name: 'Subject', value: 'Lunch tomorrow?' },
            ],
          },
        },
      ],
      [
        'm2',
        {
          id: 'm2',
          threadId: 't2',
          labelIds: ['INBOX', 'CATEGORY_UPDATES'],
          snippet: 'Receipt attached',
          internalDate: '1700000002000',
          payload: {
            headers: [
              { name: 'From', value: 'Billing <billing@vendor.example>' },
              { name: 'To', value: 'me@gmail.com' },
              { name: 'Subject', value: 'Invoice #1042' },
            ],
          },
        },
      ],
    ]);

    const mimeSource = [
      'From: Alice <alice@example.com>',
      'To: me@gmail.com',
      'Subject: Lunch tomorrow?',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>See you at 12:30!</p><img src="cid:logo1">',
      '--b1',
      'Content-Type: image/png; name="logo.png"',
      'Content-Transfer-Encoding: base64',
      'Content-ID: <logo1>',
      'Content-Disposition: inline; filename="logo.png"',
      '',
      Buffer.from('fakepng').toString('base64'),
      '--b1--',
    ].join('\r\n');

    let currentHistoryId = '100';
    let tokenRefreshes = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname.endsWith('/token')) {
        tokenRefreshes += 1;
        return new Response(JSON.stringify({ access_token: 'refreshed-tok', expires_in: 3600 }), {
          status: 200,
        });
      }
      if (url.pathname.endsWith('/profile')) {
        return new Response(
          JSON.stringify({ emailAddress: 'me@gmail.com', historyId: currentHistoryId }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/labels')) {
        return new Response(
          JSON.stringify({
            labels: [
              { id: 'INBOX', name: 'INBOX' },
              { id: 'SENT', name: 'SENT' },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.pathname.endsWith('/messages')) {
        const q = url.searchParams.get('q') ?? '';
        if (q.includes('has:attachment')) {
          expect(url.searchParams.get('includeSpamTrash')).toBeNull();
          return new Response(JSON.stringify({ messages: [{ id: 'm2' }] }), { status: 200 });
        }
        if (q.startsWith('in:trash ') || q.startsWith('in:spam ')) {
          expect(url.searchParams.get('includeSpamTrash')).toBe('true');
          return new Response(JSON.stringify({ messages: [] }), { status: 200 });
        }
        expect(url.searchParams.get('includeSpamTrash')).toBeNull();
        expect(q).toBe('newer_than:90d');
        return new Response(
          JSON.stringify({ messages: [...messages.keys()].map((id) => ({ id })) }),
          { status: 200 },
        );
      }
      if (url.pathname.includes('/messages/')) {
        const id = url.pathname.split('/messages/')[1] ?? '';
        if (url.searchParams.get('format') === 'raw') {
          return new Response(JSON.stringify({ id, threadId: 't1', raw: base64Url(mimeSource) }), {
            status: 200,
          });
        }
        const found = messages.get(id);
        return found
          ? new Response(JSON.stringify(found), { status: 200 })
          : new Response('not found', { status: 404 });
      }
      if (url.pathname.endsWith('/history')) {
        if (historyExpired) {
          return new Response('historyId expired', { status: 404 });
        }
        return new Response(
          JSON.stringify({
            historyId: '105',
            history: [
              {
                id: '102',
                messagesAdded: [{ message: { id: 'm3', threadId: 't1', labelIds: ['INBOX'] } }],
                messagesDeleted: [{ message: { id: 'm2' } }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    const updatedTokens: string[] = [];
    const provider = new GmailProvider({
      email: 'me@gmail.com',
      oauth: { clientId: 'cid', tokenUrl: 'https://mock.local/token' },
      tokens: { accessToken: 'expired', refreshToken: 'ref', expiresAt: 0 },
      onTokensUpdated: (t) => updatedTokens.push(t.accessToken),
      apiBaseUrl: 'https://mock.local/gmail/v1/users/me',
      fetchImpl: mockFetch,
    });

    const batches: RawMessage[][] = [];
    const state = await provider.initialSync({ sinceDays: 90 }, (b) => {
      batches.push(b);
    });
    expect(tokenRefreshes).toBe(1);
    expect(updatedTokens).toEqual(['refreshed-tok']);
    expect(state.historyId).toBe('100');
    expect(batches.flat()).toHaveLength(2);

    // Add m3 for incremental history sync
    messages.set('m3', {
      id: 'm3',
      threadId: 't1',
      labelIds: ['INBOX', 'UNREAD'],
      snippet: 'Sounds great!',
      internalDate: '1700000009000',
      payload: {
        headers: [
          { name: 'From', value: 'Alice <alice@example.com>' },
          { name: 'Subject', value: 'Re: Lunch tomorrow?' },
        ],
      },
    });

    const inc = await provider.incrementalSync(state);
    expect(inc.state.historyId).toBe('105');
    expect(
      inc.changes.find((c) => c.type === 'upsert' && c.message.remoteId === 'm3'),
    ).toBeTruthy();
    expect(inc.changes.find((c) => c.type === 'delete' && c.remoteId === 'm2')).toBeTruthy();

    // Expired historyId (404) falls back to fresh metadata resync
    historyExpired = true;
    currentHistoryId = '200';
    const fallback = await provider.incrementalSync({ historyId: '10' });
    expect(fallback.state.historyId).toBe('200');
    expect(fallback.changes[0]?.type).toBe('folder_resync');

    // fetchBody parses MIME + inline cidMap
    const body = await provider.fetchBody('m1');
    expect(body.bodyHtml).toContain('See you at 12:30!');
    expect(body.cidMap.logo1).toMatch(/^data:image\/png;base64,/);
  });

  it('unifies Gmail and IMAP accounts in one inbox and skips initialSync after restart', async () => {
    const db = openDatabase(':memory:');
    const cacheRoot = mkdtempSync(join(tmpdir(), 'stack-mail-m2-'));
    try {
      insertAccount(db, {
        id: 'gmail-1',
        kind: 'gmail',
        email: 'patrick@gmail.com',
        displayName: 'Patrick Gmail',
      });
      insertAccount(db, {
        id: 'imap-1',
        kind: 'imap',
        email: 'patrick@domain.example',
        displayName: 'Patrick Work',
        imapHost: 'imap.domain.example',
        imapPort: 993,
        smtpHost: 'smtp.domain.example',
        smtpPort: 465,
        tlsMode: 'tls',
      });

      const gmailInitial = vi.fn(async (_opts, onBatch: (msgs: RawMessage[]) => void) => {
        onBatch([
          mapGmailMessageToRaw({
            id: 'gm-10',
            threadId: 'gthr-1',
            labelIds: ['INBOX', 'UNREAD'],
            snippet: 'From Gmail',
            internalDate: '1700000020000',
            payload: {
              headers: [
                { name: 'From', value: 'Friend <friend@example.com>' },
                { name: 'Subject', value: 'Gmail hello' },
              ],
            },
          }),
        ]);
        return { historyId: '555' };
      });
      const gmailIncremental = vi.fn(async (st) => ({ changes: [], state: st }));

      const makeMockProvider = (
        initialSync: MailProvider['initialSync'],
        incrementalSync: MailProvider['incrementalSync'],
      ): MailProvider => ({
        connect: async () => {},
        disconnect: async () => {},
        listFolders: async () => [{ remoteId: 'INBOX', name: 'INBOX', role: 'inbox' }],
        initialSync,
        incrementalSync,
        watch: () => () => {},
        fetchBody: async () => ({ bodyText: 'hi', bodyHtml: null, attachments: [], cidMap: {} }),
        fetchAttachment: async () => Buffer.alloc(0),
        apply: async () => undefined,
        send: async () => ({ remoteId: 's1' }),
        saveDraft: async () => ({ remoteId: 'd1' }),
      });

      const imapProvider = makeMockProvider(
        async (_opts, onBatch) => {
          await onBatch([
            {
              remoteId: 'INBOX:1',
              folderRemoteId: 'INBOX',
              folderRole: 'inbox',
              uid: 1,
              references: [],
              from: { name: 'Colleague', address: 'colleague@domain.example' },
              to: [{ name: 'Patrick', address: 'patrick@domain.example' }],
              cc: [],
              subject: 'IMAP hello',
              snippet: 'From IMAP',
              date: 1700000010000,
              size: 400,
              flags: [],
              hasAttachments: false,
              headers: {},
              isRead: false,
              isStarred: false,
              inInbox: true,
              isDraft: false,
              isSent: false,
            },
          ]);
          return { folders: { INBOX: { uidvalidity: 1, lastUid: 1 } } };
        },
        async (st) => ({ changes: [], state: st }),
      );

      const gmailProvider = makeMockProvider(gmailInitial, gmailIncremental);
      const factory = (acc: { id: string }) =>
        acc.id === 'gmail-1' ? gmailProvider : imapProvider;

      const manager1 = new SyncManager(db, factory, cacheRoot);
      await manager1.syncAccount('gmail-1');
      await manager1.syncAccount('imap-1');
      await manager1.stopAll();

      // Unified inbox contains both accounts newest first, and account filter isolates each
      const unified = listInboxMessages(db, null);
      expect(unified.map((m) => m.subject)).toEqual(['Gmail hello', 'IMAP hello']);
      expect(listInboxMessages(db, 'gmail-1')).toHaveLength(1);
      expect(listInboxMessages(db, 'imap-1')).toHaveLength(1);
      expect(getAccount(db, 'gmail-1')?.syncState.historyId).toBe('555');

      // Simulated app restart: new SyncManager reuses persisted historyId and does NOT re-run initialSync
      const manager2 = new SyncManager(db, factory, cacheRoot);
      await manager2.syncAccount('gmail-1');
      expect(gmailInitial).toHaveBeenCalledTimes(1);
      expect(gmailIncremental).toHaveBeenCalledTimes(1);
      await manager2.stopAll();
    } finally {
      db.close();
      rmSync(cacheRoot, { recursive: true, force: true });
    }
  });
});
