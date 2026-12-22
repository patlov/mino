import { randomBytes } from 'node:crypto';
import { type AddressObject, simpleParser } from 'mailparser';
import type {
  ApplyResult,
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
import {
  type MicrosoftOAuthConfig,
  type MicrosoftOAuthTokens,
  refreshMicrosoftAccessToken,
} from './oauth.js';

export const GRAPH_MESSAGE_SELECT = [
  'id',
  'conversationId',
  'internetMessageId',
  'internetMessageHeaders',
  'from',
  'toRecipients',
  'ccRecipients',
  'subject',
  'bodyPreview',
  'receivedDateTime',
  'isRead',
  'flag',
  'hasAttachments',
  'isDraft',
  'parentFolderId',
].join(',');

export interface MicrosoftProviderConfig {
  clientId: string;
  clientSecret?: string;
  tenantId?: string;
  tokens: MicrosoftOAuthTokens;
  onTokensUpdated?: (tokens: MicrosoftOAuthTokens) => void;
  fetchImpl?: typeof fetch;
  graphBaseUrl?: string;
  tokenUrl?: string;
  pollIntervalMs?: number;
}

export interface GraphEmailAddress {
  name?: string | null;
  address?: string | null;
}

export interface GraphRecipient {
  emailAddress?: GraphEmailAddress | null;
}

export interface GraphInternetMessageHeader {
  name: string;
  value: string;
}

export interface GraphMessageResource {
  id: string;
  conversationId?: string;
  internetMessageId?: string;
  internetMessageHeaders?: GraphInternetMessageHeader[];
  from?: GraphRecipient | null;
  toRecipients?: GraphRecipient[];
  ccRecipients?: GraphRecipient[];
  subject?: string | null;
  bodyPreview?: string | null;
  receivedDateTime?: string;
  sentDateTime?: string;
  isRead?: boolean;
  flag?: { flagStatus?: 'notFlagged' | 'complete' | 'flagged' | string } | null;
  hasAttachments?: boolean;
  isDraft?: boolean;
  parentFolderId?: string;
  body?: { contentType?: string; content?: string } | null;
  '@removed'?: { reason?: string };
}

interface GraphMailFolder {
  id: string;
  displayName?: string;
  wellKnownName?: string;
}

interface GraphCollectionResponse<T> {
  value?: T[];
  '@odata.nextLink'?: string;
  '@odata.deltaLink'?: string;
}

interface GraphAttachment {
  '@odata.type'?: string;
  id: string;
  name?: string;
  contentType?: string;
  size?: number;
  isInline?: boolean;
  contentId?: string | null;
  contentBytes?: string;
}

class MicrosoftGraphError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'MicrosoftGraphError';
  }
}

export function mapMicrosoftFolderRole(nameOrId?: string | null): FolderRole {
  if (!nameOrId) {
    return 'other';
  }
  const normalized = nameOrId.trim().toLowerCase();
  switch (normalized) {
    case 'inbox':
    case 'posteingang':
      return 'inbox';
    case 'sent items':
    case 'sentitems':
    case 'sent':
    case 'gesendete elemente':
    case 'gesendet':
      return 'sent';
    case 'drafts':
    case 'entwürfe':
    case 'entwurfe':
      return 'drafts';
    case 'archive':
    case 'archiv':
      return 'archive';
    case 'deleted items':
    case 'deleteditems':
    case 'trash':
    case 'gelöschte elemente':
    case 'geloschte elemente':
    case 'papierkorb':
      return 'trash';
    case 'junk email':
    case 'junkemail':
    case 'junk':
    case 'spam':
    case 'junk-e-mail':
      return 'spam';
    default:
      return 'other';
  }
}

function mapGraphRecipient(recipient?: GraphRecipient | null): EmailAddress | null {
  const address = recipient?.emailAddress?.address?.trim().toLowerCase() ?? '';
  if (!address) {
    return null;
  }
  const name = recipient?.emailAddress?.name?.trim() ?? '';
  return { name, address };
}

function mapGraphRecipients(recipients?: GraphRecipient[]): EmailAddress[] {
  const results: EmailAddress[] = [];
  for (const r of recipients ?? []) {
    const mapped = mapGraphRecipient(r);
    if (mapped) {
      results.push(mapped);
    }
  }
  return results;
}

