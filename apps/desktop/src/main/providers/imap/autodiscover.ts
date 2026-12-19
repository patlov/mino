import type { AutodiscoverResult, TlsMode } from '../../../shared/ipc.js';

const ISPDB_BASE_URL = 'https://autoconfig.thunderbird.net/v1.1/';
const ISPDB_TIMEOUT_MS = 4000;

interface ParsedServerBlock {
  hostname: string;
  port: number;
  socketType: string;
}

function extractTagText(block: string, tagName: string): string | null {
  const match = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`, 'i').exec(block);
  if (!match) {
    return null;
  }
  const value = match[1].trim();
  return value.length > 0 ? value : null;
}

function parseServerBlocks(
  xml: string,
  tagName: 'incomingServer' | 'outgoingServer',
  serverType: 'imap' | 'smtp',
): ParsedServerBlock[] {
  const results: ParsedServerBlock[] = [];
  const blockRegex = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)</${tagName}>`, 'gi');

  for (const match of xml.matchAll(blockRegex)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    const typeMatch = /\btype\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!typeMatch || typeMatch[1].trim().toLowerCase() !== serverType) {
      continue;
    }

    const hostname = extractTagText(body, 'hostname');
    const portText = extractTagText(body, 'port');
    const socketType = (extractTagText(body, 'socketType') ?? '').toUpperCase();

    if (!hostname || !portText) {
      continue;
    }

    const port = Number(portText);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      continue;
    }

    results.push({ hostname, port, socketType });
  }

  return results;
}

function mapSocketTypeToTlsMode(socketType: string): TlsMode | null {
  switch (socketType.toUpperCase()) {
    case 'SSL':
      return 'tls';
    case 'STARTTLS':
      return 'starttls';
    default:
      return null;
  }
}

export function parseIspdbXml(xml: string): Omit<AutodiscoverResult, 'source'> | null {
  if (!xml || typeof xml !== 'string') {
    return null;
  }

  const imapServers = parseServerBlocks(xml, 'incomingServer', 'imap');
  const smtpServers = parseServerBlocks(xml, 'outgoingServer', 'smtp');

  const imapServer = imapServers.find((s) => mapSocketTypeToTlsMode(s.socketType) !== null);
  const smtpServer =
    smtpServers.find((s) => mapSocketTypeToTlsMode(s.socketType) !== null) ?? smtpServers[0];

  if (!imapServer || !smtpServer) {
    return null;
  }

  const tlsMode = mapSocketTypeToTlsMode(imapServer.socketType);
  if (!tlsMode) {
    return null;
  }

  return {
    imapHost: imapServer.hostname,
    imapPort: imapServer.port,
    smtpHost: smtpServer.hostname,
    smtpPort: smtpServer.port,
    tlsMode,
  };
}

function extractDomain(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1 || atIndex === trimmed.length - 1) {
    throw new Error(`Invalid email address: "${email}"`);
  }
  const domain = trimmed.slice(atIndex + 1).toLowerCase();
  if (!domain || /\s/.test(domain)) {
    throw new Error(`Invalid email domain in address: "${email}"`);
  }
  return domain;
}

export async function autodiscoverImap(
  email: string,
  protonBridge = false,
  fetchImpl: typeof fetch = fetch,
): Promise<AutodiscoverResult> {
  if (protonBridge) {
    return {
      source: 'proton-bridge',
      imapHost: '127.0.0.1',
      imapPort: 1143,
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
      tlsMode: 'proton-bridge',
    };
  }

  const domain = extractDomain(email);
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, ISPDB_TIMEOUT_MS);

  try {
    const response = await fetchImpl(`${ISPDB_BASE_URL}${encodeURIComponent(domain)}`, {
      signal: controller.signal,
    });
    if (response.ok) {
      const xml = await response.text();
      const parsed = parseIspdbXml(xml);
      if (parsed) {
        return {
          source: 'ispdb',
          ...parsed,
        };
      }
    }
  } catch {
    // Fall back to standard hostname guesses if ISPDB lookup fails or times out.
  } finally {
    clearTimeout(timeout);
  }

  return {
    source: 'guess',
    imapHost: `imap.${domain}`,
    imapPort: 993,
    smtpHost: `smtp.${domain}`,
    smtpPort: 465,
    tlsMode: 'tls',
  };
}
