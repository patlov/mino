import { simpleParser } from 'mailparser';
import { buildGmailSearchQuery } from '../../search/index.js';
import type {
  Change,
  EmailAddress,
  FolderInfo,
  FolderRole,
  MailProvider,
  OutboxOp,
  ParsedAttachment,
  ParsedBody,
  RawMessage,
  SyncState,
  Unsubscribe,
} from '../types.js';
import { type GoogleOAuthConfig, type OAuthTokens, refreshAccessToken } from './oauth.js';

export const GMAIL_METADATA_HEADERS = [
  'From',
  'Reply-To',
  'To',
  'Cc',
  'Subject',
  'Date',
  'Message-ID',
  'In-Reply-To',
  'References',
  'List-Unsubscribe',
  'List-Unsubscribe-Post',
  'List-Id',
  'Precedence',
  'Auto-Submitted',
  'Received',
  'X-Mailer',
  'Return-Path',
] as const;

const GMAIL_CATEGORIES = new Set([
  'CATEGORY_PROMOTIONS',
  'CATEGORY_UPDATES',
  'CATEGORY_SOCIAL',
  'CATEGORY_FORUMS',
]);

export interface GmailProviderConfig {
  email: string;
  oauth: GoogleOAuthConfig;
  tokens: OAuthTokens;
  onTokensUpdated?: (tokens: OAuthTokens) => void;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  focusedPollMs?: number;
  backgroundPollMs?: number;
  batchSize?: number;
}

interface GmailMessageHeader {
  name: string;
  value: string;
}

interface GmailPart {
  filename?: string;
  mimeType?: string;
  body?: { attachmentId?: string; size?: number };
  parts?: GmailPart[];
}

interface GmailMessageResource {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  sizeEstimate?: number;
  raw?: string;
  payload?: {
    headers?: GmailMessageHeader[];
    parts?: GmailPart[];
    filename?: string;
    body?: { attachmentId?: string; size?: number };
  };
}

interface GmailHistoryRecord {
  id: string;
  messagesAdded?: Array<{ message: { id: string; threadId: string; labelIds?: string[] } }>;
  messagesDeleted?: Array<{ message: { id: string } }>;
  labelsAdded?: Array<{
    message: { id: string; labelIds?: string[] };
    labelIds?: string[];
  }>;
  labelsRemoved?: Array<{
    message: { id: string; labelIds?: string[] };
    labelIds?: string[];
  }>;
}

class GmailHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GmailHttpError';
  }
}

function parseAddressHeader(raw: string | undefined): EmailAddress[] {
  if (!raw?.trim()) {
    return [];
  }
  const results: EmailAddress[] = [];
  // Split on commas outside double quotes.
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const ch of raw) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }

  for (const part of parts) {
    const angle = part.match(/^(.*?)<([^>]+)>$/);
    if (angle) {
      const name = angle[1]?.trim().replace(/^"|"$/g, '') ?? '';
      const address = angle[2]?.trim().toLowerCase() ?? '';
      if (address) {
        results.push({ name, address });
      }
    } else {
      const address = part.trim().toLowerCase();
      if (address.includes('@')) {
        results.push({ name: '', address });
      }
    }
  }
  return results;
}

function hasAttachmentParts(part?: GmailPart): boolean {
  if (!part) return false;
  if (part.filename && part.filename.length > 0 && part.body?.attachmentId) {
    return true;
  }
  return (part.parts ?? []).some((child) => hasAttachmentParts(child));
}

