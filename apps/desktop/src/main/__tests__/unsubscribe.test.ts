import { describe, expect, it, vi } from 'vitest';
import { executeUnsubscribe, parseUnsubscribeHeaders } from '../unsubscribe.js';

describe('parseUnsubscribeHeaders', () => {
  it('returns null for null, undefined, or missing List-Unsubscribe headers', () => {
    expect(parseUnsubscribeHeaders(null)).toBeNull();
    expect(parseUnsubscribeHeaders(undefined)).toBeNull();
    expect(parseUnsubscribeHeaders({})).toBeNull();
    expect(parseUnsubscribeHeaders({ Subject: 'Newsletter' })).toBeNull();
  });

  it('parses case-insensitive headers with both https and mailto and RFC 8058 one-click', () => {
    const result = parseUnsubscribeHeaders({
      'LIST-UNSUBSCRIBE':
        '<mailto:unsub@news.example.com?subject=unsubscribe>, <https://news.example.com/unsub?id=42>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });

    expect(result).toEqual({
      url: 'https://news.example.com/unsub?id=42',
      mailto: 'mailto:unsub@news.example.com?subject=unsubscribe',
      oneClick: true,
    });
  });

  it('handles array header values and case-insensitive one-click token', () => {
    const result = parseUnsubscribeHeaders({
      'list-unsubscribe': [
        '<mailto:leave@lists.example.org>',
        '<https://lists.example.org/unsubscribe/abc>',
      ],
      'list-unsubscribe-post': ['list-unsubscribe=one-click'],
    });

    expect(result).toEqual({
      url: 'https://lists.example.org/unsubscribe/abc',
      mailto: 'mailto:leave@lists.example.org',
      oneClick: true,
    });
  });

  it('sets oneClick to false when List-Unsubscribe-Post is missing or lacks One-Click', () => {
    expect(
      parseUnsubscribeHeaders({
        'List-Unsubscribe': '<https://example.com/unsub>',
      }),
    ).toEqual({
      url: 'https://example.com/unsub',
      mailto: null,
      oneClick: false,
    });

    expect(
      parseUnsubscribeHeaders({
        'List-Unsubscribe': '<https://example.com/unsub>',
        'List-Unsubscribe-Post': 'something-else',
      }),
    ).toEqual({
      url: 'https://example.com/unsub',
      mailto: null,
      oneClick: false,
    });
  });

  it('sets oneClick to false when only mailto is present even with List-Unsubscribe-Post', () => {
    const result = parseUnsubscribeHeaders({
      'List-Unsubscribe': '<mailto:unsub@example.com>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });

    expect(result).toEqual({
      url: null,
      mailto: 'mailto:unsub@example.com',
      oneClick: false,
    });
  });

  it('rejects http, javascript, data, file, and invalid schemes', () => {
    expect(
      parseUnsubscribeHeaders({
        'List-Unsubscribe':
          '<http://insecure.example.com/unsub>, <javascript:alert(1)>, <data:text/html,hi>, <file:///etc/passwd>, <mailto:>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      }),
    ).toBeNull();

    // Picks valid https while skipping unsafe http/javascript entries before it
    expect(
      parseUnsubscribeHeaders({
        'List-Unsubscribe':
          '<javascript:alert(1)>, <http://insecure.example.com/u>, <https://safe.example.com/u>',
      }),
    ).toEqual({
      url: 'https://safe.example.com/u',
      mailto: null,
      oneClick: false,
    });
  });
});

describe('executeUnsubscribe', () => {
  it('executes RFC 8058 one-click POST and succeeds on 2xx response', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 202 }));
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: 'https://news.example.com/unsub?token=abc',
        mailto: 'mailto:unsub@news.example.com',
        oneClick: true,
      },
      { fetchFn, openExternal },
    );

    expect(result).toEqual({
      ok: true,
      method: 'one-click',
      message: 'Unsubscribed via one-click',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchFn.mock.calls[0];
    expect(calledUrl).toBe('https://news.example.com/unsub?token=abc');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/x-www-form-urlencoded' });
    expect(init?.body).toBe('List-Unsubscribe=One-Click');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('falls back to openExternal when one-click POST returns non-2xx', async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Denied', { status: 405 }));
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: 'https://news.example.com/unsub',
        mailto: null,
        oneClick: true,
      },
      { fetchFn, openExternal },
    );

    expect(result).toEqual({
      ok: true,
      method: 'url',
      message: 'Opened unsubscribe page in browser',
    });
    expect(openExternal).toHaveBeenCalledWith('https://news.example.com/unsub');
  });

  it('falls back to openExternal when one-click POST throws a network error', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new Error('ECONNRESET'));
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: 'https://news.example.com/unsub',
        mailto: null,
        oneClick: true,
      },
      { fetchFn, openExternal },
    );

    expect(result).toEqual({
      ok: true,
      method: 'url',
      message: 'Opened unsubscribe page in browser',
    });
    expect(openExternal).toHaveBeenCalledWith('https://news.example.com/unsub');
  });

  it('opens URL directly when oneClick is false', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: 'https://example.com/preferences',
        mailto: 'mailto:unsub@example.com',
        oneClick: false,
      },
      { fetchFn, openExternal },
    );

    expect(result).toEqual({
      ok: true,
      method: 'url',
      message: 'Opened unsubscribe page in browser',
    });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith('https://example.com/preferences');
  });

  it('returns mailto result when only mailto is available', async () => {
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: null,
        mailto: 'mailto:unsub@example.com?subject=unsubscribe',
        oneClick: false,
      },
      { openExternal },
    );

    expect(result).toEqual({
      ok: true,
      method: 'mailto',
      message: 'mailto:unsub@example.com?subject=unsubscribe',
    });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('returns ok: false when no safe unsubscribe method is provided', async () => {
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();

    const result = await executeUnsubscribe(
      {
        url: 'javascript:alert(1)',
        mailto: null,
        oneClick: true,
      },
      { openExternal },
    );

    expect(result.ok).toBe(false);
    expect(result.method).toBe('none');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('prefers silent mailto unsubscribe over opening browser when oneClick is false and sendMailto is provided', async () => {
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();
    const sendMailto = vi.fn().mockResolvedValue(undefined);

    const result = await executeUnsubscribe(
      {
        url: 'https://shop.example.de/preferences',
        mailto: 'mailto:unsub@shop.example.de?subject=remove%20me&body=stop',
        oneClick: false,
      },
      { openExternal, sendMailto },
    );

    expect(result).toEqual({
      ok: true,
      method: 'mailto',
      message: 'Unsubscribe request sent',
    });
    expect(sendMailto).toHaveBeenCalledWith({
      to: 'unsub@shop.example.de',
      subject: 'remove me',
      body: 'stop',
    });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('falls back from failed one-click POST to silent mailto before opening browser', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('Error', { status: 500 }));
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();
    const sendMailto = vi.fn().mockResolvedValue(undefined);

    const result = await executeUnsubscribe(
      {
        url: 'https://news.example.com/unsub',
        mailto: 'mailto:unsub@news.example.com',
        oneClick: true,
      },
      { fetchFn, openExternal, sendMailto },
    );

    expect(result).toEqual({
      ok: true,
      method: 'mailto',
      message: 'Unsubscribe request sent',
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sendMailto).toHaveBeenCalledTimes(1);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('falls back to browser URL if silent mailto sending fails', async () => {
    const openExternal = vi.fn<(url: string) => Promise<void>>().mockResolvedValue();
    const sendMailto = vi.fn().mockRejectedValue(new Error('SMTP offline'));

    const result = await executeUnsubscribe(
      {
        url: 'https://shop.example.de/preferences',
        mailto: 'mailto:unsub@shop.example.de',
        oneClick: false,
      },
      { openExternal, sendMailto },
    );

    expect(result).toEqual({
      ok: true,
      method: 'url',
      message: 'Opened unsubscribe page in browser',
    });
    expect(openExternal).toHaveBeenCalledWith('https://shop.example.de/preferences');
  });
});
