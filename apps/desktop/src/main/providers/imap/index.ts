import {
  type FetchMessageObject,
  type FetchQueryObject,
  ImapFlow,
  type ImapFlowOptions,
  type MessageAddressObject,
  type MessageStructureObject,
} from 'imapflow';
import { type AddressObject, simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { APPLE_MAIL_FLAG_BITS, getAppleMailFlagBitDelta } from '../../../shared/flags.js';
import type { ConnectionTestResult, TlsMode } from '../../../shared/ipc.js';
import { buildImapSearchPlan } from '../../search/index.js';
import type {
  ApplyResult,
  Change,
  EmailAddress,
  FolderInfo,
  FolderRole,
  ImapFolderSyncState,
  MailProvider,
  OutboxOp,
  ParsedAttachment,
  ParsedBody,
  RawMessage,
  SyncState,
  Unsubscribe,
} from '../types.js';
import { detectFolderRole as detectBaseFolderRole } from './folders.js';

export { autodiscoverImap, parseIspdbXml } from './autodiscover.js';

const EXTRA_FOLDER_ROLE_MAP: Record<string, FolderRole> = {
  'junk-e-mail': 'spam',
  'junk email': 'spam',
  bulk: 'spam',
  unerwünscht: 'spam',
  unerwuenscht: 'spam',
  'geloschte elemente': 'trash',
};

const KNOWN_FOLDER_PREFIXES = ['inbox.', 'inbox/', '[gmail]/', '[google mail]/'];

export function detectFolderRole(
  name: string,
  specialUse?: string | null,
  flags?: Set<string> | string[],
): FolderRole {
  const baseRole = detectBaseFolderRole(name, specialUse, flags);
  if (baseRole !== 'other') {
    return baseRole;
  }

  const normalized = name.trim().toLowerCase();
  const direct = EXTRA_FOLDER_ROLE_MAP[normalized];
  if (direct) {
    return direct;
  }

  for (const prefix of KNOWN_FOLDER_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      const stripped = normalized.slice(prefix.length).trim();
      const matched = EXTRA_FOLDER_ROLE_MAP[stripped];
      if (matched) {
        return matched;
      }
    }
  }

  return 'other';
}

export interface ImapProviderConfig {
  email: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  tlsMode: TlsMode;
  accessToken?: string;
}

export interface ImapProviderOptions {
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  batchSize?: number;
  clientFactory?: (options: ImapFlowOptions) => ImapFlow;
}

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 300_000;
const DEFAULT_BATCH_SIZE = 100;
const LOGOUT_TIMEOUT_MS = 1500;
const SMTP_AUTO_SAVES_SENT_RE =
  /gmail\.com|googlemail\.com|icloud\.com|mail\.me\.com|fastmail\.com|127\.0\.0\.1|localhost/i;

function extractParsedAddresses(field: AddressObject | AddressObject[] | undefined): string[] {
  if (!field) {
    return [];
  }
  const list = Array.isArray(field) ? field : [field];
  return list
    .flatMap((item) => item.value)
    .map((entry) => entry.address?.trim())
    .filter((addr): addr is string => Boolean(addr));
}

const METADATA_HEADERS = [
  'message-id',
  'in-reply-to',
  'references',
  'list-unsubscribe',
  'list-unsubscribe-post',
  'reply-to',
  'list-id',
  'precedence',
  'auto-submitted',
  'received',
  'x-mailer',
  'return-path',
];

const METADATA_FETCH_QUERY: FetchQueryObject = {
  uid: true,
  flags: true,
  envelope: true,
  size: true,
  bodyStructure: true,
  headers: METADATA_HEADERS,
};

const SYNC_FOLDER_PRIORITY: Record<FolderRole, number> = {
  inbox: 0,
  sent: 1,
  archive: 2,
  drafts: 3,
  trash: 4,
  spam: 5,
  other: 99,
};

function isLocalhost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost';
}

function buildImapFlowOptions(
  config: ImapProviderConfig,
  extra: Partial<ImapFlowOptions> = {},
): ImapFlowOptions {
  if (config.tlsMode === 'proton-bridge' && !isLocalhost(config.imapHost)) {
    throw new Error(
      `TLS mode "proton-bridge" is only allowed for localhost or 127.0.0.1 (got "${config.imapHost}")`,
    );
  }

  const tlsOptions: Pick<ImapFlowOptions, 'secure' | 'doSTARTTLS' | 'tls'> =
    config.tlsMode === 'proton-bridge'
      ? {
          secure: false,
          tls: { rejectUnauthorized: false },
        }
      : config.tlsMode === 'starttls'
        ? {
            secure: false,
            doSTARTTLS: true,
            tls: { rejectUnauthorized: true },
          }
        : {
            secure: true,
            tls: { rejectUnauthorized: true },
          };

  const auth = config.accessToken
    ? { user: config.email, accessToken: config.accessToken }
    : { user: config.email, pass: config.password };

  return {
    host: config.imapHost,
    port: config.imapPort,
    auth,
    logger: false,
    ...tlsOptions,
    ...extra,
  };
}