function decodeBase64Url(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

function encodeBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function mapGmailLabelRole(id: string): FolderRole {
  switch (id) {
    case 'INBOX':
      return 'inbox';
    case 'SENT':
      return 'sent';
    case 'DRAFT':
      return 'drafts';
    case 'TRASH':
      return 'trash';
    case 'SPAM':
      return 'spam';
    default:
      return 'other';
  }
}

export function mapGmailMessageToRaw(msg: GmailMessageResource): RawMessage {
  const headers: Record<string, string | string[]> = {};
  for (const h of msg.payload?.headers ?? []) {
    const key = h.name.toLowerCase();
    const existing = headers[key];
    if (existing === undefined) {
      headers[key] = h.value;
    } else if (Array.isArray(existing)) {
      existing.push(h.value);
    } else {
      headers[key] = [existing, h.value];
    }
  }

  const singleHeader = (name: string): string | undefined => {
    const v = headers[name];
    return Array.isArray(v) ? v[0] : v;
  };

  const labels = msg.labelIds ?? [];
  const labelSet = new Set(labels);
  const categories = labels.filter((l) => GMAIL_CATEGORIES.has(l));
  if (categories.length > 0) {
    headers['x-gmail-categories'] = categories;
  }

  const fromList = parseAddressHeader(singleHeader('from'));
  const toList = parseAddressHeader(singleHeader('to'));
  const ccList = parseAddressHeader(singleHeader('cc'));

  const refsRaw = singleHeader('references') ?? '';
  const references = refsRaw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const parsedDate = msg.internalDate
    ? Number(msg.internalDate)
    : Date.parse(singleHeader('date') ?? '') || Date.now();

  const isSpam = labelSet.has('SPAM');
  const isTrash = labelSet.has('TRASH');
  const inInbox = labelSet.has('INBOX') && !isSpam && !isTrash;
  const isSent = labelSet.has('SENT');
  const isDraft = labelSet.has('DRAFT');
  const folderRemoteId = isTrash
    ? 'TRASH'
    : isSpam
      ? 'SPAM'
      : inInbox
        ? 'INBOX'
        : isSent
          ? 'SENT'
          : isDraft
            ? 'DRAFT'
            : 'ARCHIVE';
  const folderRole: FolderRole = isTrash
    ? 'trash'
    : isSpam
      ? 'spam'
      : inInbox
        ? 'inbox'
        : isSent
          ? 'sent'
          : isDraft
            ? 'drafts'
            : 'archive';

  return {
    remoteId: msg.id,
    remoteThreadId: msg.threadId,
    folderRemoteId,
    folderRole,
    rfcMessageId: singleHeader('message-id')?.trim(),
    inReplyTo: singleHeader('in-reply-to')?.trim(),
    references,
    from: fromList[0] ?? { name: '', address: '' },
    to: toList,
    cc: ccList,
    subject: singleHeader('subject') ?? '(No subject)',
    snippet: msg.snippet ?? '',
    date: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
    size: msg.sizeEstimate ?? 0,
    flags: labels,
    hasAttachments: hasAttachmentParts(msg.payload),
    headers,
    isRead: !labelSet.has('UNREAD'),
    isStarred: labelSet.has('STARRED'),
    inInbox,
    isDraft,
    isSent,
    gmailCategories: categories,
  };
}

export class GmailProvider implements MailProvider {
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly focusedPollMs: number;
  private readonly backgroundPollMs: number;
  private readonly batchSize: number;
  private tokens: OAuthTokens;
  private focused = true;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private watchCallback: (() => void) | null = null;
  private lastSinceDays = 90;
  private refreshInFlight: Promise<string> | null = null;

  constructor(private readonly config: GmailProviderConfig) {
    this.apiBase = (config.apiBaseUrl ?? 'https://gmail.googleapis.com/gmail/v1/users/me').replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.focusedPollMs = config.focusedPollMs ?? 30_000;
    this.backgroundPollMs = config.backgroundPollMs ?? 120_000;
    this.batchSize = config.batchSize ?? 50;
    this.tokens = { ...config.tokens };
  }

  setFocused(focused: boolean): void {
    if (this.focused === focused) {
      return;
    }
    this.focused = focused;
    if (this.watchCallback) {
      this.rescheduleWatch();
    }
  }

  async connect(): Promise<void> {
    await this.getValidAccessToken();
  }

  async disconnect(): Promise<void> {
    if (this.watchTimer !== null) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    this.watchCallback = null;
  }

  async getProfile(): Promise<{ emailAddress: string; historyId: string }> {
    return this.requestJson<{ emailAddress: string; historyId: string }>('/profile');
  }

  async listFolders(): Promise<FolderInfo[]> {
    const res = await this.requestJson<{
      labels?: Array<{ id: string; name: string; type?: string }>;
    }>('/labels');

    const interesting = new Set(['INBOX', 'SENT', 'DRAFT', 'TRASH', 'SPAM']);
    const folders: FolderInfo[] = [];
    for (const label of res.labels ?? []) {
      if (interesting.has(label.id)) {
        folders.push({
          remoteId: label.id,
          name: label.name,
          role: mapGmailLabelRole(label.id),
        });
      }
    }
    if (!folders.some((f) => f.role === 'archive')) {
      folders.push({ remoteId: 'ARCHIVE', name: 'Archive', role: 'archive' });
    }
    return folders;
  }

  async initialSync(
    opts: { sinceDays: number },
    onBatch: (msgs: RawMessage[]) => void | Promise<void>,
  ): Promise<SyncState> {
    this.lastSinceDays = opts.sinceDays;
    const profile = await this.getProfile();
    const spamTrashDays = Math.min(opts.sinceDays, 30);
    const [primaryIds, attachmentIds, trashIds, spamIds] = await Promise.all([
      this.listMessageIds(`newer_than:${opts.sinceDays}d`),
      this.listMessageIds(`newer_than:${opts.sinceDays}d has:attachment`).catch(() => []),
      this.listMessageIds(`in:trash newer_than:${spamTrashDays}d`, {
        includeSpamTrash: true,
      }).catch(() => []),
      this.listMessageIds(`in:spam newer_than:${spamTrashDays}d`, {
        includeSpamTrash: true,
      }).catch(() => []),
    ]);
    const seen = new Set(primaryIds);
    const messageIds = [...primaryIds];
    for (const id of [...trashIds, ...spamIds]) {
      if (!seen.has(id)) {
        seen.add(id);
        messageIds.push(id);
      }
    }
    const attachmentSet = new Set(attachmentIds);

    for (let i = 0; i < messageIds.length; i += this.batchSize) {
      const chunk = messageIds.slice(i, i + this.batchSize);
      const fetched = await this.fetchMetadataBatch(chunk, attachmentSet);
      if (fetched.length > 0) {
        await onBatch(fetched);
      }
    }

    return { historyId: profile.historyId };
  }

  async incrementalSync(state: SyncState): Promise<{ changes: Change[]; state: SyncState }> {
    if (!state.historyId) {
      const all: RawMessage[] = [];
      const next = await this.initialSync({ sinceDays: this.lastSinceDays }, (batch) => {
        all.push(...batch);
      });
      return {
        changes: [{ type: 'folder_resync', folderRemoteId: '*', messages: all }],
        state: next,
      };
    }

    try {
      const records: GmailHistoryRecord[] = [];
      let pageToken: string | undefined;
      let latestHistoryId = state.historyId;

      do {
        const params = new URLSearchParams({
          startHistoryId: state.historyId,
          maxResults: '500',
        });
        if (pageToken) {
          params.set('pageToken', pageToken);
        }
        const page = await this.requestJson<{
          history?: GmailHistoryRecord[];
          nextPageToken?: string;
          historyId?: string;
        }>(`/history?${params.toString()}`);

        if (page.history) {
          records.push(...page.history);
        }
        if (page.historyId) {
          latestHistoryId = page.historyId;
        }
        pageToken = page.nextPageToken;
      } while (pageToken);

      const upsertIds = new Set<string>();
      const addedIds = new Set<string>();
      const deletedIds = new Set<string>();

      for (const rec of records) {
        for (const added of rec.messagesAdded ?? []) {
          deletedIds.delete(added.message.id);
          upsertIds.add(added.message.id);
          addedIds.add(added.message.id);
        }
        for (const mod of rec.labelsAdded ?? []) {
          if (!deletedIds.has(mod.message.id)) {
            upsertIds.add(mod.message.id);
          }
        }
        for (const mod of rec.labelsRemoved ?? []) {
          if (!deletedIds.has(mod.message.id)) {
            upsertIds.add(mod.message.id);
          }
        }
        for (const del of rec.messagesDeleted ?? []) {
          upsertIds.delete(del.message.id);
          addedIds.delete(del.message.id);
          deletedIds.add(del.message.id);
        }
      }

      const changes: Change[] = [];
      const idsToFetch = [...upsertIds];
      for (let i = 0; i < idsToFetch.length; i += this.batchSize) {
        const fetched = await this.fetchMetadataBatch(idsToFetch.slice(i, i + this.batchSize));
        for (const message of fetched) {
          changes.push({
            type: 'upsert',
            message,
            isNewArrival: addedIds.has(message.remoteId),
          });
        }
      }
      for (const remoteId of deletedIds) {
        changes.push({ type: 'delete', remoteId });
      }

      return {
        changes,
        state: { ...state, historyId: latestHistoryId },
      };
    } catch (err) {
      if (err instanceof GmailHttpError && err.status === 404) {
        // Expired historyId: fall back to a fresh metadata sync.
        const fresh: RawMessage[] = [];
        const nextState = await this.initialSync({ sinceDays: this.lastSinceDays }, (batch) => {
          fresh.push(...batch);
        });
        return {
          changes: [{ type: 'folder_resync', folderRemoteId: '*', messages: fresh }],
          state: nextState,
        };
      }
      throw err;
    }
  }

  watch(onChange: () => void): Unsubscribe {
    this.watchCallback = onChange;
    this.rescheduleWatch();
    return () => {
      if (this.watchTimer !== null) {
        clearTimeout(this.watchTimer);
        this.watchTimer = null;
      }
      this.watchCallback = null;
    };
  }

  async fetchBody(remoteId: string): Promise<ParsedBody> {
    const res = await this.requestJson<GmailMessageResource>(
      `/messages/${encodeURIComponent(remoteId)}?format=raw`,
    );
    if (!res.raw) {
      return { bodyText: '', bodyHtml: null, attachments: [], cidMap: {} };
    }
    const rawBuffer = decodeBase64Url(res.raw);
    const parsed = await simpleParser(rawBuffer, { keepCidLinks: true });

    const attachments: ParsedAttachment[] = [];
    const cidMap: Record<string, string> = {};

    (parsed.attachments ?? []).forEach((att, idx) => {
      const partId = `att-${idx}`;
      const mime = att.contentType || 'application/octet-stream';
      const contentId = att.cid ? att.cid.replace(/^<|>$/g, '') : null;
      attachments.push({
        filename: att.filename || `attachment-${idx + 1}`,
        mime,
        size: att.size ?? att.content.length,
        contentId,
        partId,
        content: att.content,
      });
      if (contentId) {
        cidMap[contentId] = `data:${mime};base64,${att.content.toString('base64')}`;
      }
    });

    const extraHeaders: Record<string, string> = {};
    for (const key of ['list-unsubscribe', 'list-unsubscribe-post'] as const) {
      const val = parsed.headers?.get(key);
      if (typeof val === 'string' && val.trim()) {
        extraHeaders[key] = val.trim();
      } else if (val && typeof val === 'object' && 'text' in val && typeof val.text === 'string') {
        const text = val.text.trim();
        if (text) extraHeaders[key] = text;
      }
    }

    return {
      bodyText: parsed.text ?? null,
      bodyHtml: typeof parsed.html === 'string' ? parsed.html : null,
      attachments,
      cidMap,
      ...(Object.keys(extraHeaders).length > 0 ? { extraHeaders } : {}),
    };
  }

  async fetchUnsubscribeHeaders(remoteId: string): Promise<Record<string, string | string[]>> {
    const res = await this.requestJson<GmailMessageResource>(
      `/messages/${encodeURIComponent(remoteId)}?format=metadata&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`,
    );
    const out: Record<string, string | string[]> = {};
    for (const h of res.payload?.headers ?? []) {
      const key = h.name.toLowerCase();
      if (key !== 'list-unsubscribe' && key !== 'list-unsubscribe-post') continue;
      const existing = out[key];
      if (!existing) {
        out[key] = h.value;
      } else if (Array.isArray(existing)) {
        existing.push(h.value);
      } else {
        out[key] = [existing, h.value];
      }
    }
    return out;
  }

  async fetchAttachment(remoteId: string, partId: string): Promise<Buffer> {
    const body = await this.fetchBody(remoteId);
    const found = body.attachments.find((a) => a.partId === partId);
    if (!found?.content) {
      throw new Error(`Attachment ${partId} not found on Gmail message ${remoteId}`);
    }
    return found.content;
  }

  async apply(op: OutboxOp): Promise<undefined> {
    if (op.type === 'delete_permanently') {
      if (op.remoteIds.length === 0) {
        return undefined;
      }
      const chunkSize = 500;
      for (let i = 0; i < op.remoteIds.length; i += chunkSize) {
        const chunk = op.remoteIds.slice(i, i + chunkSize);
        try {
          await this.requestJson('/messages/batchDelete', {
            method: 'POST',
            body: JSON.stringify({ ids: chunk }),
          });
        } catch (err) {
          if (err instanceof GmailHttpError && err.status === 404) {
            continue;
          }
          if (err instanceof GmailHttpError && (err.status === 403 || err.status === 400)) {
            for (const remoteId of chunk) {
              const encoded = encodeURIComponent(remoteId);
              try {
                await this.requestJson(`/messages/${encoded}`, { method: 'DELETE' });
              } catch (delErr) {
                if (delErr instanceof GmailHttpError && delErr.status === 403) {
                  // Insufficient scope (e.g. gmail.modify) does not allow permanent delete.
                  return undefined;
                }
                if (
                  delErr instanceof GmailHttpError &&
                  (delErr.status === 404 || delErr.status === 400)
                ) {
                  continue;
                }
                throw delErr;
              }
            }
            continue;
          }
          throw err;
        }
      }
      return undefined;
    }

    for (const remoteId of op.remoteIds) {
      const encoded = encodeURIComponent(remoteId);
      if (op.type === 'archive') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify({ removeLabelIds: ['INBOX'] }),
        });
      } else if (op.type === 'unarchive') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify({ addLabelIds: ['INBOX'] }),
        });
      } else if (op.type === 'star') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify(
            op.starred ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] },
          ),
        });
      } else if (op.type === 'read') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify(
            op.read ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] },
          ),
        });
      } else if (op.type === 'trash') {
        await this.requestJson(`/messages/${encoded}/trash`, { method: 'POST' });
      } else if (op.type === 'untrash') {
        await this.requestJson(`/messages/${encoded}/untrash`, { method: 'POST' });
        if (op.restoreInbox !== false) {
          await this.requestJson(`/messages/${encoded}/modify`, {
            method: 'POST',
            body: JSON.stringify({ addLabelIds: ['INBOX'] }),
          });
        }
      } else if (op.type === 'spam') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify({ addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] }),
        });
      } else if (op.type === 'unspam') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify({ removeLabelIds: ['SPAM'], addLabelIds: ['INBOX'] }),
        });
      } else if (op.type === 'move') {
        await this.requestJson(`/messages/${encoded}/modify`, {
          method: 'POST',
          body: JSON.stringify({ addLabelIds: [op.folderRemoteId], removeLabelIds: ['INBOX'] }),
        });
      }
    }
  }

  async send(mime: Buffer, opts?: { threadId?: string }): Promise<{ remoteId: string }> {
    const body: { raw: string; threadId?: string } = { raw: encodeBase64Url(mime) };
    if (opts?.threadId) {
      body.threadId = opts.threadId;
    }
    const res = await this.requestJson<{ id: string }>('/messages/send', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    return { remoteId: res.id };
  }

  async saveDraft(
    mime: Buffer,
    existingId?: string,
    opts?: { threadId?: string },
  ): Promise<{ remoteId: string; draftId?: string }> {
    const message: { raw: string; threadId?: string } = { raw: encodeBase64Url(mime) };
    if (opts?.threadId) {
      message.threadId = opts.threadId;
    }
    const payload = JSON.stringify({ message });
    if (existingId) {
      const res = await this.requestJson<{ id: string; message?: { id?: string } }>(
        `/drafts/${encodeURIComponent(existingId)}`,
        { method: 'PUT', body: payload },
      );
      return { remoteId: res.message?.id ?? res.id, draftId: res.id };
    }
    const res = await this.requestJson<{ id: string; message?: { id?: string } }>('/drafts', {
      method: 'POST',
      body: payload,
    });
    return { remoteId: res.message?.id ?? res.id, draftId: res.id };
  }

  async deleteDraft(draftId: string): Promise<void> {
    if (!draftId || draftId.startsWith('local-draft:')) {
      return;
    }
    try {
      await this.requestJson(`/drafts/${encodeURIComponent(draftId)}`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof GmailHttpError && err.status === 404) {
        return;
      }
      throw err;
    }
  }

  async searchRemote(query: string, opts?: { limit?: number }): Promise<RawMessage[]> {
    const gmailQuery = buildGmailSearchQuery(query);
    if (!gmailQuery) return [];
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
    const params = new URLSearchParams({
      q: gmailQuery,
      maxResults: String(limit),
    });
    const hasAttachmentFilter = /\bhas:attachment\b/i.test(gmailQuery);
    const [page, attPage] = await Promise.all([
      this.requestJson<{ messages?: Array<{ id: string }> }>(`/messages?${params.toString()}`),
      hasAttachmentFilter
        ? Promise.resolve(null)
        : this.requestJson<{ messages?: Array<{ id: string }> }>(
            `/messages?${new URLSearchParams({ q: `${gmailQuery} has:attachment`, maxResults: String(limit) }).toString()}`,
          ).catch(() => null),
    ]);
    const ids = (page.messages ?? []).map((m) => m.id).slice(0, limit);
    if (ids.length === 0) return [];
    const attachmentSet = hasAttachmentFilter
      ? new Set(ids)
      : new Set((attPage?.messages ?? []).map((m) => m.id));
    return this.fetchMetadataBatch(ids, attachmentSet);
  }

  private rescheduleWatch(): void {
    if (this.watchTimer !== null) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    if (!this.watchCallback) {
      return;
    }
    const intervalMs = this.focused ? this.focusedPollMs : this.backgroundPollMs;
    this.watchTimer = setTimeout(() => {
      this.watchCallback?.();
      this.rescheduleWatch();
    }, intervalMs);
  }

  private async listMessageIds(
    query: string,
    opts?: { includeSpamTrash?: boolean },
  ): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;

    do {
      const params = new URLSearchParams({ q: query, maxResults: '500' });
      if (opts?.includeSpamTrash) {
        params.set('includeSpamTrash', 'true');
      }
      if (pageToken) {
        params.set('pageToken', pageToken);
      }
      const page = await this.requestJson<{
        messages?: Array<{ id: string }>;
        nextPageToken?: string;
      }>(`/messages?${params.toString()}`);

      for (const item of page.messages ?? []) {
        ids.push(item.id);
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    return ids;
  }

  private async fetchMetadataBatch(
    ids: string[],
    attachmentIds?: Set<string>,
  ): Promise<RawMessage[]> {
    const headerParams = GMAIL_METADATA_HEADERS.map(
      (h) => `metadataHeaders=${encodeURIComponent(h)}`,
    ).join('&');

    // Fetch up to 10 concurrently within each 50-message batch to keep Gmail rate limits happy.
    const results: RawMessage[] = [];
    const concurrency = 10;
    for (let i = 0; i < ids.length; i += concurrency) {
      const slice = ids.slice(i, i + concurrency);
      const settled = await Promise.all(
        slice.map(async (id) => {
          try {
            const msg = await this.requestJson<GmailMessageResource>(
              `/messages/${encodeURIComponent(id)}?format=metadata&${headerParams}`,
            );
            const mapped = mapGmailMessageToRaw(msg);
            if (attachmentIds?.has(id)) {
              mapped.hasAttachments = true;
            }
            return mapped;
          } catch (err) {
            if (err instanceof GmailHttpError && err.status === 404) {
              return null;
            }
            throw err;
          }
        }),
      );
      for (const item of settled) {
        if (item) {
          results.push(item);
        }
      }
    }
    return results;
  }

  private async getValidAccessToken(forceRefreshForToken?: string): Promise<string> {
    if (!forceRefreshForToken && Date.now() < this.tokens.expiresAt - 60_000) {
      return this.tokens.accessToken;
    }
    if (forceRefreshForToken && this.tokens.accessToken !== forceRefreshForToken) {
      return this.tokens.accessToken;
    }
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }

    this.refreshInFlight = (async () => {
      const refreshed = await refreshAccessToken(
        this.config.oauth,
        this.tokens.refreshToken,
        this.fetchImpl,
      );
      this.tokens = {
        ...this.tokens,
        accessToken: refreshed.accessToken,
        expiresAt: refreshed.expiresAt,
      };
      this.config.onTokensUpdated?.(this.tokens);
      return this.tokens.accessToken;
    })().finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const makeRequest = async (token: string) =>
      this.fetchImpl(`${this.apiBase}${path}`, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...(init.headers ?? {}),
        },
      });

    let token = await this.getValidAccessToken();
    let res = await makeRequest(token);

    if (res.status === 401) {
      token = await this.getValidAccessToken(token);
      res = await makeRequest(token);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new GmailHttpError(res.status, `Gmail API ${path} failed (${res.status}): ${errText}`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    const text = await res.text();
    if (!text) {
      return undefined as T;
    }
    return JSON.parse(text) as T;
  }
}
