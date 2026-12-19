import { describe, expect, it, vi } from 'vitest';
import { GmailProvider } from '../index.js';

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

const API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

function createGmailHarness() {
  const requests: RecordedRequest[] = [];

  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const rawBody = typeof init?.body === 'string' ? init.body : undefined;
    const headers: Record<string, string> = {};
    if (init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers)) {
        if (typeof v === 'string') {
          headers[k.toLowerCase()] = v;
        }
      }
    }

    requests.push({
      url,
      method: init?.method ?? 'GET',
      headers,
      body: rawBody ? JSON.parse(rawBody) : undefined,
    });

    return new Response(JSON.stringify({ id: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const provider = new GmailProvider({
    email: 'user@gmail.com',
    oauth: { clientId: 'test-client-id' },
    tokens: {
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      expiresAt: Date.now() + 3_600_000,
    },
    apiBaseUrl: API_BASE,
    fetchImpl,
  });

  return { provider, requests };
}

describe('GmailProvider.apply', () => {
  it('sends modify removeLabelIds INBOX for archive', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'archive', remoteIds: ['msg-1', 'msg-2'] });

    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({
      url: `${API_BASE}/messages/msg-1/modify`,
      method: 'POST',
      body: { removeLabelIds: ['INBOX'] },
    });
    expect(requests[0]?.headers.authorization).toBe('Bearer test-access-token');
    expect(requests[1]).toMatchObject({
      url: `${API_BASE}/messages/msg-2/modify`,
      method: 'POST',
      body: { removeLabelIds: ['INBOX'] },
    });
  });

  it('sends modify addLabelIds INBOX for unarchive', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'unarchive', remoteIds: ['msg-10'] });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-10/modify`,
        method: 'POST',
        body: { addLabelIds: ['INBOX'] },
      }),
    ]);
  });

  it('sends modify addLabelIds/removeLabelIds STARRED for star', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'star', remoteIds: ['msg-a'], starred: true });
    await provider.apply({ type: 'star', remoteIds: ['msg-b'], starred: false });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-a/modify`,
        method: 'POST',
        body: { addLabelIds: ['STARRED'] },
      }),
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-b/modify`,
        method: 'POST',
        body: { removeLabelIds: ['STARRED'] },
      }),
    ]);
  });

  it('sends modify removeLabelIds/addLabelIds UNREAD for read', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'read', remoteIds: ['msg-r1'], read: true });
    await provider.apply({ type: 'read', remoteIds: ['msg-r2'], read: false });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-r1/modify`,
        method: 'POST',
        body: { removeLabelIds: ['UNREAD'] },
      }),
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-r2/modify`,
        method: 'POST',
        body: { addLabelIds: ['UNREAD'] },
      }),
    ]);
  });

  it('sends POST /trash for trash', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'trash', remoteIds: ['msg-t1'] });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-t1/trash`,
        method: 'POST',
        body: undefined,
      }),
    ]);
  });

  it('sends POST /untrash followed by modify addLabelIds INBOX for untrash', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({ type: 'untrash', remoteIds: ['msg-u1', 'msg-u2'] });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-u1/untrash`,
        method: 'POST',
        body: undefined,
      }),
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-u1/modify`,
        method: 'POST',
        body: { addLabelIds: ['INBOX'] },
      }),
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-u2/untrash`,
        method: 'POST',
        body: undefined,
      }),
      expect.objectContaining({
        url: `${API_BASE}/messages/msg-u2/modify`,
        method: 'POST',
        body: { addLabelIds: ['INBOX'] },
      }),
    ]);
  });

  it('sends modify addLabelIds target and removeLabelIds INBOX for move', async () => {
    const { provider, requests } = createGmailHarness();

    await provider.apply({
      type: 'move',
      remoteIds: ['msg/special'],
      folderRemoteId: 'Label_42',
    });

    expect(requests).toEqual([
      expect.objectContaining({
        url: `${API_BASE}/messages/msg%2Fspecial/modify`,
        method: 'POST',
        body: { addLabelIds: ['Label_42'], removeLabelIds: ['INBOX'] },
      }),
    ]);
  });
});
