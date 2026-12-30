import type { FlagColor } from './flags.js';

export type { FlagColor };

export const IPC_CHANNELS = {
  getHealth: 'mail:get-health',
  listStacks: 'mail:list-stacks',
  listAccounts: 'mail:list-accounts',
  autodiscoverImap: 'mail:autodiscover-imap',
  testImapConnection: 'mail:test-imap-connection',
  addImapAccount: 'mail:add-imap-account',
  connectGmailAccount: 'mail:connect-gmail-account',
  connectMicrosoftAccount: 'mail:connect-microsoft-account',
  removeAccount: 'mail:remove-account',
  triggerSync: 'mail:trigger-sync',
  getSyncStatus: 'mail:get-sync-status',
  listInboxMessages: 'mail:list-inbox-messages',
  listInboxThreads: 'mail:list-inbox-threads',
  listStarredThreads: 'mail:list-starred-threads',
  listFolderThreads: 'mail:list-folder-threads',
  getThreadDetail: 'mail:get-thread-detail',
  moveSenderToBucket: 'mail:move-sender-to-bucket',
  rerunClassifier: 'mail:rerun-classifier',
  cancelClassifier: 'mail:cancel-classifier',
  testAiClassifier: 'mail:test-ai-classifier',
  archiveThreads: 'mail:archive-threads',
  starThreads: 'mail:star-threads',
  flagMessage: 'mail:flag-message',
  markThreadsRead: 'mail:mark-threads-read',
  trashThreads: 'mail:trash-threads',
  markThreadsSpam: 'mail:mark-threads-spam',
  restoreThreadsToInbox: 'mail:restore-threads-to-inbox',
  snoozeThreads: 'mail:snooze-threads',
  unsnoozeThreads: 'mail:unsnooze-threads',
  emptyFolder: 'mail:empty-folder',
  archiveStack: 'mail:archive-stack',
  markStackRead: 'mail:mark-stack-read',
  undoAction: 'mail:undo-action',
  getOutboxCount: 'mail:get-outbox-count',
  listDrafts: 'mail:list-drafts',
  saveDraft: 'mail:save-draft',
  deleteDraft: 'mail:delete-draft',
  sendMail: 'mail:send-mail',
  pickAttachments: 'mail:pick-attachments',
  getReplyContext: 'mail:get-reply-context',
  searchContacts: 'mail:search-contacts',
  updateAccountSignature: 'mail:update-account-signature',
  unsubscribeMessage: 'mail:unsubscribe-message',
  respondCalendarInvite: 'mail:respond-calendar-invite',
  printThread: 'mail:print-thread',
  searchThreads: 'mail:search-threads',
  searchRemoteThreads: 'mail:search-remote-threads',
  getSettings: 'mail:get-settings',
  updateSettings: 'mail:update-settings',
  listAllowedImageSenders: 'mail:list-allowed-image-senders',
  allowImageSender: 'mail:allow-image-sender',
  revokeImageSender: 'mail:revoke-image-sender',
  capturePaperCutContext: 'mail:capture-papercut-context',
  submitPaperCutReport: 'mail:submit-papercut-report',
  checkForUpdates: 'mail:check-for-updates',
  installUpdate: 'mail:install-update',
  openUpdateUrl: 'mail:open-update-url',
  getMessageDetail: 'mail:get-message-detail',
  openAttachment: 'mail:open-attachment',
  saveAttachment: 'mail:save-attachment',
  // Agentic intelligence, rules, inbox Q&A, smart reply
  extractAllThreads: 'mail:agent-extract-all',
  listAgentRules: 'mail:agent-list-rules',
  previewAgentRule: 'mail:agent-preview-rule',
  createAgentRule: 'mail:agent-create-rule',
  toggleAgentRule: 'mail:agent-toggle-rule',
  deleteAgentRule: 'mail:agent-delete-rule',
  runAgentRule: 'mail:agent-run-rule',
  askInbox: 'mail:agent-ask-inbox',
  draftReply: 'mail:agent-draft-reply',
  // Main -> Renderer push events
  threadsChanged: 'mail:threads-changed',
  syncStatusChanged: 'mail:sync-status-changed',
  classifierProgress: 'mail:classifier-progress',
  updateAvailable: 'mail:update-available',
  openUpdatePromptRequested: 'mail:open-update-prompt',
  updateProgress: 'mail:update-progress',
  linkHoverChanged: 'mail:link-hover-changed',
  focusThreadRequested: 'mail:focus-thread-requested',
  mailtoRequested: 'mail:mailto-requested',
} as const;

