import type { FlagColor } from '../../shared/flags.js';

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'spam' | 'other';

export interface EmailAddress {
  name: string;
  address: string;
}

export interface FolderInfo {
  remoteId: string;
  name: string;
  role: FolderRole;
  uidvalidity?: number;
  highestmodseq?: string;
  lastUid?: number;
}

export interface RawMessage {
  remoteId: string;
  remoteThreadId?: string;
  folderRemoteId: string;
  folderRole: FolderRole;
  uid?: number;
  rfcMessageId?: string;
  inReplyTo?: string;
  references: string[];
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  subject: string;
  snippet: string;
  date: number;
  size: number;
  flags: string[];
  hasAttachments: boolean;
  headers: Record<string, string | string[]>;
  isRead: boolean;
  isStarred: boolean;
  inInbox: boolean;
  isDraft: boolean;
  isSent: boolean;
  gmailCategories?: string[];
}

export interface ParsedAttachment {
  filename: string;
  mime: string;
  size: number;
  contentId: string | null;
  partId: string;
  content?: Buffer;
}

export interface ParsedBody {
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: ParsedAttachment[];
  cidMap: Record<string, string>;
  extraHeaders?: Record<string, string | string[]>;
}

export interface ImapFolderSyncState {
  uidvalidity: number;
  highestmodseq?: string;
  lastUid: number;
  knownUids?: number[];
}

export interface SyncState {
  historyId?: string;
  deltaLink?: string;
  folders?: Record<string, ImapFolderSyncState>;
}

export type Change =
  | { type: 'upsert'; message: RawMessage; isNewArrival?: boolean }
  | { type: 'delete'; remoteId: string; folderRemoteId?: string }
  | { type: 'flags'; remoteId: string; isRead: boolean; isStarred: boolean; flags: string[] }
  | { type: 'folder_resync'; folderRemoteId: string; messages: RawMessage[] };

export type OutboxOp =
  | { type: 'archive'; remoteIds: string[] }
  | { type: 'unarchive'; remoteIds: string[] }
  | { type: 'star'; remoteIds: string[]; starred: boolean; flagColor?: FlagColor | null }
  | { type: 'read'; remoteIds: string[]; read: boolean }
  | { type: 'trash'; remoteIds: string[] }
  | { type: 'untrash'; remoteIds: string[]; restoreInbox?: boolean }
  | { type: 'spam'; remoteIds: string[] }
  | { type: 'unspam'; remoteIds: string[] }
  | { type: 'delete_permanently'; remoteIds: string[] }
  | { type: 'move'; remoteIds: string[]; folderRemoteId: string };

export interface ApplyResult {
  remoteIdMap?: Record<string, string>;
}

export type Unsubscribe = () => void;

export interface MailProvider {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  listFolders(): Promise<FolderInfo[]>;
  initialSync(
    opts: { sinceDays: number },
    onBatch: (msgs: RawMessage[]) => void | Promise<void>,
  ): Promise<SyncState>;
  incrementalSync(state: SyncState): Promise<{ changes: Change[]; state: SyncState }>;
  watch(onChange: () => void): Unsubscribe;
  fetchBody(remoteId: string): Promise<ParsedBody>;
  fetchAttachment(remoteId: string, partId: string): Promise<Buffer>;
  apply(op: OutboxOp): Promise<ApplyResult | undefined>;
  send(mime: Buffer, opts?: { threadId?: string }): Promise<{ remoteId: string }>;
  saveDraft(
    mime: Buffer,
    existingId?: string,
    opts?: { threadId?: string },
  ): Promise<{ remoteId: string; draftId?: string }>;
  deleteDraft?(remoteId: string): Promise<void>;
  searchRemote?(query: string, opts?: { limit?: number }): Promise<RawMessage[]>;
  fetchUnsubscribeHeaders?(remoteId: string): Promise<Record<string, string | string[]>>;
}
