import { contextBridge, ipcRenderer } from 'electron';
import {
  type ClassifierProgress,
  IPC_CHANNELS,
  type MailApi,
  type MailtoPayload,
  type SyncStatus,
  type UpdateCheckResult,
  type UpdateInstallProgress,
} from '../shared/ipc.js';

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const mailApi: MailApi = {
  getHealth: () => ipcRenderer.invoke(IPC_CHANNELS.getHealth),
  listStacks: () => ipcRenderer.invoke(IPC_CHANNELS.listStacks),
  listAccounts: () => ipcRenderer.invoke(IPC_CHANNELS.listAccounts),
  autodiscoverImap: (email, protonBridge) =>
    ipcRenderer.invoke(IPC_CHANNELS.autodiscoverImap, email, protonBridge),
  testImapConnection: (input) => ipcRenderer.invoke(IPC_CHANNELS.testImapConnection, input),
  addImapAccount: (input) => ipcRenderer.invoke(IPC_CHANNELS.addImapAccount, input),
  connectGmailAccount: (clientIdOverride) =>
    ipcRenderer.invoke(IPC_CHANNELS.connectGmailAccount, clientIdOverride),
  connectMicrosoftAccount: (clientIdOverride) =>
    ipcRenderer.invoke(IPC_CHANNELS.connectMicrosoftAccount, clientIdOverride),
  removeAccount: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.removeAccount, accountId),
  updateAccountSignature: (accountId, signature) =>
    ipcRenderer.invoke(IPC_CHANNELS.updateAccountSignature, accountId, signature),
  triggerSync: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.triggerSync, accountId),
  getSyncStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getSyncStatus),
  listInboxMessages: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.listInboxMessages, accountId),
  listInboxThreads: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.listInboxThreads, accountId),
  listStarredThreads: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.listStarredThreads, accountId),
  listFolderThreads: (folder, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.listFolderThreads, folder, accountId),
  getThreadDetail: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.getThreadDetail, threadId),
  moveSenderToBucket: (input) => ipcRenderer.invoke(IPC_CHANNELS.moveSenderToBucket, input),
  rerunClassifier: () => ipcRenderer.invoke(IPC_CHANNELS.rerunClassifier),
  cancelClassifier: () => ipcRenderer.invoke(IPC_CHANNELS.cancelClassifier),
  testAiClassifier: () => ipcRenderer.invoke(IPC_CHANNELS.testAiClassifier),
  archiveThreads: (threadIds) => ipcRenderer.invoke(IPC_CHANNELS.archiveThreads, threadIds),
  starThreads: (threadIds, starred, flagColor) =>
    ipcRenderer.invoke(IPC_CHANNELS.starThreads, threadIds, starred, flagColor),
  flagMessage: (messageId, flagged, flagColor) =>
    ipcRenderer.invoke(IPC_CHANNELS.flagMessage, messageId, flagged, flagColor),
  markThreadsRead: (threadIds, read) =>
    ipcRenderer.invoke(IPC_CHANNELS.markThreadsRead, threadIds, read),
  trashThreads: (threadIds) => ipcRenderer.invoke(IPC_CHANNELS.trashThreads, threadIds),
  markThreadsSpam: (threadIds) => ipcRenderer.invoke(IPC_CHANNELS.markThreadsSpam, threadIds),
  restoreThreadsToInbox: (threadIds) =>
    ipcRenderer.invoke(IPC_CHANNELS.restoreThreadsToInbox, threadIds),
  snoozeThreads: (threadIds, untilMs) =>
    ipcRenderer.invoke(IPC_CHANNELS.snoozeThreads, threadIds, untilMs),
  unsnoozeThreads: (threadIds) => ipcRenderer.invoke(IPC_CHANNELS.unsnoozeThreads, threadIds),
  emptyFolder: (folder, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.emptyFolder, folder, accountId),
  archiveStack: (stackKey, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.archiveStack, stackKey, accountId),
  markStackRead: (stackKey, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.markStackRead, stackKey, accountId),
  undoAction: (actionId) => ipcRenderer.invoke(IPC_CHANNELS.undoAction, actionId),
  getOutboxCount: () => ipcRenderer.invoke(IPC_CHANNELS.getOutboxCount),
  listDrafts: (accountId) => ipcRenderer.invoke(IPC_CHANNELS.listDrafts, accountId),
  saveDraft: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveDraft, input),
  deleteDraft: (draftId) => ipcRenderer.invoke(IPC_CHANNELS.deleteDraft, draftId),
  sendMail: (input) => ipcRenderer.invoke(IPC_CHANNELS.sendMail, input),
  pickAttachments: () => ipcRenderer.invoke(IPC_CHANNELS.pickAttachments),
  getReplyContext: (messageId, mode) =>
    ipcRenderer.invoke(IPC_CHANNELS.getReplyContext, messageId, mode),
  searchContacts: (query, limit) => ipcRenderer.invoke(IPC_CHANNELS.searchContacts, query, limit),
  unsubscribeMessage: (messageId) => ipcRenderer.invoke(IPC_CHANNELS.unsubscribeMessage, messageId),
  respondCalendarInvite: (input) => ipcRenderer.invoke(IPC_CHANNELS.respondCalendarInvite, input),
  printThread: (threadId) => ipcRenderer.invoke(IPC_CHANNELS.printThread, threadId),
  searchThreads: (query, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.searchThreads, query, accountId),
  searchRemoteThreads: (query, accountId) =>
    ipcRenderer.invoke(IPC_CHANNELS.searchRemoteThreads, query, accountId),
  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getSettings),
  updateSettings: (input) => ipcRenderer.invoke(IPC_CHANNELS.updateSettings, input),
  listAllowedImageSenders: () => ipcRenderer.invoke(IPC_CHANNELS.listAllowedImageSenders),
  allowImageSender: (address) => ipcRenderer.invoke(IPC_CHANNELS.allowImageSender, address),
  revokeImageSender: (address) => ipcRenderer.invoke(IPC_CHANNELS.revokeImageSender, address),
  capturePaperCutContext: () => ipcRenderer.invoke(IPC_CHANNELS.capturePaperCutContext),
  submitPaperCutReport: (input) => ipcRenderer.invoke(IPC_CHANNELS.submitPaperCutReport, input),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.installUpdate),
  openUpdateUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.openUpdateUrl, url),
  getMessageDetail: (messageId) => ipcRenderer.invoke(IPC_CHANNELS.getMessageDetail, messageId),
  openAttachment: (attachmentId) => ipcRenderer.invoke(IPC_CHANNELS.openAttachment, attachmentId),
  saveAttachment: (attachmentId) => ipcRenderer.invoke(IPC_CHANNELS.saveAttachment, attachmentId),
  extractAllThreads: () => ipcRenderer.invoke(IPC_CHANNELS.extractAllThreads),
  listAgentRules: () => ipcRenderer.invoke(IPC_CHANNELS.listAgentRules),
  previewAgentRule: (prompt) => ipcRenderer.invoke(IPC_CHANNELS.previewAgentRule, prompt),
  createAgentRule: (prompt) => ipcRenderer.invoke(IPC_CHANNELS.createAgentRule, prompt),
  toggleAgentRule: (ruleId, enabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.toggleAgentRule, ruleId, enabled),
  deleteAgentRule: (ruleId) => ipcRenderer.invoke(IPC_CHANNELS.deleteAgentRule, ruleId),
  runAgentRule: (ruleId) => ipcRenderer.invoke(IPC_CHANNELS.runAgentRule, ruleId),
  askInbox: (question, accountId) => ipcRenderer.invoke(IPC_CHANNELS.askInbox, question, accountId),
  draftReply: (threadId, instruction) =>
    ipcRenderer.invoke(IPC_CHANNELS.draftReply, threadId, instruction),
  onThreadsChanged: (listener) => subscribe<string>(IPC_CHANNELS.threadsChanged, listener),
  onSyncStatusChanged: (listener) =>
    subscribe<SyncStatus>(IPC_CHANNELS.syncStatusChanged, listener),
  onClassifierProgress: (listener) =>
    subscribe<ClassifierProgress>(IPC_CHANNELS.classifierProgress, listener),
  onUpdateAvailable: (listener) =>
    subscribe<UpdateCheckResult>(IPC_CHANNELS.updateAvailable, listener),
  onOpenUpdatePromptRequested: (listener) =>
    subscribe<UpdateCheckResult>(IPC_CHANNELS.openUpdatePromptRequested, listener),
  onUpdateProgress: (listener) =>
    subscribe<UpdateInstallProgress>(IPC_CHANNELS.updateProgress, listener),
  onLinkHoverChanged: (listener) => subscribe<string>(IPC_CHANNELS.linkHoverChanged, listener),
  onFocusThreadRequested: (listener) =>
    subscribe<number>(IPC_CHANNELS.focusThreadRequested, listener),
  onMailtoRequested: (listener) => subscribe<MailtoPayload>(IPC_CHANNELS.mailtoRequested, listener),
};

contextBridge.exposeInMainWorld('mail', mailApi);