async function safeCloseClient(client: ImapFlow): Promise<void> {
  if (!client.usable) {
    try {
      client.close();
    } catch {
      // ignore close errors
    }
    return;
  }

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      client.logout(),
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(() => {
          try {
            client.close();
          } catch {
            // ignore
          }
          resolve();
        }, LOGOUT_TIMEOUT_MS);
      }),
    ]);
  } catch {
    try {
      client.close();
    } catch {
      // ignore
    }
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }
  }
}

export async function testImapConnection(
  config: ImapProviderConfig,
): Promise<ConnectionTestResult> {
  const options = buildImapFlowOptions(config, { disableAutoIdle: true });
  const client = new ImapFlow(options);
  client.on('error', () => {
    // Prevent unhandled EventEmitter errors during connection testing.
  });

  try {
    await client.connect();
    const folders = await client.list();
    return { ok: true, folderCount: folders.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, error: message };
  } finally {
    await safeCloseClient(client);
  }
}

function parseRawHeaders(buffer?: Buffer): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  if (!buffer || buffer.length === 0) {
    return result;
  }

  const rawText = buffer.toString('utf8');
  const lines = rawText.split(/\r?\n/);
  const unfolded: string[] = [];

  for (const line of lines) {
    if (line.length === 0) {
      continue;
    }
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ` ${line.trim()}`;
    } else {
      unfolded.push(line);
    }
  }

  for (const line of unfolded) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      continue;
    }
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();
    if (!key) {
      continue;
    }

    const existing = result[key];
    if (existing === undefined) {
      result[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[key] = [existing, value];
    }
  }

  return result;
}

function firstHeaderString(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') {
    return value.trim() || undefined;
  }
  if (Array.isArray(value) && value.length > 0) {
    return value[0]?.trim() || undefined;
  }
  return undefined;
}

function parseReferences(value: string | string[] | undefined): string[] {
  if (!value) {
    return [];
  }
  const combined = Array.isArray(value) ? value.join(' ') : value;
  const angleMatches = combined.match(/<[^>]+>/g);
  const tokens = angleMatches ?? combined.split(/\s+/).filter((token) => token.length > 0);
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const token of tokens) {
    const trimmed = token.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      refs.push(trimmed);
    }
  }
  return refs;
}

function mapAddresses(addresses?: MessageAddressObject[]): EmailAddress[] {
  if (!addresses || addresses.length === 0) {
    return [];
  }
  const mapped: EmailAddress[] = [];
  for (const entry of addresses) {
    const name = entry.name?.trim() ?? '';
    const address = entry.address?.trim() ?? '';
    if (name || address) {
      mapped.push({ name, address });
    }
  }
  return mapped;
}

function detectHasAttachments(structure?: MessageStructureObject): boolean {
  if (!structure) {
    return false;
  }

  if (structure.childNodes && structure.childNodes.length > 0) {
    return structure.childNodes.some((child) => detectHasAttachments(child));
  }

  const disposition = structure.disposition?.toLowerCase();
  if (disposition === 'attachment') {
    return true;
  }

  if (disposition === 'inline' && structure.id) {
    return false;
  }

  const type = structure.type?.toLowerCase() ?? '';
  if (type.startsWith('multipart/') || type === 'text/plain' || type === 'text/html') {
    return false;
  }

  const filename = structure.dispositionParameters?.filename ?? structure.parameters?.name;
  return Boolean(filename);
}

function parseDateTimestamp(value: Date | string | undefined): number {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? 0 : time;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

function normalizeFlagKey(flags: Iterable<string>): string {
  return Array.from(flags).sort().join(',');
}

function compactUidRange(uids: number[]): string {
  if (uids.length === 0) {
    return '';
  }
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    if (current === prev + 1) {
      prev = current;
    } else {
      ranges.push(start === prev ? String(start) : `${start}:${prev}`);
      start = current;
      prev = current;
    }
  }
  ranges.push(start === prev ? String(start) : `${start}:${prev}`);
  return ranges.join(',');
}

function parseRemoteId(remoteId: string): { folder: string; uid: number } {
  const sep = remoteId.lastIndexOf(':');
  if (sep <= 0 || sep === remoteId.length - 1) {
    throw new Error(`Invalid IMAP remoteId: "${remoteId}"`);
  }
  const folder = remoteId.slice(0, sep);
  const uid = Number(remoteId.slice(sep + 1));
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new Error(`Invalid UID in IMAP remoteId: "${remoteId}"`);
  }
  return { folder, uid };
}