export type TlsMode = 'tls' | 'starttls' | 'proton-bridge';

export interface StackRow {
  key: string;
  title: string;
  sortOrder: number;
  icon: string;
}

export interface HealthResponse {
  ok: true;
  schemaVersion: number;
  stackCount: number;
  sqliteVersion: string;
}

export interface AccountSummary {
  id: string;
  kind: 'gmail' | 'imap' | 'microsoft';
  email: string;
  displayName: string;
  signature: string;
  unreadCount: number;
  imapHost: string | null;
  imapPort: number | null;
  smtpHost: string | null;
  smtpPort: number | null;
  tlsMode: TlsMode | null;
  createdAt: number;
}

export interface ImapAccountInput {
  email: string;
  displayName: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  tlsMode: TlsMode;
}

export interface AutodiscoverResult {
  source: 'ispdb' | 'guess' | 'proton-bridge';
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  tlsMode: TlsMode;
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: string;
  folderCount?: number;
}

export interface SyncStatus {
  accountId: string;
  state: 'idle' | 'syncing' | 'error';
  lastSyncedAt: number | null;
  error: string | null;
  syncedCount: number;
}

export interface MessageListItem {
  id: number;
  accountId: string;
  remoteId: string;
  threadId: number | null;
  fromAddr: string;
  fromName: string;
  subject: string;
  snippet: string;
  date: number;
  isRead: boolean;
  isStarred: boolean;
  flagColor?: FlagColor | null;
  hasAttachments: boolean;
}

export interface AttachmentInfo {
  id: number;
  messageId: number;
  filename: string;
  mime: string;
  size: number;
  contentId: string | null;
  partId: string;
}

export interface UnsubscribeInfo {
  url: string | null;
  mailto: string | null;
  oneClick: boolean;
}

export type CalendarRsvpStatus = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

export interface CalendarAttendee {
  name: string | null;
  email: string;
  partstat: string | null;
}

export interface CalendarInviteInfo {
  uid: string;
  summary: string;
  description: string | null;
  location: string | null;
  startIso: string;
  endIso: string | null;
  allDay: boolean;
  organizerName: string | null;
  organizerEmail: string | null;
  attendees: CalendarAttendee[];
  meetingUrl: string | null;
  method: string | null;
  attachmentId: number | null;
  myStatus: CalendarRsvpStatus | 'NEEDS-ACTION' | null;
}

export interface MessageDetail extends MessageListItem {
  to: Array<{ name: string; address: string }>;
  cc: Array<{ name: string; address: string }>;
  bodyText: string | null;
  bodyHtml: string | null;
  attachments: AttachmentInfo[];
  cidMap: Record<string, string>;
  unsubscribe?: UnsubscribeInfo | null;
  calendarInvite?: CalendarInviteInfo | null;
}

export type BucketSource = 'rule' | 'header' | 'llm' | 'user';

export interface ThreadParticipant {
  name: string;
  address: string;
}

export type ExtractionKind = 'otp' | 'invoice' | 'delivery' | 'followup';

export interface ThreadExtraction {
  threadId: number;
  kind: ExtractionKind;
  label: string;
  code?: string | null;
  amountValue?: number | null;
  amountCurrency?: string | null;
  dueDate?: string | null;
  vendor?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
  status?: string | null;
  followupDirection?: 'awaiting_reply' | 'needs_your_reply' | null;
  waitingDays?: number | null;
  updatedAt: number;
}

export interface ThreadListItem {
  id: number;
  accountId: string;
  subject: string;
  snippet: string;
  lastDate: number;
  unreadCount: number;
  messageCount: number;
  isStarred: boolean;
  flagColor?: FlagColor | null;
  hasAttachments: boolean;
  fromAddr: string;
  fromName: string;
  participants: ThreadParticipant[];
  bucket: string;
  bucketSource: BucketSource;
  bucketReasons: string[];
  latestMessageId: number;
  snoozedUntil?: number | null;
  extraction?: ThreadExtraction | null;
}

export interface StackGroupItem {
  key: string;
  title: string;
  icon: string;
  sortOrder: number;
  unreadCount: number;
  threadCount: number;
  lastDate: number;
  latestSender: string;
  latestSubject: string;
  threads: ThreadListItem[];
}

export interface StackedInboxData {
  personal: ThreadListItem[];
  stacks: StackGroupItem[];
}

