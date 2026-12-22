import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import type { RawMessage } from '../../types.js';
import { MicrosoftProvider, mapGraphMessageToRaw } from '../index.js';
import {
  buildMicrosoftAuthUrl,
  exchangeMicrosoftAuthCode,
  generatePkcePair,
  MICROSOFT_OAUTH_SCOPES,
  refreshMicrosoftAccessToken,
  runMicrosoftOAuthLoopback,
} from '../oauth.js';

function makeValidTokens(
  overrides: Partial<{ accessToken: string; refreshToken: string; expiresAt: number }> = {},
) {
  return {
    accessToken: overrides.accessToken ?? 'valid-access-token',
    refreshToken: overrides.refreshToken ?? 'valid-refresh-token',
    expiresAt: overrides.expiresAt ?? Date.now() + 3_600_000,
  };
}

describe('Microsoft OAuth2 PKCE flow', () => {
  it('generates a valid S256 PKCE verifier and challenge pair', () => {
    const { codeVerifier, codeChallenge } = generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(codeChallenge).not.toBe(codeVerifier);

    const expected = createHash('sha256')
      .update(codeVerifier)
      .digest('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(codeChallenge).toBe(expected);
  });

  it('builds multi-tenant /common and custom-tenant Microsoft authorize URLs', () => {
    const url = new URL(
      buildMicrosoftAuthUrl({
        clientId: 'ms-client-id',
        redirectUri: 'http://127.0.0.1:43210/oauth2callback',
        codeChallenge: 'challenge-123',
        state: 'state-xyz',
      }),
    );

    expect(url.origin).toBe('https://login.microsoftonline.com');
    expect(url.pathname).toBe('/common/oauth2/v2.0/authorize');
    expect(url.searchParams.get('client_id')).toBe('ms-client-id');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:43210/oauth2callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state-xyz');
    expect(url.searchParams.get('scope')).toBe(MICROSOFT_OAUTH_SCOPES.join(' '));

    const tenantUrl = new URL(
      buildMicrosoftAuthUrl({
        clientId: 'ms-client-id',
        redirectUri: 'http://127.0.0.1:43210/oauth2callback',
        codeChallenge: 'challenge-123',
        state: 'state-xyz',
        tenantId: 'contoso.onmicrosoft.com',
      }),
    );
    expect(tenantUrl.pathname).toBe('/contoso.onmicrosoft.com/oauth2/v2.0/authorize');
  });

  it('exchanges authorization code with PKCE without requiring client_secret', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
      expect(init?.method).toBe('POST');
      const form = new URLSearchParams(String(init?.body ?? ''));
      expect(form.get('client_id')).toBe('ms-public-client');
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe('auth-code-99');
      expect(form.get('code_verifier')).toBe('verifier-abc');
      expect(form.get('redirect_uri')).toBe('http://127.0.0.1:50000/oauth2callback');
      expect(form.get('client_secret')).toBeNull();

      return new Response(
        JSON.stringify({
          access_token: 'ms-access-1',
          refresh_token: 'ms-refresh-1',
          expires_in: 3600,
          scope: MICROSOFT_OAUTH_SCOPES.join(' '),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const tokens = await exchangeMicrosoftAuthCode(
      { clientId: 'ms-public-client' },
      {
        code: 'auth-code-99',
        codeVerifier: 'verifier-abc',
        redirectUri: 'http://127.0.0.1:50000/oauth2callback',
      },
      mockFetch,
    );

    expect(tokens.accessToken).toBe('ms-access-1');
    expect(tokens.refreshToken).toBe('ms-refresh-1');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
  });

  it('refreshes access token and handles refresh token rotation', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/token');
      const form = new URLSearchParams(String(init?.body ?? ''));
      expect(form.get('grant_type')).toBe('refresh_token');
      expect(form.get('refresh_token')).toBe('old-refresh');
      expect(form.get('client_secret')).toBe('optional-secret');

      return new Response(
        JSON.stringify({
          access_token: 'new-access',
          refresh_token: 'rotated-refresh',
          expires_in: 1800,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const refreshed = await refreshMicrosoftAccessToken(
      { clientId: 'ms-client', clientSecret: 'optional-secret' },
      'old-refresh',
      mockFetch,
    );

    expect(refreshed.accessToken).toBe('new-access');
    expect(refreshed.refreshToken).toBe('rotated-refresh');
    expect(refreshed.expiresAt).toBeGreaterThan(Date.now());
  });

  it('completes real 127.0.0.1 loopback flow, displays Connected HTML, and rejects bad state', async () => {
    const tokenServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe('ms-loopback-code');
      expect(form.get('code_verifier')).toBeTruthy();

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          access_token: 'loopback-access',
          refresh_token: 'loopback-refresh',
          expires_in: 3600,
        }),
      );
    });

    await new Promise<void>((resolve) => tokenServer.listen(0, '127.0.0.1', resolve));
    const addr = tokenServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock token server');

    try {
      const result = await runMicrosoftOAuthLoopback(
        {
          clientId: 'desktop-client-id',
          tokenUrl: `http://127.0.0.1:${addr.port}/token`,
        },
        async (authUrl) => {
          const parsed = new URL(authUrl);
          const redirectUri = parsed.searchParams.get('redirect_uri');
          const state = parsed.searchParams.get('state');
          expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth2callback$/);
          if (!redirectUri || !state) throw new Error('Missing redirectUri or state');

          const cb = await fetch(`${redirectUri}?code=ms-loopback-code&state=${state}`);
          expect(cb.status).toBe(200);
          const html = await cb.text();
          expect(html).toContain('Connected to Mino — you can close this tab.');
        },
      );

      expect(result.tokens.accessToken).toBe('loopback-access');
      expect(result.tokens.refreshToken).toBe('loopback-refresh');
    } finally {
      tokenServer.close();
    }

    await expect(
      runMicrosoftOAuthLoopback(
        { clientId: 'desktop-client-id' },
        async (authUrl) => {
          const redirectUri = new URL(authUrl).searchParams.get('redirect_uri');
          await fetch(`${redirectUri}?code=abc&state=bad-state`);
        },
        { timeoutMs: 3000 },
      ),
    ).rejects.toThrow(/Invalid OAuth callback state/);
  });
});