function toRawMessage(
  msg: FetchMessageObject,
  folder: Pick<FolderInfo, 'remoteId' | 'role'>,
): RawMessage {
  const headers = parseRawHeaders(msg.headers);
  const flagsSet = msg.flags ?? new Set<string>();
  const flags = Array.from(flagsSet);
  const fromList = mapAddresses(msg.envelope?.from);
  const date =
    parseDateTimestamp(msg.envelope?.date) || parseDateTimestamp(msg.internalDate) || Date.now();

  return {
    remoteId: `${folder.remoteId}:${msg.uid}`,
    remoteThreadId: msg.threadId,
    folderRemoteId: folder.remoteId,
    folderRole: folder.role,
    uid: msg.uid,
    rfcMessageId: msg.envelope?.messageId || firstHeaderString(headers['message-id']),
    inReplyTo: msg.envelope?.inReplyTo || firstHeaderString(headers['in-reply-to']),
    references: parseReferences(headers.references),
    from: fromList[0] ?? { name: '', address: '' },
    to: mapAddresses(msg.envelope?.to),
    cc: mapAddresses(msg.envelope?.cc),
    subject: msg.envelope?.subject ?? '',
    snippet: '',
    date,
    size: msg.size ?? 0,
    flags,
    hasAttachments: detectHasAttachments(msg.bodyStructure),
    headers,
    isRead: flagsSet.has('\\Seen'),
    isStarred: flagsSet.has('\\Flagged'),
    inInbox: folder.role === 'inbox',
    isDraft: flagsSet.has('\\Draft') || folder.role === 'drafts',
    isSent: folder.role === 'sent',
  };
}

export class ImapProvider implements MailProvider {
  private readonly config: ImapProviderConfig;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly batchSize: number;
  private readonly clientFactory: (options: ImapFlowOptions) => ImapFlow;
  private client: ImapFlow | null = null;
  private readonly activeWatchers = new Set<Unsubscribe>();
  private readonly lastKnownFlags = new Map<string, string>();

  constructor(config: ImapProviderConfig, options: ImapProviderOptions = {}) {
    // Validate security rules immediately at construction time.
    buildImapFlowOptions(config);
    this.config = config;
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.clientFactory = options.clientFactory ?? ((opts) => new ImapFlow(opts));
  }

  async connect(): Promise<void> {
    if (this.client?.usable) {
      return;
    }

    const client = this.clientFactory(buildImapFlowOptions(this.config, { disableAutoIdle: true }));
    client.on('error', () => {
      // Errors are surfaced via rejected command promises; avoid unhandled 'error' throws.
    });
    await client.connect();
    this.client = client;
  }

  async disconnect(): Promise<void> {
    for (const unsubscribe of [...this.activeWatchers]) {
      unsubscribe();
    }
    this.activeWatchers.clear();

    const client = this.client;
    this.client = null;
    if (client) {
      await safeCloseClient(client);
    }
  }

  private async getClient(): Promise<ImapFlow> {
    if (!this.client?.usable) {
      await this.connect();
    }
    if (!this.client) {
      throw new Error('IMAP client failed to connect');
    }
    return this.client;
  }

  async listFolders(): Promise<FolderInfo[]> {
    const client = await this.getClient();
    const listed = await client.list();
    return listed
      .filter((item) => !item.flags.has('\\Noselect') && !item.flags.has('\\NoSelect'))
      .map((item) => ({
        remoteId: item.path,
        name: item.name,
        role: detectFolderRole(item.name, item.specialUse, item.flags),
      }));
  }

  private selectSyncFolders(folders: FolderInfo[], extraFolderIds: string[] = []): FolderInfo[] {
    const extraSet = new Set(extraFolderIds);
    const selected = folders.filter(
      (folder) => SYNC_FOLDER_PRIORITY[folder.role] < 99 || extraSet.has(folder.remoteId),
    );
    selected.sort((a, b) => SYNC_FOLDER_PRIORITY[a.role] - SYNC_FOLDER_PRIORITY[b.role]);
    return selected;
  }

  private async fetchMetadataInBatches(
    client: ImapFlow,
    uids: number[],
    folder: Pick<FolderInfo, 'remoteId' | 'role'>,
    onBatch: (msgs: RawMessage[]) => void | Promise<void>,
  ): Promise<void> {
    for (let i = 0; i < uids.length; i += this.batchSize) {
      const chunk = uids.slice(i, i + this.batchSize);
      const range = compactUidRange(chunk);
      if (!range) {
        continue;
      }

      const batch: RawMessage[] = [];
      for await (const msg of client.fetch(range, METADATA_FETCH_QUERY, { uid: true })) {
        const raw = toRawMessage(msg, folder);
        this.lastKnownFlags.set(raw.remoteId, normalizeFlagKey(raw.flags));
        batch.push(raw);
      }

      if (batch.length > 0) {
        await onBatch(batch);
      }
    }
  }