export interface ThreadDetail {
  id: number;
  accountId: string;
  subject: string;
  bucket: string;
  bucketSource: BucketSource;
  bucketReasons: string[];
  messages: MessageDetail[];
  snoozedUntil?: number | null;
  extraction?: ThreadExtraction | null;
}

export type AgentRuleActionType = 'archive' | 'mark_read' | 'star' | 'move_bucket';

export interface AgentRuleConditions {
  bucket?: string | null;
  senderContains?: string | null;
  subjectContains?: string | null;
  olderThanDays?: number | null;
  minAmount?: number | null;
  extractionKind?: ExtractionKind | null;
  unreadOnly?: boolean;
}

export interface AgentRule {
  id: number;
  name: string;
  prompt: string;
  enabled: boolean;
  conditions: AgentRuleConditions;
  actionType: AgentRuleActionType;
  targetBucket?: string | null;
  lastRunAt: number | null;
  totalAffected: number;
  createdAt: number;
}

export interface AgentRulePreview {
  name: string;
  conditions: AgentRuleConditions;
  actionType: AgentRuleActionType;
  targetBucket?: string | null;
  explanation: string;
  matchedCount: number;
  sampleThreads: Array<{
    id: number;
    subject: string;
    fromName: string;
    fromAddr: string;
    bucket: string;
    lastDate: number;
  }>;
  error?: string;
}

export interface AgentRuleRunResult {
  ruleId: number;
  matchedCount: number;
  affectedCount: number;
  summary: string;
}

export interface AskInboxCitation {
  threadId: number;
  subject: string;
  fromName: string;
  fromAddr: string;
  date: number;
  snippet: string;
  bucket: string;
}

export interface AskInboxResult {
  answer: string;
  citations: AskInboxCitation[];
  usedLlm: boolean;
  model?: string;
}

export interface DraftReplyResult {
  bodyText: string;
  usedLlm: boolean;
  model?: string;
  error?: string;
}

export interface MoveSenderInput {
  matchKind: 'address' | 'domain';
  matchValue: string;
  bucket: string;
}

export interface ActionResult {
  actionId: string;
  label: string;
  affectedThreads: number;
  undoable: boolean;
}

export type ComposeMode = 'new' | 'reply' | 'reply-all' | 'forward';

export interface ComposeAttachmentInput {
  filename: string;
  path: string;
  mime?: string;
  size: number;
}

export interface ComposeDraftInput {
  draftId?: number;
  accountId: string;
  to: string[];
  cc: string[];
  bcc?: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  quotedText?: string;
  quotedHtml?: string;
  inReplyTo?: string | null;
  references?: string[];
  threadId?: number | null;
  attachments?: ComposeAttachmentInput[];
}

export interface DraftRecord {
  id: number;
  accountId: string;
  remoteId: string;
  providerDraftId?: string | null;
  threadId: number | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  quotedText: string;
  quotedHtml: string;
  attachments: ComposeAttachmentInput[];
  inReplyTo: string | null;
  references: string[];
  updatedAt: number;
}

export interface ReplyContext {
  mode: ComposeMode;
  accountId: string;
  threadId: number | null;
  to: string[];
  cc: string[];
  subject: string;
  inReplyTo: string | null;
  references: string[];
  quotedText: string;
  quotedHtml: string;
}

export type LlmProviderKind =
  'ollama-decision' | 'ollama' | 'jev' | 'anthropic' | 'openai' | 'custom';

export interface AppSettings {
  syncWindowDays: number;
  undoSendDelaySec: number;
  paperCutRepo: string;
  githubUpdateTokenSet: boolean;
  llmEnabled: boolean;
  llmProvider: LlmProviderKind;
  llmEndpoint: string;
  llmModel: string;
  llmHasApiKey: boolean;
  llmClassifyUnknownPersonal: boolean;
}

export interface UpdateAppSettingsInput {
  syncWindowDays?: number;
  undoSendDelaySec?: number;
  paperCutRepo?: string;
  githubUpdateToken?: string | null;
  llmEnabled?: boolean;
  llmProvider?: LlmProviderKind;
  llmEndpoint?: string;
  llmModel?: string;
  llmApiKey?: string | null;
  llmClassifyUnknownPersonal?: boolean;
}

export interface ContactSuggestion {
  address: string;
  name: string;
  score: number;
}

export interface MailtoPayload {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
}

export interface UnsubscribeResult {
  ok: boolean;
  method: 'one-click' | 'url' | 'mailto' | 'none';
  message: string;
}