describe('MicrosoftProvider (Graph v1.0)', () => {
  it('maps Graph message resources into RawMessage cleanly', () => {
    const raw = mapGraphMessageToRaw({
      id: 'AAMkMsg1',
      conversationId: 'AAQkConv1',
      internetMessageId: '<msg1@outlook.com>',
      internetMessageHeaders: [
        { name: 'In-Reply-To', value: '<parent@outlook.com>' },
        { name: 'References', value: '<root@outlook.com> <parent@outlook.com>' },
        { name: 'List-Unsubscribe', value: '<https://example.com/unsub>' },
      ],
      from: { emailAddress: { name: 'Alice', address: 'Alice@Contoso.com' } },
      toRecipients: [{ emailAddress: { name: 'Bob', address: 'bob@outlook.com' } }],
      ccRecipients: [{ emailAddress: { name: 'Carol', address: 'carol@outlook.com' } }],
      subject: 'Quarterly Update',
      bodyPreview: 'Numbers look great!',
      receivedDateTime: '2026-12-01T10:00:00Z',
      isRead: false,
      flag: { flagStatus: 'flagged' },
      hasAttachments: true,
      isDraft: false,
      parentFolderId: 'inbox',
    });

    expect(raw.remoteId).toBe('AAMkMsg1');
    expect(raw.remoteThreadId).toBe('AAQkConv1');
    expect(raw.rfcMessageId).toBe('<msg1@outlook.com>');
    expect(raw.inReplyTo).toBe('<parent@outlook.com>');
    expect(raw.references).toEqual(['<root@outlook.com>', '<parent@outlook.com>']);
    expect(raw.from).toEqual({ name: 'Alice', address: 'alice@contoso.com' });
    expect(raw.to).toEqual([{ name: 'Bob', address: 'bob@outlook.com' }]);
    expect(raw.cc).toEqual([{ name: 'Carol', address: 'carol@outlook.com' }]);
    expect(raw.isRead).toBe(false);
    expect(raw.isStarred).toBe(true);
    expect(raw.hasAttachments).toBe(true);
    expect(raw.inInbox).toBe(true);
    expect(raw.folderRole).toBe('inbox');
    expect(raw.headers['list-unsubscribe']).toBe('<https://example.com/unsub>');
  });

  it('fetches profile with mail and falls back to userPrincipalName when mail is null', async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toContain('/me?$select=mail,userPrincipalName,displayName');
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          JSON.stringify({
            mail: 'patrick@contoso.com',
            userPrincipalName: 'patrick_upn@contoso.onmicrosoft.com',
            displayName: 'Patrick Contoso',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          mail: null,
          userPrincipalName: 'personal@outlook.com',
          displayName: 'Personal User',
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    expect(await provider.getProfile()).toEqual({
      email: 'patrick@contoso.com',
      displayName: 'Patrick Contoso',
    });
    expect(await provider.getProfile()).toEqual({
      email: 'personal@outlook.com',
      displayName: 'Personal User',
    });
  });

  it('lists folders and maps both English and German Microsoft folder names to FolderRole', async () => {
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toContain('/me/mailFolders?$top=50');
      return new Response(
        JSON.stringify({
          value: [
            { id: 'f-en-inbox', displayName: 'Inbox' },
            { id: 'f-en-sent', displayName: 'Sent Items' },
            { id: 'f-en-drafts', displayName: 'Drafts' },
            { id: 'f-en-archive', displayName: 'Archive' },
            { id: 'f-en-trash', displayName: 'Deleted Items' },
            { id: 'f-en-spam', displayName: 'Junk Email' },
            { id: 'f-de-inbox', displayName: 'Posteingang' },
            { id: 'f-de-sent', displayName: 'Gesendete Elemente' },
            { id: 'f-de-drafts', displayName: 'Entwürfe' },
            { id: 'f-de-archive', displayName: 'Archiv' },
            { id: 'f-de-trash', displayName: 'Gelöschte Elemente' },
            { id: 'f-de-spam', displayName: 'Junk-E-Mail' },
            { id: 'f-custom', displayName: 'Receipts 2026' },
          ],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const folders = await provider.listFolders();
    const roleById = Object.fromEntries(folders.map((f) => [f.remoteId, f.role]));
    expect(roleById).toEqual({
      'f-en-inbox': 'inbox',
      'f-en-sent': 'sent',
      'f-en-drafts': 'drafts',
      'f-en-archive': 'archive',
      'f-en-trash': 'trash',
      'f-en-spam': 'spam',
      'f-de-inbox': 'inbox',
      'f-de-sent': 'sent',
      'f-de-drafts': 'drafts',
      'f-de-archive': 'archive',
      'f-de-trash': 'trash',
      'f-de-spam': 'spam',
      'f-custom': 'other',
    });
  });

  it('performs initialSync with deltaLink, incrementalSync with @removed, and 410 recovery', async () => {
    let deltaExpired = false;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url === 'https://graph.mock/v1.0/delta-page-2') {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'in-2',
                conversationId: 'c-2',
                from: { emailAddress: { name: 'Bob', address: 'bob@example.com' } },
                subject: 'Inbox Page 2',
                bodyPreview: 'Second page',
                receivedDateTime: '2026-12-10T10:00:00Z',
                isRead: true,
              },
            ],
            '@odata.deltaLink': 'https://graph.mock/v1.0/delta-token-1',
          }),
          { status: 200 },
        );
      }

      if (url.includes('/me/mailFolders/inbox/messages/delta')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'in-1',
                conversationId: 'c-1',
                from: { emailAddress: { name: 'Alice', address: 'alice@example.com' } },
                subject: 'Inbox Page 1',
                bodyPreview: 'First page',
                receivedDateTime: '2026-12-11T10:00:00Z',
                isRead: false,
              },
            ],
            '@odata.nextLink': 'https://graph.mock/v1.0/delta-page-2',
          }),
          { status: 200 },
        );
      }

      if (url.includes('/me/mailFolders/sentitems/messages')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'sent-1',
                conversationId: 'c-1',
                from: { emailAddress: { name: 'Me', address: 'me@outlook.com' } },
                toRecipients: [{ emailAddress: { name: 'Alice', address: 'alice@example.com' } }],
                subject: 'Re: Inbox Page 1',
                bodyPreview: 'Sent reply',
                receivedDateTime: '2026-12-11T11:00:00Z',
                isRead: true,
                parentFolderId: 'sentitems',
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url === 'https://graph.mock/v1.0/delta-token-1') {
        if (deltaExpired) {
          return new Response(JSON.stringify({ error: { code: 'SyncStateNotFound' } }), {
            status: 410,
          });
        }
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'in-3',
                conversationId: 'c-3',
                from: { emailAddress: { name: 'Carol', address: 'carol@example.com' } },
                subject: 'New Arrival',
                bodyPreview: 'Brand new email',
                receivedDateTime: '2026-12-12T12:00:00Z',
                isRead: false,
              },
              {
                id: 'in-2',
                '@removed': { reason: 'deleted' },
              },
            ],
            '@odata.deltaLink': 'https://graph.mock/v1.0/delta-token-2',
          }),
          { status: 200 },
        );
      }

      return new Response(`unexpected url: ${url}`, { status: 500 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const batches: RawMessage[][] = [];
    const syncState = await provider.initialSync({ sinceDays: 30 }, (batch) => {
      batches.push(batch);
    });

    expect(syncState.deltaLink).toBe('https://graph.mock/v1.0/delta-token-1');
    const allInitial = batches.flat();
    expect(allInitial.map((m) => m.remoteId)).toEqual(['in-1', 'in-2', 'sent-1']);
    expect(allInitial.find((m) => m.remoteId === 'sent-1')?.isSent).toBe(true);
    expect(allInitial.find((m) => m.remoteId === 'in-1')?.inInbox).toBe(true);

    // Normal incremental sync with upsert + @removed delete
    const inc = await provider.incrementalSync(syncState);
    expect(inc.state.deltaLink).toBe('https://graph.mock/v1.0/delta-token-2');
    expect(inc.changes).toHaveLength(2);
    expect(inc.changes[0]).toMatchObject({
      type: 'upsert',
      isNewArrival: true,
      message: { remoteId: 'in-3', subject: 'New Arrival' },
    });
    expect(inc.changes[1]).toEqual({ type: 'delete', remoteId: 'in-2' });

    // Expired deltaLink (410 Gone) cleanly recovers via folder_resync
    deltaExpired = true;
    const recovered = await provider.incrementalSync({
      deltaLink: 'https://graph.mock/v1.0/delta-token-1',
    });
    expect(recovered.state.deltaLink).toBe('https://graph.mock/v1.0/delta-token-1');
    expect(recovered.changes).toHaveLength(1);
    expect(recovered.changes[0]?.type).toBe('folder_resync');
    if (recovered.changes[0]?.type === 'folder_resync') {
      expect(recovered.changes[0].messages.map((m) => m.remoteId)).toEqual([
        'in-1',
        'in-2',
        'sent-1',
      ]);
    }
  });

  it('syncs junkemail (spam) and deleteditems (trash) in initialSync with 30-day cap and ignores missing folders', async () => {
    const folderUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('/me/mailFolders/inbox/messages/delta')) {
        return new Response(
          JSON.stringify({
            value: [],
            '@odata.deltaLink': 'https://graph.mock/v1.0/delta-1',
          }),
          { status: 200 },
        );
      }
      if (url.includes('/me/mailFolders/sentitems/messages')) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      if (url.includes('/me/mailFolders/junkemail/messages')) {
        folderUrls.push(url);
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'junk-1',
                conversationId: 'c-junk',
                from: { emailAddress: { name: 'Spammer', address: 'spam@bad.example' } },
                subject: 'Win Cash Now',
                bodyPreview: 'Click here',
                receivedDateTime: '2026-12-15T10:00:00Z',
                isRead: false,
                parentFolderId: 'opaque-junk-id',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes('/me/mailFolders/deleteditems/messages')) {
        folderUrls.push(url);
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'del-1',
                conversationId: 'c-del',
                from: { emailAddress: { name: 'Bob', address: 'bob@example.com' } },
                subject: 'Deleted Thread',
                bodyPreview: 'Removed',
                receivedDateTime: '2026-12-16T10:00:00Z',
                isRead: true,
                parentFolderId: 'opaque-del-id',
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(`unexpected: ${url}`, { status: 500 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const synced: RawMessage[] = [];
    const now = Date.now();
    await provider.initialSync({ sinceDays: 90 }, (batch) => {
      synced.push(...batch);
    });

    expect(folderUrls).toHaveLength(2);
    for (const rawUrl of folderUrls) {
      const parsed = new URL(rawUrl);
      expect(parsed.searchParams.get('$top')).toBe('50');
      const filter = parsed.searchParams.get('$filter') ?? '';
      const isoMatch = /receivedDateTime ge (\S+)/.exec(filter);
      expect(isoMatch).toBeTruthy();
      const filterMs = Date.parse(isoMatch?.[1] ?? '');
      expect(Math.round((now - filterMs) / 86_400_000)).toBe(30);
    }

    expect(synced).toHaveLength(2);
    expect(synced[0]).toMatchObject({
      remoteId: 'junk-1',
      folderRole: 'spam',
      inInbox: false,
    });
    expect(synced[1]).toMatchObject({
      remoteId: 'del-1',
      folderRole: 'trash',
      inInbox: false,
    });

    // Missing/failing junkemail and deleteditems folders never fail initialSync
    const failingFoldersFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/me/mailFolders/inbox/messages/delta')) {
        return new Response(
          JSON.stringify({ value: [], '@odata.deltaLink': 'https://graph.mock/v1.0/delta-2' }),
          { status: 200 },
        );
      }
      if (url.includes('/me/mailFolders/sentitems/messages')) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      return new Response('Folder not found', { status: 404 });
    }) as unknown as typeof fetch;

    const resilientProvider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: failingFoldersFetch,
    });

    const resilientState = await resilientProvider.initialSync({ sinceDays: 30 }, () => {});
    expect(resilientState.deltaLink).toBe('https://graph.mock/v1.0/delta-2');
  });

  it('fetches HTML body with inline CID map, attachments, and downloads attachment buffer', async () => {
    const logoBytes = Buffer.from('fake-png-bytes');
    const pdfBytes = Buffer.from('%PDF-1.7-demo');

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);

      if (url.endsWith('/me/messages/msg-body?$select=body,hasAttachments')) {
        expect(headers.get('prefer')).toBe('outlook.body-content-type="html"');
        return new Response(
          JSON.stringify({
            body: {
              contentType: 'html',
              content: '<div><p>Hello <b>World</b></p><img src="cid:logo-cid-1" /></div>',
            },
            hasAttachments: true,
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/me/messages/msg-body/attachments')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                '@odata.type': '#microsoft.graph.fileAttachment',
                id: 'att-inline',
                name: 'logo.png',
                contentType: 'image/png',
                size: logoBytes.length,
                isInline: true,
                contentId: '<logo-cid-1>',
                contentBytes: logoBytes.toString('base64'),
              },
              {
                '@odata.type': '#microsoft.graph.fileAttachment',
                id: 'att-pdf',
                name: 'invoice.pdf',
                contentType: 'application/pdf',
                size: pdfBytes.length,
                isInline: false,
                contentId: null,
                contentBytes: pdfBytes.toString('base64'),
              },
            ],
          }),
          { status: 200 },
        );
      }

      if (url.endsWith('/me/messages/msg-body/attachments/att-pdf')) {
        return new Response(
          JSON.stringify({
            id: 'att-pdf',
            name: 'invoice.pdf',
            contentType: 'application/pdf',
            contentBytes: pdfBytes.toString('base64'),
          }),
          { status: 200 },
        );
      }

      return new Response(`unexpected: ${url}`, { status: 500 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const body = await provider.fetchBody('msg-body');
    expect(body.bodyHtml).toContain('Hello <b>World</b>');
    expect(body.bodyText).toContain('Hello World');
    expect(body.attachments).toHaveLength(2);
    expect(body.attachments[1]).toMatchObject({
      partId: 'att-pdf',
      filename: 'invoice.pdf',
      mime: 'application/pdf',
      contentId: null,
    });
    expect(body.cidMap['logo-cid-1']).toBe(`data:image/png;base64,${logoBytes.toString('base64')}`);

    const downloaded = await provider.fetchAttachment('msg-body', 'att-pdf');
    expect(downloaded.equals(pdfBytes)).toBe(true);
  });

  it('applies read, star, archive (with remoteIdMap), unarchive, trash, untrash, and move ops', async () => {
    const calls: Array<{ method: string; path: string; body: unknown }> = [];

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init?.method ?? 'GET', path: url.pathname, body: parsedBody });

      if (url.pathname.endsWith('/move')) {
        const dest = (parsedBody as { destinationId: string }).destinationId;
        return new Response(JSON.stringify({ id: `moved-to-${dest}` }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    expect(await provider.apply({ type: 'read', remoteIds: ['m1'], read: true })).toBeUndefined();
    expect(
      await provider.apply({ type: 'star', remoteIds: ['m1'], starred: true }),
    ).toBeUndefined();
    expect(
      await provider.apply({ type: 'star', remoteIds: ['m1'], starred: false }),
    ).toBeUndefined();

    const archiveRes = await provider.apply({ type: 'archive', remoteIds: ['m1'] });
    expect(archiveRes).toEqual({ remoteIdMap: { m1: 'moved-to-archive' } });

    const unarchiveRes = await provider.apply({ type: 'unarchive', remoteIds: ['m2'] });
    expect(unarchiveRes).toEqual({ remoteIdMap: { m2: 'moved-to-inbox' } });

    const trashRes = await provider.apply({ type: 'trash', remoteIds: ['m3'] });
    expect(trashRes).toEqual({ remoteIdMap: { m3: 'moved-to-deleteditems' } });

    const untrashInbox = await provider.apply({
      type: 'untrash',
      remoteIds: ['m4'],
      restoreInbox: true,
    });
    expect(untrashInbox).toEqual({ remoteIdMap: { m4: 'moved-to-inbox' } });

    const untrashArchive = await provider.apply({
      type: 'untrash',
      remoteIds: ['m5'],
      restoreInbox: false,
    });
    expect(untrashArchive).toEqual({ remoteIdMap: { m5: 'moved-to-archive' } });

    const spamRes = await provider.apply({ type: 'spam', remoteIds: ['m-spam'] });
    expect(spamRes).toEqual({ remoteIdMap: { 'm-spam': 'moved-to-junkemail' } });

    const unspamRes = await provider.apply({ type: 'unspam', remoteIds: ['m-unspam'] });
    expect(unspamRes).toEqual({ remoteIdMap: { 'm-unspam': 'moved-to-inbox' } });

    const moveRes = await provider.apply({
      type: 'move',
      remoteIds: ['m6'],
      folderRemoteId: 'custom-folder-9',
    });
    expect(moveRes).toEqual({ remoteIdMap: { m6: 'moved-to-custom-folder-9' } });

    expect(calls[0]).toEqual({
      method: 'PATCH',
      path: '/v1.0/me/messages/m1',
      body: { isRead: true },
    });
    expect(calls[1]).toEqual({
      method: 'PATCH',
      path: '/v1.0/me/messages/m1',
      body: { flag: { flagStatus: 'flagged' } },
    });
    expect(calls[2]).toEqual({
      method: 'PATCH',
      path: '/v1.0/me/messages/m1',
      body: { flag: { flagStatus: 'notFlagged' } },
    });
  });

  it('permanently deletes messages via DELETE /me/messages/:id and ignores 404 cleanly', async () => {
    const calls: Array<{ method: string; url: string }> = [];

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push({ method: init?.method ?? 'GET', url });
      if (url.endsWith('/me/messages/missing-msg')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const result = await provider.apply({
      type: 'delete_permanently',
      remoteIds: ['msg-1', 'missing-msg', 'msg/with+chars='],
    });

    expect(result).toBeUndefined();
    expect(calls).toEqual([
      { method: 'DELETE', url: 'https://graph.mock/v1.0/me/messages/msg-1' },
      { method: 'DELETE', url: 'https://graph.mock/v1.0/me/messages/missing-msg' },
      { method: 'DELETE', url: 'https://graph.mock/v1.0/me/messages/msg%2Fwith%2Bchars%3D' },
    ]);
  });

  it('sends MIME email as base64 text/plain, saves/deletes drafts, and searches remote with ConsistencyLevel', async () => {
    const mime = Buffer.from(
      [
        'From: Me <me@outlook.com>',
        'To: Alice <alice@example.com>',
        'Cc: Bob <bob@example.com>',
        'Message-ID: <mime-send-42@outlook.com>',
        'Subject: MIME Test',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>Hello MIME!</p>',
      ].join('\r\n'),
      'utf8',
    );

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      const headers = new Headers(init?.headers);

      if (url.pathname === '/v1.0/me/sendMail') {
        expect(init?.method).toBe('POST');
        expect(headers.get('content-type')).toBe('text/plain');
        expect(init?.body).toBe(mime.toString('base64'));
        return new Response(null, { status: 202 });
      }

      if (url.pathname === '/v1.0/me/messages' && init?.method === 'POST') {
        const payload = JSON.parse(String(init.body));
        expect(payload.subject).toBe('MIME Test');
        expect(payload.body).toEqual({ contentType: 'HTML', content: '<p>Hello MIME!</p>' });
        expect(payload.toRecipients).toEqual([
          { emailAddress: { name: 'Alice', address: 'alice@example.com' } },
        ]);
        return new Response(JSON.stringify({ id: 'draft-101' }), { status: 201 });
      }

      if (url.pathname === '/v1.0/me/messages/draft-101' && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ id: 'draft-101' }), { status: 200 });
      }

      if (url.pathname === '/v1.0/me/messages/draft-101' && init?.method === 'DELETE') {
        return new Response(null, { status: 204 });
      }

      if (url.pathname === '/v1.0/me/messages' && url.searchParams.has('$search')) {
        expect(headers.get('consistencylevel')).toBe('eventual');
        expect(url.searchParams.get('$search')).toBe('"invoice \\"2026\\""');
        expect(url.searchParams.get('$top')).toBe('15');
        return new Response(
          JSON.stringify({
            value: [
              {
                id: 'sr-1',
                conversationId: 'c-sr-1',
                from: { emailAddress: { name: 'Billing', address: 'billing@acme.com' } },
                subject: 'Invoice 2026',
                bodyPreview: 'Your invoice is ready',
                receivedDateTime: '2026-12-05T09:00:00Z',
                isRead: true,
              },
            ],
          }),
          { status: 200 },
        );
      }

      return new Response(`unexpected: ${init?.method} ${url.href}`, { status: 500 });
    }) as unknown as typeof fetch;

    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens(),
      graphBaseUrl: 'https://graph.mock/v1.0',
      fetchImpl: mockFetch,
    });

    const sent = await provider.send(mime);
    expect(sent.remoteId).toBe('<mime-send-42@outlook.com>');

    const createdDraft = await provider.saveDraft(mime);
    expect(createdDraft).toEqual({ remoteId: 'draft-101', draftId: 'draft-101' });

    const updatedDraft = await provider.saveDraft(mime, 'draft-101');
    expect(updatedDraft).toEqual({ remoteId: 'draft-101', draftId: 'draft-101' });

    await provider.deleteDraft('draft-101');

    const results = await provider.searchRemote('invoice "2026"', { limit: 15 });
    expect(results).toHaveLength(1);
    expect(results[0]?.remoteId).toBe('sr-1');
    expect(results[0]?.subject).toBe('Invoice 2026');
  });

  it('auto-refreshes token on 401 and invokes onTokensUpdated', async () => {
    let profileCalls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);

      if (url === 'https://auth.mock/token') {
        return new Response(
          JSON.stringify({
            access_token: 'fresh-access-token',
            refresh_token: 'fresh-refresh-token',
            expires_in: 3600,
          }),
          { status: 200 },
        );
      }

      if (url.includes('/me?$select=mail')) {
        profileCalls += 1;
        if (headers.get('authorization') === 'Bearer stale-token') {
          return new Response('Unauthorized', { status: 401 });
        }
        expect(headers.get('authorization')).toBe('Bearer fresh-access-token');
        return new Response(
          JSON.stringify({ mail: 'user@outlook.com', displayName: 'Refreshed User' }),
          { status: 200 },
        );
      }

      return new Response('unexpected', { status: 500 });
    }) as unknown as typeof fetch;

    const updated: Array<{ accessToken: string; refreshToken: string }> = [];
    const provider = new MicrosoftProvider({
      clientId: 'cid',
      tokens: makeValidTokens({ accessToken: 'stale-token', refreshToken: 'old-refresh' }),
      onTokensUpdated: (t) =>
        updated.push({ accessToken: t.accessToken, refreshToken: t.refreshToken }),
      graphBaseUrl: 'https://graph.mock/v1.0',
      tokenUrl: 'https://auth.mock/token',
      fetchImpl: mockFetch,
    });

    const profile = await provider.getProfile();
    expect(profile).toEqual({ email: 'user@outlook.com', displayName: 'Refreshed User' });
    expect(profileCalls).toBe(2);
    expect(updated).toEqual([
      { accessToken: 'fresh-access-token', refreshToken: 'fresh-refresh-token' },
    ]);
  });

  it('polls on watch interval and cleans up on unsubscribe/disconnect', async () => {
    vi.useFakeTimers();
    try {
      const provider = new MicrosoftProvider({
        clientId: 'cid',
        tokens: makeValidTokens(),
        pollIntervalMs: 5000,
      });

      const onChange = vi.fn();
      const unsub = provider.watch(onChange);

      await vi.advanceTimersByTimeAsync(11_000);
      expect(onChange).toHaveBeenCalledTimes(2);

      unsub();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(onChange).toHaveBeenCalledTimes(2);

      // Verify disconnect also stops an active watcher
      provider.watch(onChange);
      await provider.disconnect();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(onChange).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