  async initialSync(
    opts: { sinceDays: number },
    onBatch: (msgs: RawMessage[]) => void | Promise<void>,
  ): Promise<SyncState> {
    const client = await this.getClient();
    const allFolders = await this.listFolders();
    const targetFolders = this.selectSyncFolders(allFolders);
    const now = Date.now();
    const folderStates: Record<string, ImapFolderSyncState> = {};

    for (const folder of targetFolders) {
      const lock = await client.getMailboxLock(folder.remoteId);
      try {
        const mailbox = client.mailbox;
        if (!mailbox) {
          continue;
        }

        const uidvalidity = Number(mailbox.uidValidity);
        const highestmodseq =
          !mailbox.noModseq && mailbox.highestModseq ? mailbox.highestModseq.toString() : undefined;

        const folderSinceDays =
          folder.role === 'trash' || folder.role === 'spam'
            ? Math.min(opts.sinceDays, 30)
            : opts.sinceDays;
        const since = new Date(now - folderSinceDays * 86_400_000);

        let uids: number[] = [];
        if (mailbox.exists > 0) {
          const searched = await client.search({ since }, { uid: true });
          if (Array.isArray(searched)) {
            uids = [...searched].sort((a, b) => a - b);
          }
        }

        await this.fetchMetadataInBatches(client, uids, folder, onBatch);

        const maxFetchedUid = uids.length > 0 ? uids[uids.length - 1] : 0;
        const mailboxMaxUid = mailbox.uidNext > 1 ? mailbox.uidNext - 1 : 0;
        const lastUid = Math.max(maxFetchedUid, mailboxMaxUid);

        folderStates[folder.remoteId] = {
          uidvalidity,
          ...(highestmodseq ? { highestmodseq } : {}),
          lastUid,
          knownUids: uids,
        };
      } finally {
        lock.release();
      }
    }

    return { folders: folderStates };
  }

  async incrementalSync(state: SyncState): Promise<{ changes: Change[]; state: SyncState }> {
    const client = await this.getClient();
    const allFolders = await this.listFolders();
    const prevFolders = state.folders ?? {};
    const targetFolders = this.selectSyncFolders(allFolders, Object.keys(prevFolders));
    const nextFolders: Record<string, ImapFolderSyncState> = { ...prevFolders };
    const changes: Change[] = [];

    for (const folder of targetFolders) {
      const lock = await client.getMailboxLock(folder.remoteId);
      try {
        const mailbox = client.mailbox;
        if (!mailbox) {
          continue;
        }

        const currentUidValidity = Number(mailbox.uidValidity);
        const currentHighestModseq =
          !mailbox.noModseq && mailbox.highestModseq ? mailbox.highestModseq.toString() : undefined;
        const prev = prevFolders[folder.remoteId];

        if (!prev || prev.uidvalidity !== currentUidValidity) {
          // Clear cached flags for this folder before full resync.
          const prefix = `${folder.remoteId}:`;
          for (const key of this.lastKnownFlags.keys()) {
            if (key.startsWith(prefix)) {
              this.lastKnownFlags.delete(key);
            }
          }

          let uids: number[] = [];
          if (mailbox.exists > 0) {
            const searched = await client.search({ all: true }, { uid: true });
            if (Array.isArray(searched)) {
              uids = [...searched].sort((a, b) => a - b);
            }
          }

          const resyncedMessages: RawMessage[] = [];
          await this.fetchMetadataInBatches(client, uids, folder, (batch) => {
            resyncedMessages.push(...batch);
          });

          changes.push({
            type: 'folder_resync',
            folderRemoteId: folder.remoteId,
            messages: resyncedMessages,
          });

          const maxUid = uids.length > 0 ? uids[uids.length - 1] : 0;
          const mailboxMaxUid = mailbox.uidNext > 1 ? mailbox.uidNext - 1 : 0;
          nextFolders[folder.remoteId] = {
            uidvalidity: currentUidValidity,
            ...(currentHighestModseq ? { highestmodseq: currentHighestModseq } : {}),
            lastUid: Math.max(maxUid, mailboxMaxUid),
            knownUids: uids,
          };
          continue;
        }

        const knownUids = prev.knownUids ?? [];
        const knownSet = new Set(knownUids);
        const survivingKnownUids = new Set<number>();
        const newUidsSet = new Set<number>();

        if (mailbox.exists === 0) {
          for (const uid of knownUids) {
            const remoteId = `${folder.remoteId}:${uid}`;
            this.lastKnownFlags.delete(remoteId);
            changes.push({
              type: 'delete',
              remoteId,
              folderRemoteId: folder.remoteId,
            });
          }
        } else if (prev.highestmodseq && currentHighestModseq && !mailbox.noModseq) {
          if (currentHighestModseq !== prev.highestmodseq) {
            for await (const msg of client.fetch(
              '1:*',
              { uid: true, flags: true },
              { uid: true, changedSince: BigInt(prev.highestmodseq) },
            )) {
              if (msg.uid > prev.lastUid || !knownSet.has(msg.uid)) {
                if (msg.uid > prev.lastUid) {
                  newUidsSet.add(msg.uid);
                }
              } else {
                const remoteId = `${folder.remoteId}:${msg.uid}`;
                const flagsSet = msg.flags ?? new Set<string>();
                const flags = Array.from(flagsSet);
                this.lastKnownFlags.set(remoteId, normalizeFlagKey(flags));
                changes.push({
                  type: 'flags',
                  remoteId,
                  isRead: flagsSet.has('\\Seen'),
                  isStarred: flagsSet.has('\\Flagged'),
                  flags,
                });
              }
            }
          }

          const searched = await client.search({ all: true }, { uid: true });
          const currentUidSet = new Set(Array.isArray(searched) ? searched : []);
          for (const uid of knownUids) {
            if (currentUidSet.has(uid)) {
              survivingKnownUids.add(uid);
            } else {
              const remoteId = `${folder.remoteId}:${uid}`;
              this.lastKnownFlags.delete(remoteId);
              changes.push({
                type: 'delete',
                remoteId,
                folderRemoteId: folder.remoteId,
              });
            }
          }
          for (const uid of currentUidSet) {
            if (uid > prev.lastUid) {
              newUidsSet.add(uid);
            }
          }
        } else {
          // Standard IMAP4rev1 incremental sync without CONDSTORE:
          // 1. Check flags & existence for known UIDs without re-downloading headers/envelopes.
          if (knownUids.length > 0) {
            for (let i = 0; i < knownUids.length; i += this.batchSize) {
              const chunk = knownUids.slice(i, i + this.batchSize);
              const range = compactUidRange(chunk);
              if (!range) {
                continue;
              }
              for await (const msg of client.fetch(
                range,
                { uid: true, flags: true },
                { uid: true },
              )) {
                if (!knownSet.has(msg.uid)) {
                  continue;
                }
                survivingKnownUids.add(msg.uid);
                const remoteId = `${folder.remoteId}:${msg.uid}`;
                const flagsSet = msg.flags ?? new Set<string>();
                const flags = Array.from(flagsSet);
                const normalized = normalizeFlagKey(flags);
                const prevFlags = this.lastKnownFlags.get(remoteId);
                if (prevFlags === undefined || prevFlags !== normalized) {
                  this.lastKnownFlags.set(remoteId, normalized);
                  changes.push({
                    type: 'flags',
                    remoteId,
                    isRead: flagsSet.has('\\Seen'),
                    isStarred: flagsSet.has('\\Flagged'),
                    flags,
                  });
                }
              }
            }

            for (const uid of knownUids) {
              if (!survivingKnownUids.has(uid)) {
                const remoteId = `${folder.remoteId}:${uid}`;
                this.lastKnownFlags.delete(remoteId);
                changes.push({
                  type: 'delete',
                  remoteId,
                  folderRemoteId: folder.remoteId,
                });
              }
            }
          }

          // 2. Discover newly appended UIDs strictly greater than prev.lastUid.
          const searched = await client.search({ uid: `${prev.lastUid + 1}:*` }, { uid: true });
          if (Array.isArray(searched)) {
            for (const uid of searched) {
              if (uid > prev.lastUid) {
                newUidsSet.add(uid);
              }
            }
          }
        }

        const newUids = [...newUidsSet].sort((a, b) => a - b);
        if (newUids.length > 0) {
          await this.fetchMetadataInBatches(client, newUids, folder, (batch) => {
            for (const message of batch) {
              changes.push({ type: 'upsert', message });
            }
          });
        }

        const nextKnownUids = [...new Set([...survivingKnownUids, ...newUids])].sort(
          (a, b) => a - b,
        );
        const maxKnown = nextKnownUids.length > 0 ? nextKnownUids[nextKnownUids.length - 1] : 0;
        const mailboxMaxUid = mailbox.uidNext > 1 ? mailbox.uidNext - 1 : 0;

        nextFolders[folder.remoteId] = {
          uidvalidity: currentUidValidity,
          ...(currentHighestModseq ? { highestmodseq: currentHighestModseq } : {}),
          lastUid: Math.max(prev.lastUid, maxKnown, mailboxMaxUid),
          knownUids: nextKnownUids,
        };
      } finally {
        lock.release();
      }
    }

    return {
      changes,
      state: {
        ...state,
        folders: nextFolders,
      },
    };
  }

