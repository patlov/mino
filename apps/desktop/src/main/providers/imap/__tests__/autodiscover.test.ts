import { describe, expect, it, vi } from 'vitest';
import { autodiscoverImap, parseIspdbXml } from '../autodiscover.js';

const GMAIL_ISPDB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="googlemail.com">
    <domain>gmail.com</domain>
    <incomingServer type="imap">
      <hostname>imap.gmail.com</hostname>
      <port>993</port>
      <socketType>SSL</socketType>
      <authentication>OAuth2</authentication>
    </incomingServer>
    <incomingServer type="pop3">
      <hostname>pop.gmail.com</hostname>
      <port>995</port>
      <socketType>SSL</socketType>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>smtp.gmail.com</hostname>
      <port>465</port>
      <socketType>SSL</socketType>
    </outgoingServer>
  </emailProvider>
</clientConfig>`;

const STARTTLS_ISPDB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="posteo.de">
    <incomingServer type="imap">
      <hostname>posteo.de</hostname>
      <port>143</port>
      <socketType>STARTTLS</socketType>
    </incomingServer>
    <outgoingServer type="smtp">
      <hostname>posteo.de</hostname>
      <port>587</port>
      <socketType>STARTTLS</socketType>
    </outgoingServer>
  </emailProvider>
</clientConfig>`;

describe('parseIspdbXml', () => {
  it('parses SSL IMAP and SMTP servers from ISPDB XML', () => {
    expect(parseIspdbXml(GMAIL_ISPDB_XML)).toEqual({
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      tlsMode: 'tls',
    });
  });

  it('maps STARTTLS socketType to starttls tlsMode', () => {
    expect(parseIspdbXml(STARTTLS_ISPDB_XML)).toEqual({
      imapHost: 'posteo.de',
      imapPort: 143,
      smtpHost: 'posteo.de',
      smtpPort: 587,
      tlsMode: 'starttls',
    });
  });

  it('returns null for malformed or incomplete XML', () => {
    expect(parseIspdbXml('')).toBeNull();
    expect(parseIspdbXml('<clientConfig></clientConfig>')).toBeNull();
    expect(
      parseIspdbXml(`
        <clientConfig>
          <emailProvider>
            <incomingServer type="pop3">
              <hostname>pop.example.com</hostname>
              <port>995</port>
              <socketType>SSL</socketType>
            </incomingServer>
          </emailProvider>
        </clientConfig>
      `),
    ).toBeNull();
  });
});

describe('autodiscoverImap', () => {
  it('returns Proton Bridge preset without calling fetch when protonBridge is true', async () => {
    const fetchMock = vi.fn();
    const result = await autodiscoverImap(
      'alice@proton.me',
      true,
      fetchMock as unknown as typeof fetch,
    );

    expect(result).toEqual({
      source: 'proton-bridge',
      imapHost: '127.0.0.1',
      imapPort: 1143,
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
      tlsMode: 'proton-bridge',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses Mozilla ISPDB response when available', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(GMAIL_ISPDB_XML, {
        status: 200,
        headers: { 'content-type': 'application/xml' },
      }),
    );

    const result = await autodiscoverImap(
      'Alice@Gmail.com',
      false,
      fetchMock as unknown as typeof fetch,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'https://autoconfig.thunderbird.net/v1.1/gmail.com',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result).toEqual({
      source: 'ispdb',
      imapHost: 'imap.gmail.com',
      imapPort: 993,
      smtpHost: 'smtp.gmail.com',
      smtpPort: 465,
      tlsMode: 'tls',
    });
  });

  it('falls back to hostname guess when ISPDB returns 404', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Not Found', { status: 404 }));

    const result = await autodiscoverImap(
      'bob@custom-domain.io',
      false,
      fetchMock as unknown as typeof fetch,
    );

    expect(result).toEqual({
      source: 'guess',
      imapHost: 'imap.custom-domain.io',
      imapPort: 993,
      smtpHost: 'smtp.custom-domain.io',
      smtpPort: 465,
      tlsMode: 'tls',
    });
  });

  it('falls back to hostname guess when fetch throws a network error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));

    const result = await autodiscoverImap(
      'carol@offline.example',
      false,
      fetchMock as unknown as typeof fetch,
    );

    expect(result).toEqual({
      source: 'guess',
      imapHost: 'imap.offline.example',
      imapPort: 993,
      smtpHost: 'smtp.offline.example',
      smtpPort: 465,
      tlsMode: 'tls',
    });
  });
});