export interface CalendarRsvpResult {
  ok: boolean;
  message: string;
}

export interface EmptyFolderResult {
  deletedThreads: number;
  deletedMessages: number;
}

export interface AllowedImageSender {
  address: string;
  createdAt: number;
}

export interface PaperCutContext {
  appVersion: string;
  electronVersion: string;
  osInfo: string;
  repo: string;
  screenshotDataUrl: string | null;
}

export interface SubmitPaperCutInput {
  title: string;
  description: string;
  repo: string;
  includeScreenshot: boolean;
  screenshotDataUrl: string | null;
  appVersion: string;
  electronVersion: string;
  osInfo: string;
}

export interface SubmitPaperCutResult {
  ok: boolean;
  mode?: 'api' | 'browser';
  issueUrl?: string;
  screenshotPath?: string;
  error?: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  dmgUrl: string | null;
  dmgAssetApiUrl?: string | null;
  dmgFileName?: string | null;
  checksumUrl?: string | null;
  checksumAssetApiUrl?: string | null;
  canInstallInApp?: boolean;
  releaseNotes: string | null;
  checkedAt: number;
  error?: string;
}

export type UpdateInstallStage =
  'idle' | 'downloading' | 'mounting' | 'installing' | 'relaunching' | 'error';

export interface UpdateInstallProgress {
  stage: UpdateInstallStage;
  version: string;
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  message?: string;
  error?: string;
}

export interface InstallUpdateResult {
  ok: boolean;
  relaunching?: boolean;
  error?: string;
}

export interface TestAiClassifierResult {
  ok: boolean;
  bucket?: string;
  confidence?: number;
  latencyMs: number;
  error?: string;
}

export interface RerunClassifierResult {
  updatedThreads: number;
  networkCalls?: number;
  failedCalls?: number;
  lastError?: string;
  cancelled?: boolean;
}

export interface ClassifierProgress {
  running: boolean;
  phase: 'rules' | 'ai' | 'done';
  processed: number;
  total: number;
  updatedThreads: number;
  networkCalls: number;
  currentSender?: string;
  failedCalls?: number;
  lastError?: string;
  cancelled?: boolean;
}

export type MailboxFolderView = 'sent' | 'archive' | 'spam' | 'trash' | 'snoozed';

