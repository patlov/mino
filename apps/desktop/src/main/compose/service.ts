import { randomUUID } from 'node:crypto';
import type { ComposeDraftInput, DraftRecord, ReplyContext } from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';
import {
  classifyAccountThreads,
  deleteDraftRow,
  getAccount,
  getDraftRow,
  getMessageForReply,
  getThreadRemoteId,
  incrementSenderRepliedCounts,
  insertSentMessage,
  listDrafts,
  updateDraftRemoteId,
  upsertLocalDraft,
} from '../db/queries.js';
import type { EmailAddress, MailProvider } from '../providers/types.js';
import { buildReplyContext, buildRfc2822Mime } from './mime.js';

export interface ComposeServiceDeps {
  db: MailDatabase;
  getProvider: (accountId: string) => MailProvider | null;
  ensureBodyLoaded?: (messageId: number) => Promise<void>;
  onThreadsChanged?: (accountId: string) => void;
}

function parseAddresses(raw: string): EmailAddress[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as EmailAddress[]) : [];
  } catch {
    return [];
  }
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

export class ComposeService {
  constructor(private readonly deps: ComposeServiceDeps) {}

  listDrafts(accountId?: string | null): DraftRecord[] {
    return listDrafts(this.deps.db, accountId);
  }

  async getReplyContext(
    messageId: number,
    mode: 'reply' | 'reply-all' | 'forward',
  ): Promise<ReplyContext | null> {
    if (this.deps.ensureBodyLoaded) {
      await this.deps.ensureBodyLoaded(messageId);
    }
    const row = getMessageForReply(this.deps.db, messageId);
    if (!row) {
      return null;
    }
    const account = getAccount(this.deps.db, row.account_id);
    if (!account) {
      return null;
    }

    let replyTo: string | null = null;
    try {
      const headers = JSON.parse(row.headers_json) as Record<string, string | string[]>;
      const rawReplyTo = headers['reply-to'];
      replyTo = Array.isArray(rawReplyTo) ? (rawReplyTo[0] ?? null) : (rawReplyTo ?? null);
    } catch {
      replyTo = null;
    }

    return buildReplyContext({
      mode,
      accountId: account.id,
      selfEmail: account.email,
      threadId: row.thread_id,
      parent: {
        fromAddr: row.from_addr,
        fromName: row.from_name,
        replyTo,
        to: parseAddresses(row.to_json),
        cc: parseAddresses(row.cc_json),
        subject: row.subject,
        date: row.date,
        rfcMessageId: row.rfc_message_id,
        references: parseStringArray(row.references_json),
        bodyText: row.body_text,
        bodyHtml: row.body_html,
      },
    });
  }

  async saveDraft(input: ComposeDraftInput): Promise<DraftRecord> {
    const account = getAccount(this.deps.db, input.accountId);
    if (!account) {
      throw new Error('Account not found');
    }

    const existingBefore = input.draftId ? getDraftRow(this.deps.db, input.draftId) : null;
    const localDraft = upsertLocalDraft(this.deps.db, input, `local-draft:${randomUUID()}`);

    const cleanTo = input.to.map((a) => a.trim()).filter(Boolean);
    const cleanCc = input.cc.map((a) => a.trim()).filter(Boolean);
    const cleanBcc = (input.bcc ?? []).map((a) => a.trim()).filter(Boolean);

    // Best-effort sync to provider so offline draft editing still succeeds locally.
    const provider = this.deps.getProvider(account.id);
    if (provider) {
      try {
        const { mime } = await buildRfc2822Mime({
          from: { name: account.displayName, address: account.email },
          to: cleanTo,
          cc: cleanCc,
          bcc: cleanBcc,
          subject: input.subject,
          bodyText: input.bodyText,
          bodyHtml: input.bodyHtml,
          inReplyTo: input.inReplyTo,
          references: input.references,
          attachments: (input.attachments ?? []).map((a) => ({
            filename: a.filename,
            path: a.path,
            contentType: a.mime,
          })),
        });

        await provider.connect();
        const existingProviderId =
          existingBefore?.providerDraftId ||
          (existingBefore && !existingBefore.remoteId.startsWith('local-draft:')
            ? existingBefore.remoteId
            : undefined);
        const remoteThreadId =
          account.kind === 'gmail' && input.threadId
            ? (getThreadRemoteId(this.deps.db, input.threadId) ?? undefined)
            : undefined;

        const saved = await provider.saveDraft(mime, existingProviderId, {
          threadId: remoteThreadId,
        });
        updateDraftRemoteId(
          this.deps.db,
          localDraft.id,
          saved.remoteId,
          saved.draftId ?? (account.kind === 'imap' ? saved.remoteId : null),
        );
        return (
          getDraftRow(this.deps.db, localDraft.id) ?? {
            ...localDraft,
            remoteId: saved.remoteId,
            providerDraftId: saved.draftId ?? null,
          }
        );
      } catch {
        // Keep local draft persisted even if provider is offline.
      }
    }

    return localDraft;
  }