function htmlToPlainText(html: string): string {
  const text = html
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
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

function extractParsedAddresses(
  field: AddressObject | AddressObject[] | undefined,
): Array<{ emailAddress: { name?: string; address: string } }> {
  if (!field) {
    return [];
  }
  const list = Array.isArray(field) ? field : [field];
  const results: Array<{ emailAddress: { name?: string; address: string } }> = [];
  for (const entry of list) {
    for (const addr of entry.value ?? []) {
      if (addr.address) {
        results.push({
          emailAddress: {
            ...(addr.name ? { name: addr.name } : {}),
            address: addr.address,
          },
        });
      }
    }
  }
  return results;
}

export function mapGraphMessageToRaw(
  msg: GraphMessageResource,
  folderRoleOrOpts?:
    | FolderRole
    | { folderRole?: FolderRole; folderRolesById?: ReadonlyMap<string, FolderRole> },
): RawMessage {
  const opts =
    typeof folderRoleOrOpts === 'string'
      ? { folderRole: folderRoleOrOpts }
      : (folderRoleOrOpts ?? {});

  const headers: Record<string, string | string[]> = {};
  for (const h of msg.internetMessageHeaders ?? []) {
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

  const refsRaw = singleHeader('references') ?? '';
  const references = refsRaw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const mappedFromId = msg.parentFolderId
    ? opts.folderRolesById?.get(msg.parentFolderId)
    : undefined;
  const wellKnownRole = mapMicrosoftFolderRole(msg.parentFolderId);

  let folderRole: FolderRole;
  if (mappedFromId) {
    folderRole = mappedFromId;
  } else if (wellKnownRole !== 'other') {
    folderRole = wellKnownRole;
  } else if (opts.folderRole) {
    folderRole = opts.folderRole;
  } else if (msg.isDraft) {
    folderRole = 'drafts';
  } else {
    folderRole = 'inbox';
  }

  const isDraft = Boolean(msg.isDraft) || folderRole === 'drafts';
  const isSent = folderRole === 'sent';
  const inInbox = folderRole === 'inbox' && !isDraft;
  const isRead = Boolean(msg.isRead);
  const isStarred = msg.flag?.flagStatus === 'flagged';

  const flags: string[] = [];
  if (isRead) flags.push('\\Seen');
  if (isStarred) flags.push('\\Flagged');
  if (isDraft) flags.push('\\Draft');

  const parsedDate = Date.parse(msg.receivedDateTime ?? msg.sentDateTime ?? '');
  const date = Number.isFinite(parsedDate) ? parsedDate : Date.now();

  const folderRemoteId =
    msg.parentFolderId ||
    (folderRole === 'sent'
      ? 'sentitems'
      : folderRole === 'drafts'
        ? 'drafts'
        : folderRole === 'trash'
          ? 'deleteditems'
          : folderRole === 'archive'
            ? 'archive'
            : folderRole === 'spam'
              ? 'junkemail'
              : 'inbox');

  const from = mapGraphRecipient(msg.from) ?? { name: '', address: '' };

  return {
    remoteId: msg.id,
    remoteThreadId: msg.conversationId,
    folderRemoteId,
    folderRole,
    rfcMessageId: msg.internetMessageId?.trim() || singleHeader('message-id')?.trim(),
    inReplyTo: singleHeader('in-reply-to')?.trim(),
    references,
    from,
    to: mapGraphRecipients(msg.toRecipients),
    cc: mapGraphRecipients(msg.ccRecipients),
    subject: msg.subject && msg.subject.length > 0 ? msg.subject : '(No subject)',
    snippet: msg.bodyPreview ?? '',
    date,
    size: 0,
    flags,
    hasAttachments: Boolean(msg.hasAttachments),
    headers,
    isRead,
    isStarred,
    inInbox,
    isDraft,
    isSent,
  };
}

export class MicrosoftProvider implements MailProvider {
  private readonly graphBase: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly oauthConfig: MicrosoftOAuthConfig;
  private tokens: MicrosoftOAuthTokens;
  private watchTimer: ReturnType<typeof setTimeout> | null = null;
  private watchCallback: (() => void) | null = null;
  private lastSinceDays = 90;
  private refreshInFlight: Promise<string> | null = null;
  private readonly folderRolesById = new Map<string, FolderRole>();

  constructor(private readonly config: MicrosoftProviderConfig) {
    this.graphBase = (config.graphBaseUrl ?? 'https://graph.microsoft.com/v1.0').replace(
      /\/+$/,
      '',
    );
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.pollIntervalMs = config.pollIntervalMs ?? 30_000;
    this.oauthConfig = {
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      tenantId: config.tenantId,
      tokenUrl: config.tokenUrl,
    };
    this.tokens = { ...config.tokens };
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

  async getProfile(): Promise<{ email: string; displayName: string }> {
    const res = await this.requestJson<{
      mail?: string | null;
      userPrincipalName?: string | null;
      displayName?: string | null;
    }>('/me?$select=mail,userPrincipalName,displayName');

    const email = (res.mail || res.userPrincipalName || '').trim();
    const displayName = (res.displayName ?? '').trim();
    return { email, displayName };
  }

  async listFolders(): Promise<FolderInfo[]> {
    const folders: FolderInfo[] = [];
    let nextUrl: string | undefined = '/me/mailFolders?$top=50';

    while (nextUrl) {
      const page: GraphCollectionResponse<GraphMailFolder> =
        await this.requestJson<GraphCollectionResponse<GraphMailFolder>>(nextUrl);
      for (const folder of page.value ?? []) {
        const byDisplayName = mapMicrosoftFolderRole(folder.displayName);
        const byWellKnown = mapMicrosoftFolderRole(folder.wellKnownName);
        const byId = mapMicrosoftFolderRole(folder.id);
        const role =
          byDisplayName !== 'other' ? byDisplayName : byWellKnown !== 'other' ? byWellKnown : byId;

        this.folderRolesById.set(folder.id, role);
        folders.push({
          remoteId: folder.id,
          name: folder.displayName || folder.id,
          role,
        });
      }
      nextUrl = page['@odata.nextLink'];
    }

    return folders;
  }

  async initialSync(
    opts: { sinceDays: number },
    onBatch: (msgs: RawMessage[]) => void | Promise<void>,
  ): Promise<SyncState> {
    this.lastSinceDays = opts.sinceDays;
    const sinceIso = new Date(Date.now() - opts.sinceDays * 86_400_000).toISOString();

    let deltaLink: string | undefined;
    let nextUrl: string | undefined =
      `/me/mailFolders/inbox/messages/delta?$select=${encodeURIComponent(GRAPH_MESSAGE_SELECT)}&$filter=${encodeURIComponent(`receivedDateTime ge ${sinceIso}`)}&$top=50`;

    while (nextUrl) {
      const page: GraphCollectionResponse<GraphMessageResource> =
        await this.requestJson<GraphCollectionResponse<GraphMessageResource>>(nextUrl);
      const batch: RawMessage[] = [];
      for (const item of page.value ?? []) {
        if (item['@removed']) {
          continue;
        }
        batch.push(
          mapGraphMessageToRaw(item, {
            folderRole: 'inbox',
            folderRolesById: this.folderRolesById,
          }),
        );
      }
      if (batch.length > 0) {
        await onBatch(batch);
      }
      if (page['@odata.deltaLink']) {
        deltaLink = page['@odata.deltaLink'];
      }
      nextUrl = page['@odata.nextLink'];
    }

    // Fetch recent Sent Items so sent messages appear in threads and Sent view.
    let sentNextUrl: string | undefined =
      `/me/mailFolders/sentitems/messages?$select=${encodeURIComponent(GRAPH_MESSAGE_SELECT)}&$filter=${encodeURIComponent(`receivedDateTime ge ${sinceIso}`)}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$top=50`;

    try {
      while (sentNextUrl) {
        const sentPage: GraphCollectionResponse<GraphMessageResource> =
          await this.requestJson<GraphCollectionResponse<GraphMessageResource>>(sentNextUrl);
        const sentBatch = (sentPage.value ?? []).map((item) =>
          mapGraphMessageToRaw(item, {
            folderRole: 'sent',
            folderRolesById: this.folderRolesById,
          }),
        );
        if (sentBatch.length > 0) {
          await onBatch(sentBatch);
        }
        sentNextUrl = sentPage['@odata.nextLink'];
      }
    } catch (err) {
      if (!(err instanceof MicrosoftGraphError && err.status === 404)) {
        throw err;
      }
    }

    // Fetch recent Junk Email (spam) and Deleted Items (trash) capped to at most 30 days.
    const recentSinceIso = new Date(
      Date.now() - Math.min(opts.sinceDays, 30) * 86_400_000,
    ).toISOString();
    const extraFolders: Array<{ wellKnownName: string; role: FolderRole }> = [
      { wellKnownName: 'junkemail', role: 'spam' },
      { wellKnownName: 'deleteditems', role: 'trash' },
    ];

    for (const extra of extraFolders) {
      let folderNextUrl: string | undefined =
        `/me/mailFolders/${extra.wellKnownName}/messages?$select=${encodeURIComponent(GRAPH_MESSAGE_SELECT)}&$filter=${encodeURIComponent(`receivedDateTime ge ${recentSinceIso}`)}&$orderby=${encodeURIComponent('receivedDateTime desc')}&$top=50`;
      try {
        while (folderNextUrl) {
          const folderPage: GraphCollectionResponse<GraphMessageResource> =
            await this.requestJson<GraphCollectionResponse<GraphMessageResource>>(folderNextUrl);
          const folderBatch = (folderPage.value ?? []).map((item) => {
            const mapped = mapGraphMessageToRaw(item, {
              folderRole: extra.role,
              folderRolesById: this.folderRolesById,
            });
            return { ...mapped, folderRole: extra.role, inInbox: false };
          });
          if (folderBatch.length > 0) {
            await onBatch(folderBatch);
          }
          folderNextUrl = folderPage['@odata.nextLink'];
        }
      } catch {
        // Missing or inaccessible junk/trash folders should never fail sync.
      }
    }

    return deltaLink ? { deltaLink } : {};
  }

  async incrementalSync(state: SyncState): Promise<{ changes: Change[]; state: SyncState }> {
    if (!state.deltaLink) {
      const all: RawMessage[] = [];
      const nextState = await this.initialSync({ sinceDays: this.lastSinceDays }, (batch) => {
        all.push(...batch);
      });
      return {
        changes: [{ type: 'folder_resync', folderRemoteId: '*', messages: all }],
        state: nextState,
      };
    }

    try {
      const changes: Change[] = [];
      let nextUrl: string | undefined = state.deltaLink;
      let latestDeltaLink = state.deltaLink;

      while (nextUrl) {
        const page: GraphCollectionResponse<GraphMessageResource> =
          await this.requestJson<GraphCollectionResponse<GraphMessageResource>>(nextUrl);
        for (const item of page.value ?? []) {
          if (item['@removed']) {
            changes.push({ type: 'delete', remoteId: item.id });
          } else {
            const message = mapGraphMessageToRaw(item, {
              folderRole: 'inbox',
              folderRolesById: this.folderRolesById,
            });
            changes.push({
              type: 'upsert',
              message,
              isNewArrival: !item.isDraft,
            });
          }
        }
        if (page['@odata.deltaLink']) {
          latestDeltaLink = page['@odata.deltaLink'];
        }
        nextUrl = page['@odata.nextLink'];
      }

      return {
        changes,
        state: { ...state, deltaLink: latestDeltaLink },
      };
    } catch (err) {
      if (err instanceof MicrosoftGraphError && err.status === 410) {
        // Expired delta token: cleanly fall back to resyncing recent messages.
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
    const encodedId = encodeURIComponent(remoteId);
    const res = await this.requestJson<{
      body?: { contentType?: string; content?: string } | null;
      hasAttachments?: boolean;
    }>(`/me/messages/${encodedId}?$select=body,hasAttachments`, {
      headers: {
        Prefer: 'outlook.body-content-type="html"',
      },
    });

    const contentType = res.body?.contentType?.toLowerCase() ?? '';
    const rawContent = res.body?.content ?? null;

    let bodyHtml: string | null = null;
    let bodyText: string | null = null;
    if (contentType === 'html') {
      bodyHtml = rawContent;
      bodyText = rawContent ? htmlToPlainText(rawContent) : null;
    } else {
      bodyText = rawContent;
      bodyHtml = null;
    }

    const attachments: ParsedAttachment[] = [];
    const cidMap: Record<string, string> = {};

    if (res.hasAttachments) {
      let attNextUrl: string | undefined = `/me/messages/${encodedId}/attachments`;
      let idx = 0;

      while (attNextUrl) {
        const page: GraphCollectionResponse<GraphAttachment> =
          await this.requestJson<GraphCollectionResponse<GraphAttachment>>(attNextUrl);
        for (const att of page.value ?? []) {
          const isFileAttachment =
            !att['@odata.type'] ||
            att['@odata.type'] === '#microsoft.graph.fileAttachment' ||
            att.contentBytes !== undefined;
          if (!isFileAttachment) {
            continue;
          }
          const mime = att.contentType || 'application/octet-stream';
          const contentId = att.contentId ? att.contentId.replace(/^<|>$/g, '') : null;
          const content = att.contentBytes ? Buffer.from(att.contentBytes, 'base64') : undefined;

          attachments.push({
            filename: att.name || `attachment-${idx + 1}`,
            mime,
            size: att.size ?? content?.length ?? 0,
            contentId,
            partId: att.id,
            ...(content ? { content } : {}),
          });

          if (contentId && att.contentBytes) {
            cidMap[contentId] = `data:${mime};base64,${att.contentBytes}`;
          }
          idx += 1;
        }
        attNextUrl = page['@odata.nextLink'];
      }
    }

    return {
      bodyText,
      bodyHtml,
      attachments,
      cidMap,
    };
  }

  async fetchAttachment(remoteId: string, partId: string): Promise<Buffer> {
    const res = await this.requestJson<GraphAttachment>(
      `/me/messages/${encodeURIComponent(remoteId)}/attachments/${encodeURIComponent(partId)}`,
    );
    if (!res.contentBytes) {
      throw new Error(`Attachment ${partId} on Microsoft message ${remoteId} has no contentBytes`);
    }
    return Buffer.from(res.contentBytes, 'base64');
  }

  async apply(op: OutboxOp): Promise<ApplyResult | undefined> {
    const remoteIdMap: Record<string, string> = {};

    const moveMessage = async (remoteId: string, destinationId: string): Promise<void> => {
      const moved = await this.requestJson<{ id?: string }>(
        `/me/messages/${encodeURIComponent(remoteId)}/move`,
        {
          method: 'POST',
          body: JSON.stringify({ destinationId }),
        },
      );
      if (moved?.id && moved.id !== remoteId) {
        remoteIdMap[remoteId] = moved.id;
      }
    };

    for (const remoteId of op.remoteIds) {
      const encoded = encodeURIComponent(remoteId);
      if (op.type === 'read') {
        await this.requestJson(`/me/messages/${encoded}`, {
          method: 'PATCH',
          body: JSON.stringify({ isRead: op.read }),
        });
      } else if (op.type === 'star') {
        await this.requestJson(`/me/messages/${encoded}`, {
          method: 'PATCH',
          body: JSON.stringify({
            flag: { flagStatus: op.starred ? 'flagged' : 'notFlagged' },
          }),
        });
      } else if (op.type === 'archive') {
        await moveMessage(remoteId, 'archive');
      } else if (op.type === 'unarchive') {
        await moveMessage(remoteId, 'inbox');
      } else if (op.type === 'trash') {
        await moveMessage(remoteId, 'deleteditems');
      } else if (op.type === 'untrash') {
        await moveMessage(remoteId, op.restoreInbox ? 'inbox' : 'archive');
      } else if (op.type === 'spam') {
        await moveMessage(remoteId, 'junkemail');
      } else if (op.type === 'unspam') {
        await moveMessage(remoteId, 'inbox');
      } else if (op.type === 'move') {
        await moveMessage(remoteId, op.folderRemoteId);
      } else if (op.type === 'delete_permanently') {
        try {
          await this.requestJson(`/me/messages/${encoded}`, {
            method: 'DELETE',
          });
        } catch (err) {
          if (!(err instanceof MicrosoftGraphError && err.status === 404)) {
            throw err;
          }
        }
      }
    }

    return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
  }

  async send(mime: Buffer, _opts?: { threadId?: string }): Promise<{ remoteId: string }> {
    const res = await this.requestRaw('/me/sendMail', {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
      },
      body: mime.toString('base64'),
    });

    const text = await res.text().catch(() => '');
    if (text) {
      try {
        const parsed = JSON.parse(text) as { id?: string };
        if (parsed.id) {
          return { remoteId: parsed.id };
        }
      } catch {
        // sendMail normally returns 202 Accepted with an empty body.
      }
    }

    const messageIdMatch = mime.toString('utf8').match(/^Message-ID:\s*(.+)$/im);
    const fallbackId =
      messageIdMatch?.[1]?.trim() || `ms-sent-${Date.now()}-${randomBytes(4).toString('hex')}`;
    return { remoteId: fallbackId };
  }

  async saveDraft(
    mime: Buffer,
    existingId?: string,
    _opts?: { threadId?: string },
  ): Promise<{ remoteId: string; draftId?: string }> {
    const parsed = await simpleParser(mime);
    const body =
      typeof parsed.html === 'string'
        ? { contentType: 'HTML', content: parsed.html }
        : { contentType: 'Text', content: parsed.text ?? '' };

    const draftPayload: Record<string, unknown> = {
      subject: parsed.subject ?? '',
      body,
      toRecipients: extractParsedAddresses(parsed.to),
      ccRecipients: extractParsedAddresses(parsed.cc),
      bccRecipients: extractParsedAddresses(parsed.bcc),
    };

    if (existingId && !existingId.startsWith('local-draft:')) {
      const res = await this.requestJson<{ id?: string }>(
        `/me/messages/${encodeURIComponent(existingId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(draftPayload),
        },
      );
      const id = res?.id ?? existingId;
      return { remoteId: id, draftId: id };
    }

    if (parsed.attachments && parsed.attachments.length > 0) {
      draftPayload.attachments = parsed.attachments.map((att, idx) => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: att.filename || `attachment-${idx + 1}`,
        contentType: att.contentType || 'application/octet-stream',
        contentBytes: att.content.toString('base64'),
        isInline: att.contentDisposition === 'inline',
        ...(att.cid ? { contentId: att.cid.replace(/^<|>$/g, '') } : {}),
      }));
    }

    const res = await this.requestJson<{ id: string }>('/me/messages', {
      method: 'POST',
      body: JSON.stringify(draftPayload),
    });
    return { remoteId: res.id, draftId: res.id };
  }

  async deleteDraft(remoteId: string): Promise<void> {
    if (!remoteId || remoteId.startsWith('local-draft:')) {
      return;
    }
    try {
      await this.requestJson(`/me/messages/${encodeURIComponent(remoteId)}`, {
        method: 'DELETE',
      });
    } catch (err) {
      if (err instanceof MicrosoftGraphError && err.status === 404) {
        return;
      }
      throw err;
    }
  }

  async searchRemote(query: string, opts?: { limit?: number }): Promise<RawMessage[]> {
    const trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const path = `/me/messages?$search=${encodeURIComponent(`"${escaped}"`)}&$top=${limit}&$select=${encodeURIComponent(GRAPH_MESSAGE_SELECT)}`;

    const res = await this.requestJson<GraphCollectionResponse<GraphMessageResource>>(path, {
      headers: {
        ConsistencyLevel: 'eventual',
      },
    });

    return (res.value ?? []).map((item) =>
      mapGraphMessageToRaw(item, { folderRolesById: this.folderRolesById }),
    );
  }

  private rescheduleWatch(): void {
    if (this.watchTimer !== null) {
      clearTimeout(this.watchTimer);
      this.watchTimer = null;
    }
    if (!this.watchCallback) {
      return;
    }
    this.watchTimer = setTimeout(() => {
      this.watchCallback?.();
      this.rescheduleWatch();
    }, this.pollIntervalMs);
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
      const refreshed = await refreshMicrosoftAccessToken(
        this.oauthConfig,
        this.tokens.refreshToken,
        this.fetchImpl,
      );
      this.tokens = {
        ...this.tokens,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        expiresAt: refreshed.expiresAt,
        scope: refreshed.scope ?? this.tokens.scope,
      };
      this.config.onTokensUpdated?.(this.tokens);
      return this.tokens.accessToken;
    })().finally(() => {
      this.refreshInFlight = null;
    });

    return this.refreshInFlight;
  }

  private resolveUrl(pathOrUrl: string): string {
    if (/^https?:\/\//i.test(pathOrUrl)) {
      return pathOrUrl;
    }
    return `${this.graphBase}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  }

  private async requestRaw(pathOrUrl: string, init: RequestInit = {}): Promise<Response> {
    const url = this.resolveUrl(pathOrUrl);
    const makeRequest = async (token: string) =>
      this.fetchImpl(url, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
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
      throw new MicrosoftGraphError(
        res.status,
        `Microsoft Graph ${pathOrUrl} failed (${res.status}): ${errText}`,
      );
    }

    return res;
  }

  private async requestJson<T>(pathOrUrl: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {};
    if (init.body) {
      headers['content-type'] = 'application/json';
    }
    if (init.headers) {
      const incoming = new Headers(init.headers);
      incoming.forEach((value, key) => {
        headers[key] = value;
      });
    }

    const res = await this.requestRaw(pathOrUrl, { ...init, headers });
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