export interface MailApi {
  getHealth(): Promise<HealthResponse>;
  listStacks(): Promise<StackRow[]>;
  listAccounts(): Promise<AccountSummary[]>;
  autodiscoverImap(email: string, protonBridge?: boolean): Promise<AutodiscoverResult>;
  testImapConnection(input: ImapAccountInput): Promise<ConnectionTestResult>;
  addImapAccount(input: ImapAccountInput): Promise<AccountSummary>;
  connectGmailAccount(clientIdOverride?: string): Promise<AccountSummary>;
  connectMicrosoftAccount(clientIdOverride?: string): Promise<AccountSummary>;
  removeAccount(accountId: string): Promise<void>;
  updateAccountSignature(accountId: string, signature: string): Promise<AccountSummary | null>;
  triggerSync(accountId?: string): Promise<void>;
  getSyncStatus(): Promise<SyncStatus[]>;
  listInboxMessages(accountId?: string | null): Promise<MessageListItem[]>;
  listInboxThreads(accountId?: string | null): Promise<StackedInboxData>;
  listStarredThreads(accountId?: string | null): Promise<ThreadListItem[]>;
  listFolderThreads(
    folder: MailboxFolderView,
    accountId?: string | null,
  ): Promise<ThreadListItem[]>;
  getThreadDetail(threadId: number): Promise<ThreadDetail | null>;
  moveSenderToBucket(input: MoveSenderInput): Promise<{ updatedThreads: number }>;
  rerunClassifier(): Promise<RerunClassifierResult>;
  cancelClassifier(): Promise<{ cancelled: boolean }>;
  testAiClassifier(): Promise<TestAiClassifierResult>;
  archiveThreads(threadIds: number[]): Promise<ActionResult>;
  starThreads(
    threadIds: number[],
    starred: boolean,
    flagColor?: FlagColor | null,
  ): Promise<ActionResult>;
  flagMessage(
    messageId: number,
    flagged: boolean,
    flagColor?: FlagColor | null,
  ): Promise<ActionResult>;
  markThreadsRead(threadIds: number[], read: boolean): Promise<ActionResult>;
  trashThreads(threadIds: number[]): Promise<ActionResult>;
  markThreadsSpam(threadIds: number[]): Promise<ActionResult>;
  restoreThreadsToInbox(threadIds: number[]): Promise<ActionResult>;
  snoozeThreads(threadIds: number[], untilMs: number): Promise<ActionResult>;
  unsnoozeThreads(threadIds: number[]): Promise<ActionResult>;
  emptyFolder(folder: 'trash' | 'spam', accountId?: string | null): Promise<EmptyFolderResult>;
  archiveStack(stackKey: string, accountId?: string | null): Promise<ActionResult>;
  markStackRead(stackKey: string, accountId?: string | null): Promise<ActionResult>;
  undoAction(actionId: string): Promise<{ ok: boolean; label?: string }>;
  getOutboxCount(): Promise<number>;
  listDrafts(accountId?: string | null): Promise<DraftRecord[]>;
  saveDraft(input: ComposeDraftInput): Promise<DraftRecord>;
  deleteDraft(draftId: number): Promise<void>;
  sendMail(input: ComposeDraftInput): Promise<{ ok: true; remoteId: string }>;
  pickAttachments(): Promise<ComposeAttachmentInput[]>;
  getReplyContext(
    messageId: number,
    mode: 'reply' | 'reply-all' | 'forward',
  ): Promise<ReplyContext | null>;
  searchContacts(query: string, limit?: number): Promise<ContactSuggestion[]>;
  unsubscribeMessage(messageId: number): Promise<UnsubscribeResult>;
  respondCalendarInvite(input: {
    messageId: number;
    status: CalendarRsvpStatus;
  }): Promise<CalendarRsvpResult>;
  printThread(threadId: number): Promise<{ ok: boolean }>;
  searchThreads(query: string, accountId?: string | null): Promise<ThreadListItem[]>;
  searchRemoteThreads(
    query: string,
    accountId?: string | null,
  ): Promise<{ results: ThreadListItem[]; fetchedRemote: number; error?: string }>;
  getSettings(): Promise<AppSettings>;
  updateSettings(input: UpdateAppSettingsInput): Promise<AppSettings>;
  listAllowedImageSenders(): Promise<AllowedImageSender[]>;
  allowImageSender(address: string): Promise<AllowedImageSender[]>;
  revokeImageSender(address: string): Promise<AllowedImageSender[]>;
  capturePaperCutContext(): Promise<PaperCutContext>;
  submitPaperCutReport(input: SubmitPaperCutInput): Promise<SubmitPaperCutResult>;
  checkForUpdates(): Promise<UpdateCheckResult>;
  installUpdate(): Promise<InstallUpdateResult>;
  openUpdateUrl(url: string): Promise<{ ok: boolean; error?: string }>;
  getMessageDetail(messageId: number): Promise<MessageDetail | null>;
  openAttachment(attachmentId: number): Promise<{ ok: boolean; error?: string }>;
  saveAttachment(attachmentId: number): Promise<{ ok: boolean; path?: string; error?: string }>;
  extractAllThreads(): Promise<{ extracted: number }>;
  listAgentRules(): Promise<AgentRule[]>;
  previewAgentRule(prompt: string): Promise<AgentRulePreview>;
  createAgentRule(prompt: string): Promise<{ rule?: AgentRule; error?: string }>;
  toggleAgentRule(ruleId: number, enabled: boolean): Promise<AgentRule | null>;
  deleteAgentRule(ruleId: number): Promise<void>;
  runAgentRule(ruleId: number): Promise<AgentRuleRunResult>;
  askInbox(question: string, accountId?: string | null): Promise<AskInboxResult>;
  draftReply(threadId: number, instruction?: string): Promise<DraftReplyResult>;
  onThreadsChanged(listener: (accountId: string) => void): () => void;
  onSyncStatusChanged(listener: (status: SyncStatus) => void): () => void;
  onClassifierProgress(listener: (progress: ClassifierProgress) => void): () => void;
  onUpdateAvailable(listener: (info: UpdateCheckResult) => void): () => void;
  onOpenUpdatePromptRequested(listener: (info: UpdateCheckResult) => void): () => void;
  onUpdateProgress(listener: (progress: UpdateInstallProgress) => void): () => void;
  onLinkHoverChanged(listener: (url: string) => void): () => void;
  onFocusThreadRequested(listener: (threadId: number) => void): () => void;
  onMailtoRequested(listener: (payload: MailtoPayload) => void): () => void;
}
