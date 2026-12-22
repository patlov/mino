import { randomUUID } from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer';
import type { ReplyContext } from '../../shared/ipc.js';

export interface MimeAttachmentInput {
  filename: string;
  path?: string;
  content?: Buffer;
  contentType?: string;
}

export interface MimeBuildInput {
  from: { name: string; address: string };
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  inReplyTo?: string | null;
  references?: string[];
  attachments?: MimeAttachmentInput[];
  icalEvent?: { method: string; content: string };
  messageId?: string;
}

export interface ReplyParentMessage {
  fromAddr: string;
  fromName: string;
  replyTo?: string | null;
  to: Array<{ name: string; address: string }>;
  cc: Array<{ name: string; address: string }>;
  subject: string;
  date: number;
  rfcMessageId: string | null;
  references: string[];
  bodyText: string | null;
  bodyHtml: string | null;
}

export interface BuildReplyContextParams {
  mode: 'reply' | 'reply-all' | 'forward';
  accountId: string;
  selfEmail: string;
  threadId: number | null;
  parent: ReplyParentMessage;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHtml(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function textToSafeHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

function formatSender(name: string, address: string): string {
  const cleanName = name.trim();
  const cleanAddr = address.trim();
  if (cleanName && cleanAddr) {
    return `${cleanName} <${cleanAddr}>`;
  }
  return cleanAddr || cleanName;
}

function formatDate(timestamp: number): string {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? '' : d.toUTCString();
}

function prefixSubject(subject: string, prefix: 'Re: ' | 'Fwd: '): string {
  const trimmed = subject.trim();
  if (prefix === 'Re: ') {
    if (/^re:\s*/i.test(trimmed)) {
      return trimmed;
    }
    return trimmed ? `Re: ${trimmed}` : 'Re:';
  }
  if (/^(fwd|fw):\s*/i.test(trimmed)) {
    return trimmed;
  }
  return trimmed ? `Fwd: ${trimmed}` : 'Fwd:';
}

function dedupeAddresses(addresses: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const addr of addresses) {
    const trimmed = addr.trim();
    const key = trimmed.toLowerCase();
    if (key && !seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

export function generateMessageId(fromEmail: string): string {
  const trimmed = fromEmail.trim();
  const atIndex = trimmed.lastIndexOf('@');
  const rawDomain = atIndex >= 0 ? trimmed.slice(atIndex + 1).replace(/[>\s]/g, '') : '';
  const domain = rawDomain || 'localhost';
  return `<${randomUUID()}@${domain}>`;
}

export function buildReferencesChain(
  parentReferences: string[],
  parentMessageId?: string | null,
): string[] {
  const seen = new Set<string>();
  const chain: string[] = [];
  for (const ref of parentReferences) {
    const trimmed = ref.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      chain.push(trimmed);
    }
  }
  const parentId = parentMessageId?.trim();
  if (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    chain.push(parentId);
  }
  return chain;
}

export async function buildRfc2822Mime(
  input: MimeBuildInput,
): Promise<{ mime: Buffer; messageId: string }> {
  const messageId = input.messageId?.trim() || generateMessageId(input.from.address);
  const from = input.from.name.trim()
    ? { name: input.from.name.trim(), address: input.from.address.trim() }
    : input.from.address.trim();

  const textBody =
    input.bodyText.length > 0 ? input.bodyText : input.bodyHtml ? stripHtml(input.bodyHtml) : ' ';
  const htmlBody =
    input.bodyHtml.length > 0 ? input.bodyHtml : `<p>${textToSafeHtml(input.bodyText)}</p>`;

  const references =
    input.references && input.references.length > 0
      ? input.references.map((r) => r.trim()).filter(Boolean)
      : undefined;

  const attachments =
    input.attachments && input.attachments.length > 0
      ? input.attachments.map((att) => ({
          filename: att.filename,
          ...(att.path !== undefined ? { path: att.path } : {}),
          ...(att.content !== undefined ? { content: att.content } : {}),
          ...(att.contentType !== undefined ? { contentType: att.contentType } : {}),
        }))
      : undefined;

  const to = input.to.map((a) => a.trim()).filter(Boolean);
  const cc = input.cc?.map((a) => a.trim()).filter(Boolean);
  const bcc = input.bcc?.map((a) => a.trim()).filter(Boolean);

  const composer = new MailComposer({
    from,
    ...(to.length > 0 ? { to } : {}),
    ...(cc && cc.length > 0 ? { cc } : {}),
    ...(bcc && bcc.length > 0 ? { bcc } : {}),
    subject: input.subject,
    text: textBody,
    html: htmlBody,
    messageId,
    ...(input.inReplyTo?.trim() ? { inReplyTo: input.inReplyTo.trim() } : {}),
    ...(references && references.length > 0 ? { references } : {}),
    ...(attachments ? { attachments } : {}),
    ...(input.icalEvent
      ? {
          icalEvent: {
            method: input.icalEvent.method,
            content: input.icalEvent.content,
          },
        }
      : {}),
  });

  const compiled = composer.compile();
  compiled.keepBcc = true;
  const mime = await compiled.build();
  return { mime, messageId };
}

export function buildReplyContext(params: BuildReplyContextParams): ReplyContext {
  const { mode, accountId, selfEmail, threadId, parent } = params;
  const selfLower = selfEmail.trim().toLowerCase();
  const senderStr = formatSender(parent.fromName, parent.fromAddr);
  const dateStr = formatDate(parent.date);
  const plainBody =
    parent.bodyText !== null && parent.bodyText !== undefined
      ? parent.bodyText
      : parent.bodyHtml
        ? stripHtml(parent.bodyHtml)
        : '';

  if (mode === 'forward') {
    const quotedText = [
      '---------- Forwarded message ---------',
      `From: ${senderStr}`,
      `Date: ${dateStr}`,
      `Subject: ${parent.subject}`,
      '',
      plainBody,
    ].join('\n');

    const quotedHtml =
      `<p>---------- Forwarded message ---------<br>` +
      `From: ${escapeHtml(senderStr)}<br>` +
      `Date: ${escapeHtml(dateStr)}<br>` +
      `Subject: ${escapeHtml(parent.subject)}</p>` +
      `<blockquote>${textToSafeHtml(plainBody)}</blockquote>`;

    return {
      mode: 'forward',
      accountId,
      threadId: null,
      to: [],
      cc: [],
      subject: prefixSubject(parent.subject, 'Fwd: '),
      inReplyTo: null,
      references: [],
      quotedText,
      quotedHtml,
    };
  }

  const parentFromLower = parent.fromAddr.trim().toLowerCase();
  const replyToAddrs = parent.replyTo
    ? dedupeAddresses(
        parent.replyTo
          .split(',')
          .map((part) => {
            const match = part.match(/<([^>]+)>/);
            return (match ? match[1] : part)?.trim() ?? '';
          })
          .filter((a) => a.includes('@')),
      )
    : [];
  const to =
    replyToAddrs.length > 0 && parentFromLower !== selfLower
      ? replyToAddrs
      : parentFromLower === selfLower
        ? dedupeAddresses(parent.to.map((addr) => addr.address))
        : parent.fromAddr.trim()
          ? [parent.fromAddr.trim()]
          : [];

  let cc: string[] = [];
  if (mode === 'reply-all') {
    const excluded = new Set<string>([selfLower, ...to.map((addr) => addr.toLowerCase())]);
    const ccList: string[] = [];
    for (const recipient of [...parent.to, ...parent.cc]) {
      const normalized = recipient.address.trim().toLowerCase();
      if (normalized && !excluded.has(normalized)) {
        excluded.add(normalized);
        ccList.push(normalized);
      }
    }
    cc = ccList;
  }

  const quotedLines = plainBody
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join('\n');
  const quotedText = `On ${dateStr}, ${senderStr} wrote:\n${quotedLines}`;
  const quotedHtml = `<p>On ${escapeHtml(dateStr)}, ${escapeHtml(senderStr)} wrote:</p><blockquote>${textToSafeHtml(plainBody)}</blockquote>`;

  return {
    mode,
    accountId,
    threadId,
    to,
    cc,
    subject: prefixSubject(parent.subject, 'Re: '),
    inReplyTo: parent.rfcMessageId?.trim() || null,
    references: buildReferencesChain(parent.references, parent.rfcMessageId),
    quotedText,
    quotedHtml,
  };
}