  async deleteDraft(draftId: number): Promise<void> {
    const existing = getDraftRow(this.deps.db, draftId);
    deleteDraftRow(this.deps.db, draftId);
    if (existing) {
      const targetRemote =
        existing.providerDraftId ||
        (!existing.remoteId.startsWith('local-draft:') ? existing.remoteId : null);
      if (targetRemote) {
        const provider = this.deps.getProvider(existing.accountId);
        if (provider?.deleteDraft) {
          try {
            await provider.connect();
            await provider.deleteDraft(targetRemote);
          } catch {
            // Best-effort remote draft cleanup.
          }
        }
      }
    }
  }

  async sendMail(input: ComposeDraftInput): Promise<{ ok: true; remoteId: string }> {
    const account = getAccount(this.deps.db, input.accountId);
    if (!account) {
      throw new Error('Account not found');
    }
    const cleanTo = input.to.map((a) => a.trim()).filter(Boolean);
    const cleanCc = input.cc.map((a) => a.trim()).filter(Boolean);
    const cleanBcc = (input.bcc ?? []).map((a) => a.trim()).filter(Boolean);
    if (cleanTo.length + cleanCc.length + cleanBcc.length === 0) {
      throw new Error('At least one recipient is required');
    }

    const provider = this.deps.getProvider(account.id);
    if (!provider) {
      throw new Error('Mail provider is not available for this account');
    }

    const { mime, messageId } = await buildRfc2822Mime({
      from: { name: account.displayName, address: account.email },
      to: cleanTo,
      cc: cleanCc,
      bcc: cleanBcc,
      subject: input.subject,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      inReplyTo: input.inReplyTo,
      references: input.references,
      attachments: (input.attachments ?? []).map((a) => ({
        filename: a.filename,
        path: a.path,
        contentType: a.mime,
      })),
    });

    const remoteThreadId =
      account.kind === 'gmail' && input.threadId
        ? (getThreadRemoteId(this.deps.db, input.threadId) ?? undefined)
        : undefined;

    await provider.connect();
    const sent = await provider.send(mime, { threadId: remoteThreadId });

    if (input.draftId) {
      await this.deleteDraft(input.draftId);
    }

    insertSentMessage(this.deps.db, {
      accountId: account.id,
      remoteId: sent.remoteId || `sent:${randomUUID()}`,
      rfcMessageId: messageId,
      threadId: input.threadId ?? null,
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? [],
      fromAddr: account.email,
      fromName: account.displayName,
      to: cleanTo,
      cc: cleanCc,
      subject: input.subject,
      bodyText: input.bodyText,
      bodyHtml: input.bodyHtml,
      hasAttachments: (input.attachments?.length ?? 0) > 0,
    });

    // Replying promotes the recipient sender to personal for future and existing threads.
    incrementSenderRepliedCounts(
      this.deps.db,
      [...cleanTo, ...cleanCc, ...cleanBcc],
      account.email,
    );
    classifyAccountThreads(this.deps.db, account.id);
    this.deps.onThreadsChanged?.(account.id);

    return { ok: true, remoteId: sent.remoteId };
  }

  async sendCalendarRsvp(input: {
    accountId: string;
    to: string;
    subject: string;
    bodyText: string;
    icsReplyContent: string;
    inReplyTo?: string | null;
    references?: string[];
    threadId?: number | null;
  }): Promise<{ ok: true; remoteId: string }> {
    const account = getAccount(this.deps.db, input.accountId);
    if (!account) {
      throw new Error('Account not found');
    }
    const recipient = input.to.trim();
    if (!recipient) {
      throw new Error('Calendar organizer recipient is required');
    }
    const provider = this.deps.getProvider(account.id);
    if (!provider) {
      throw new Error('Mail provider is not available for this account');
    }

    const { mime } = await buildRfc2822Mime({
      from: { name: account.displayName, address: account.email },
      to: [recipient],
      subject: input.subject,
      bodyText: input.bodyText,
      bodyHtml: '',
      inReplyTo: input.inReplyTo,
      references: input.references,
      icalEvent: {
        method: 'REPLY',
        content: input.icsReplyContent,
      },
    });

    const remoteThreadId =
      account.kind === 'gmail' && input.threadId
        ? (getThreadRemoteId(this.deps.db, input.threadId) ?? undefined)
        : undefined;

    await provider.connect();
    const sent = await provider.send(mime, { threadId: remoteThreadId });
    return { ok: true, remoteId: sent.remoteId };
  }

  /**
   * Sends an automated List-Unsubscribe `mailto:` request in the background
   * without promoting the mailing list address into `sender_stats` / Personal.
   */
  async sendUnsubscribeEmail(input: {
    accountId: string;
    to: string;
    subject: string;
    bodyText: string;
  }): Promise<{ ok: true; remoteId: string }> {
    const account = getAccount(this.deps.db, input.accountId);
    if (!account) {
      throw new Error('Account not found');
    }
    const recipient = input.to.trim();
    if (!recipient) {
      throw new Error('Unsubscribe recipient is required');
    }
    const provider = this.deps.getProvider(account.id);
    if (!provider) {
      throw new Error('Mail provider is not available for this account');
    }

    const { mime } = await buildRfc2822Mime({
      from: { name: account.displayName, address: account.email },
      to: [recipient],
      subject: input.subject || 'Unsubscribe',
      bodyText: input.bodyText || 'Please unsubscribe me from this mailing list.',
      bodyHtml: '',
    });

    await provider.connect();
    const sent = await provider.send(mime);
    return { ok: true, remoteId: sent.remoteId };
  }
}