  watch(onChange: () => void): Unsubscribe {
    let stopped = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let idleClient: ImapFlow | null = null;
    let attempt = 0;
    let hasConnectedOnce = false;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (stopped) {
        return;
      }
      const delay = Math.min(this.reconnectBaseMs * 2 ** attempt, this.reconnectMaxMs);
      attempt += 1;
      clearReconnectTimer();
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!stopped) {
          void runSession();
        }
      }, delay);
    };

    const runSession = async (): Promise<void> => {
      if (stopped) {
        return;
      }

      let client: ImapFlow | null = null;
      try {
        client = new ImapFlow(buildImapFlowOptions(this.config, { disableAutoIdle: true }));
        idleClient = client;

        client.on('error', () => {
          // Handled by the reconnect loop below.
        });

        await client.connect();
        if (stopped) {
          return;
        }

        await client.mailboxOpen('INBOX');
        if (stopped) {
          return;
        }

        // Connected and selected INBOX successfully: reset exponential backoff.
        const shouldResyncAfterReconnect = hasConnectedOnce || attempt > 0;
        hasConnectedOnce = true;
        attempt = 0;

        const handleChange = () => {
          if (!stopped) {
            onChange();
          }
        };

        client.on('exists', handleChange);
        client.on('expunge', handleChange);
        client.on('flags', handleChange);

        if (shouldResyncAfterReconnect) {
          handleChange();
        }

        while (!stopped && client.usable) {
          const idleResult = await client.idle();
          if (idleResult === false) {
            break;
          }
        }
      } catch {
        // Socket dropped or connect failed; reconnect will be scheduled in finally.
      } finally {
        if (client) {
          await safeCloseClient(client);
          if (idleClient === client) {
            idleClient = null;
          }
        }
        if (!stopped) {
          scheduleReconnect();
        }
      }
    };

    void runSession();

    const unsubscribe: Unsubscribe = () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearReconnectTimer();
      this.activeWatchers.delete(unsubscribe);

      const current = idleClient;
      idleClient = null;
      if (current) {
        void safeCloseClient(current);
      }
    };

    this.activeWatchers.add(unsubscribe);
    return unsubscribe;
  }

  private async downloadRawMessage(remoteId: string): Promise<Buffer> {
    const { folder, uid } = parseRemoteId(remoteId);
    const client = await this.getClient();
    const lock = await client.getMailboxLock(folder);
    try {
      const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
      const source = fetched ? fetched.source : undefined;
      if (!source) {
        throw new Error(`Message not found for remoteId "${remoteId}"`);
      }
      return Buffer.isBuffer(source) ? source : Buffer.from(source);
    } finally {
      lock.release();
    }
  }

  async fetchBody(remoteId: string): Promise<ParsedBody> {
    const raw = await this.downloadRawMessage(remoteId);
    const parsed = await simpleParser(raw, { keepCidLinks: true });

    const attachments: ParsedAttachment[] = [];
    const cidMap: Record<string, string> = {};

    for (let i = 0; i < parsed.attachments.length; i++) {
      const att = parsed.attachments[i];
      const partId = `att-${i}`;
      const mime = att.contentType || 'application/octet-stream';
      const content = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content);
      const rawCid = att.cid ?? att.contentId ?? null;
      const strippedCid = rawCid ? rawCid.replace(/^<|>$/g, '') : null;

      attachments.push({
        filename: att.filename || strippedCid || `attachment-${i}`,
        mime,
        size: att.size ?? content.length,
        contentId: strippedCid,
        partId,
        content,
      });

      if (strippedCid) {
        cidMap[strippedCid] = `data:${mime};base64,${content.toString('base64')}`;
      }
    }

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
      bodyText: typeof parsed.text === 'string' ? parsed.text : null,
      bodyHtml: typeof parsed.html === 'string' ? parsed.html : null,
      attachments,
      cidMap,
      ...(Object.keys(extraHeaders).length > 0 ? { extraHeaders } : {}),
    };
  }

  async fetchUnsubscribeHeaders(remoteId: string): Promise<Record<string, string | string[]>> {
    const { folder, uid } = parseRemoteId(remoteId);
    const client = await this.getClient();
    const lock = await client.getMailboxLock(folder);
    try {
      const fetched = await client.fetchOne(
        String(uid),
        { headers: ['list-unsubscribe', 'list-unsubscribe-post'] },
        { uid: true },
      );
      return fetched ? parseRawHeaders(fetched.headers) : {};
    } finally {
      lock.release();
    }
  }

  async fetchAttachment(remoteId: string, partId: string): Promise<Buffer> {
    const body = await this.fetchBody(remoteId);
    const attachment = body.attachments.find((item) => item.partId === partId);
    if (!attachment?.content) {
      throw new Error(`Attachment part "${partId}" not found for message "${remoteId}"`);
    }
    return attachment.content;
  }

  async apply(op: OutboxOp): Promise<ApplyResult | undefined> {
    if (op.remoteIds.length === 0) {
      return undefined;
    }

    const byFolder = new Map<string, number[]>();
    for (const remoteId of op.remoteIds) {
      const { folder, uid } = parseRemoteId(remoteId);
      const existing = byFolder.get(folder);
      if (existing) {
        if (!existing.includes(uid)) {
          existing.push(uid);
        }
      } else {
        byFolder.set(folder, [uid]);
      }
    }

    const client = await this.getClient();
    const remoteIdMap: Record<string, string> = {};

    const recordMoveResult = (sourceFolder: string, destFolder: string, result: unknown): void => {
      if (result === false) {
        throw new Error(`IMAP MOVE from ${sourceFolder} to ${destFolder} failed`);
      }
      if (result && typeof result === 'object' && 'uidMap' in result) {
        const uidMap = (result as { uidMap?: Map<number, number> }).uidMap;
        if (uidMap instanceof Map) {
          for (const [srcUid, dstUid] of uidMap.entries()) {
            remoteIdMap[`${sourceFolder}:${srcUid}`] = `${destFolder}:${dstUid}`;
          }
        }
      }
    };

    switch (op.type) {
      case 'star': {
        for (const [folder, uids] of byFolder) {
          const lock = await client.getMailboxLock(folder);
          try {
            const ok = op.starred
              ? await client.messageFlagsAdd(uids, ['\\Flagged'], { uid: true })
              : await client.messageFlagsRemove(uids, ['\\Flagged'], { uid: true });
            if (ok === false) {
              throw new Error(`IMAP star update failed in ${folder}`);
            }
            // Sync Apple Mail `$MailFlagBit0..2` color keywords when a color was specified.
            // Wrapped in try/catch because some non-iCloud IMAP servers reject custom keywords.
            if (op.starred && op.flagColor) {
              const { add, remove } = getAppleMailFlagBitDelta(op.flagColor);
              try {
                if (remove.length > 0) {
                  await client.messageFlagsRemove(uids, remove, { uid: true });
                }
                if (add.length > 0) {
                  await client.messageFlagsAdd(uids, add, { uid: true });
                }
              } catch {
                // Keep standard \Flagged even if server does not support custom keywords.
              }
            } else if (!op.starred && op.flagColor === null) {
              try {
                await client.messageFlagsRemove(uids, [...APPLE_MAIL_FLAG_BITS], { uid: true });
              } catch {
                // Ignore custom keyword cleanup failure on servers without custom keywords.
              }
            }
          } finally {
            lock.release();
          }
        }
        return undefined;
      }

      case 'read': {
        for (const [folder, uids] of byFolder) {
          const lock = await client.getMailboxLock(folder);
          try {
            const ok = op.read
              ? await client.messageFlagsAdd(uids, ['\\Seen'], { uid: true })
              : await client.messageFlagsRemove(uids, ['\\Seen'], { uid: true });
            if (ok === false) {
              throw new Error(`IMAP read flag update failed in ${folder}`);
            }
          } finally {
            lock.release();
          }
        }
        return undefined;
      }

      case 'archive': {
        const folders = await this.listFolders();
        let archiveFolder = folders.find((f) => f.role === 'archive')?.remoteId;
        if (!archiveFolder) {
          const created = await client.mailboxCreate('Archive');
          archiveFolder = created?.path || 'Archive';
        }
        for (const [folder, uids] of byFolder) {
          if (folder === archiveFolder) {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, archiveFolder, { uid: true });
            recordMoveResult(folder, archiveFolder, moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'unarchive': {
        for (const [folder, uids] of byFolder) {
          if (folder === 'INBOX') {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, 'INBOX', { uid: true });
            recordMoveResult(folder, 'INBOX', moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'trash': {
        const folders = await this.listFolders();
        let trashFolder = folders.find((f) => f.role === 'trash')?.remoteId;
        if (!trashFolder) {
          const created = await client.mailboxCreate('Trash');
          trashFolder = created?.path || 'Trash';
        }
        for (const [folder, uids] of byFolder) {
          if (folder === trashFolder) {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, trashFolder, { uid: true });
            recordMoveResult(folder, trashFolder, moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'untrash': {
        for (const [folder, uids] of byFolder) {
          if (folder === 'INBOX') {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, 'INBOX', { uid: true });
            recordMoveResult(folder, 'INBOX', moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'spam': {
        const folders = await this.listFolders();
        let spamFolder = folders.find((f) => f.role === 'spam')?.remoteId;
        if (!spamFolder) {
          const created = await client.mailboxCreate('Junk');
          spamFolder = created?.path || 'Junk';
        }
        for (const [folder, uids] of byFolder) {
          if (folder === spamFolder) {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, spamFolder, { uid: true });
            recordMoveResult(folder, spamFolder, moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'unspam': {
        for (const [folder, uids] of byFolder) {
          if (folder === 'INBOX') {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, 'INBOX', { uid: true });
            recordMoveResult(folder, 'INBOX', moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'move': {
        for (const [folder, uids] of byFolder) {
          if (folder === op.folderRemoteId) {
            continue;
          }
          const lock = await client.getMailboxLock(folder);
          try {
            const moved = await client.messageMove(uids, op.folderRemoteId, { uid: true });
            recordMoveResult(folder, op.folderRemoteId, moved);
          } finally {
            lock.release();
          }
        }
        return Object.keys(remoteIdMap).length > 0 ? { remoteIdMap } : undefined;
      }

      case 'delete_permanently': {
        for (const [folder, uids] of byFolder) {
          try {
            const lock = await client.getMailboxLock(folder);
            try {
              await client.messageDelete(uids, { uid: true });
            } finally {
              lock.release();
            }
          } catch {
            // Ignore errors on already-missing folders or UIDs.
          }
        }
        return undefined;
      }
    }
  }

  async send(mime: Buffer): Promise<{ remoteId: string }> {
    if (this.config.tlsMode === 'proton-bridge' && !isLocalhost(this.config.smtpHost)) {
      throw new Error(
        `TLS mode "proton-bridge" is only allowed for localhost or 127.0.0.1 (got "${this.config.smtpHost}")`,
      );
    }

    const parsed = await simpleParser(mime);
    const envelopeFrom = parsed.from?.value[0]?.address?.trim() || this.config.email;
    const envelopeTo = [
      ...extractParsedAddresses(parsed.to),
      ...extractParsedAddresses(parsed.cc),
      ...extractParsedAddresses(parsed.bcc),
    ];

    const transport = nodemailer.createTransport({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      secure: this.config.tlsMode === 'tls',
      requireTLS: this.config.tlsMode === 'starttls',
      tls:
        this.config.tlsMode === 'proton-bridge'
          ? { rejectUnauthorized: false }
          : { rejectUnauthorized: true },
      auth: this.config.accessToken
        ? { type: 'OAuth2', user: this.config.email, accessToken: this.config.accessToken }
        : { user: this.config.email, pass: this.config.password },
    });

    let info: { messageId?: string };
    try {
      info = await transport.sendMail({
        raw: mime,
        ...(envelopeTo.length > 0 ? { envelope: { from: envelopeFrom, to: envelopeTo } } : {}),
        ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
      });
    } finally {
      transport.close();
    }

    if (!SMTP_AUTO_SAVES_SENT_RE.test(this.config.smtpHost)) {
      try {
        const client = await this.getClient();
        const folders = await this.listFolders();
        let sentFolder = folders.find((f) => f.role === 'sent')?.remoteId;
        if (!sentFolder) {
          const created = await client.mailboxCreate('Sent');
          sentFolder = created?.path || 'Sent';
        }
        await client.append(sentFolder, mime, ['\\Seen']);
      } catch {
        // SMTP already delivered the message; do not fail sendMail on best-effort Sent APPEND.
      }
    }

    return { remoteId: info.messageId || parsed.messageId || `sent:${Date.now()}` };
  }

  async deleteDraft(remoteId: string): Promise<void> {
    if (!remoteId || remoteId.startsWith('local-draft:')) {
      return;
    }
    try {
      const parsed = parseRemoteId(remoteId);
      const client = await this.getClient();
      const lock = await client.getMailboxLock(parsed.folder);
      try {
        await client.messageFlagsAdd(String(parsed.uid), ['\\Deleted'], { uid: true });
        await client.messageDelete(String(parsed.uid), { uid: true });
      } finally {
        lock.release();
      }
    } catch {
      // Best-effort remote draft deletion; ignore already-deleted or non-UID remote IDs.
    }
  }

  async saveDraft(mime: Buffer, existingId?: string): Promise<{ remoteId: string }> {
    const client = await this.getClient();
    const folders = await this.listFolders();
    let draftsFolder = folders.find((f) => f.role === 'drafts')?.remoteId;
    if (!draftsFolder) {
      const created = await client.mailboxCreate('Drafts');
      draftsFolder = created?.path || 'Drafts';
    }

    if (existingId) {
      try {
        const parsed = parseRemoteId(existingId);
        if (parsed.folder === draftsFolder) {
          const lock = await client.getMailboxLock(draftsFolder);
          try {
            await client.messageFlagsAdd(String(parsed.uid), ['\\Deleted'], { uid: true });
            await client.messageDelete(String(parsed.uid), { uid: true });
          } finally {
            lock.release();
          }
        }
      } catch {
        // Best-effort delete of previous draft; ignore invalid remoteId or already-deleted UID.
      }
    }

    const appended = await client.append(draftsFolder, mime, ['\\Draft', '\\Seen']);
    return {
      remoteId:
        appended && typeof appended === 'object' && 'uid' in appended && appended.uid
          ? `${draftsFolder}:${appended.uid}`
          : `${draftsFolder}:draft-${Date.now()}`,
    };
  }

  async searchRemote(query: string, opts?: { limit?: number }): Promise<RawMessage[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const plan = buildImapSearchPlan(trimmed);
    if (!plan) return [];
    const limit = Math.max(1, Math.min(100, opts?.limit ?? 50));
    const client = await this.getClient();
    const allFolders = await this.listFolders();
    const searchFolders = plan.inboxOnly
      ? allFolders.filter((f) => f.role === 'inbox')
      : allFolders.filter((f) => f.role === 'inbox' || f.role === 'archive' || f.role === 'sent');
    const foldersToSearch = searchFolders.length > 0 ? searchFolders : allFolders.slice(0, 1);

    const results: RawMessage[] = [];
    for (const folder of foldersToSearch) {
      if (results.length >= limit) break;
      const lock = await client.getMailboxLock(folder.remoteId);
      try {
        let matchedUids: number[] | null = null;
        if (plan.textTerms.length === 0) {
          const matched = await client.search(plan.baseCriteria, { uid: true });
          matchedUids = Array.isArray(matched) ? [...matched] : [];
        } else {
          // Intersect per-term TEXT searches so multi-word queries match separate words anywhere in headers/body.
          for (const term of plan.textTerms) {
            const matched = await client.search(
              { ...plan.baseCriteria, text: term },
              { uid: true },
            );
            const current = Array.isArray(matched) ? matched : [];
            if (matchedUids === null) {
              matchedUids = [...current];
            } else {
              const currentSet = new Set(current);
              matchedUids = matchedUids.filter((uid) => currentSet.has(uid));
            }
            if (matchedUids.length === 0) break;
          }
        }

        const uids = (matchedUids ?? []).sort((a, b) => b - a).slice(0, limit - results.length);
        if (uids.length === 0) continue;
        await this.fetchMetadataInBatches(client, uids, folder, (batch) => {
          results.push(...batch);
        });
      } finally {
        lock.release();
      }
    }
    return results;
  }
}
