import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ImapProvider, type ImapProviderConfig, testImapConnection } from '../index.js';

interface MockMessage {
  uid: number;
  flags: Set<string>;
  date: Date;
  from: { name: string; mailbox: string; host: string };
  to: Array<{ name: string; mailbox: string; host: string }>;
  subject: string;
  messageId: string;
  inReplyTo?: string;
  extraHeaders?: Record<string, string | string[]>;
  hasAttachment?: boolean;
  rawSource: Buffer;
}

interface MockFolder {
  path: string;
  flags: string[];
  uidvalidity: number;
  nextUid: number;
  messages: MockMessage[];
}

interface FetchRecord {
  folder: string;
  uids: number[];
  itemsRaw: string;
}

interface ClientSession {
  socket: net.Socket;
  selectedFolder: string | null;
  idleTag: string | null;
}

function quoteImapString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function formatImapDate(date: Date): string {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const day = String(date.getUTCDate()).padStart(2, '0');
  const mon = months[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${day}-${mon}-${year} ${hh}:${mm}:${ss} +0000`;
}

function formatEnvelope(msg: MockMessage): string {
  const fromAddr = `((${quoteImapString(msg.from.name)} NIL ${quoteImapString(msg.from.mailbox)} ${quoteImapString(msg.from.host)}))`;
  const toAddr =
    msg.to.length > 0
      ? `(${msg.to
          .map(
            (addr) =>
              `(${quoteImapString(addr.name)} NIL ${quoteImapString(addr.mailbox)} ${quoteImapString(addr.host)})`,
          )
          .join('')})`
      : 'NIL';
  const inReplyTo = msg.inReplyTo ? quoteImapString(msg.inReplyTo) : 'NIL';
  return `(${quoteImapString(msg.date.toUTCString())} ${quoteImapString(msg.subject)} ${fromAddr} ${fromAddr} ${fromAddr} ${toAddr} NIL NIL ${inReplyTo} ${quoteImapString(msg.messageId)})`;
}

function formatBodyStructure(msg: MockMessage): string {
  if (msg.hasAttachment) {
    return `(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 64 2)("APPLICATION" "PDF" ("NAME" "report.pdf") NIL NIL "BASE64" 512 NIL ("ATTACHMENT" ("FILENAME" "report.pdf"))) "MIXED")`;
  }
  return `("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" ${msg.rawSource.length} 4)`;
}

function buildHeaderFieldsBuffer(msg: MockMessage, requestedFields: string[]): Buffer {
  const headerMap = new Map<string, string[]>();
  const add = (key: string, val: string) => {
    const lower = key.toLowerCase();
    const list = headerMap.get(lower) ?? [];
    list.push(val);
    headerMap.set(lower, list);
  };

  add('message-id', msg.messageId);
  if (msg.inReplyTo) {
    add('in-reply-to', msg.inReplyTo);
  }
  if (msg.extraHeaders) {
    for (const [key, val] of Object.entries(msg.extraHeaders)) {
      if (Array.isArray(val)) {
        for (const v of val) {
          add(key, v);
        }
      } else {
        add(key, val);
      }
    }
  }

  const lines: string[] = [];
  for (const field of requestedFields) {
    const values = headerMap.get(field.toLowerCase());
    if (values) {
      for (const value of values) {
        lines.push(`${field}: ${value}`);
      }
    }
  }
  return Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'utf8');
}

function parseUidSet(setExpr: string, allUids: number[]): number[] {
  if (allUids.length === 0) {
    return [];
  }
  const maxUid = allUids[allUids.length - 1];
  const matched = new Set<number>();

  for (const part of setExpr.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.includes(':')) {
      const [rawStart, rawEnd] = trimmed.split(':');
      const start = rawStart === '*' ? maxUid : Number(rawStart);
      const end = rawEnd === '*' ? maxUid : Number(rawEnd);
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      for (const uid of allUids) {
        if (uid >= lo && uid <= hi) {
          matched.add(uid);
        }
      }
    } else {
      const target = trimmed === '*' ? maxUid : Number(trimmed);
      if (allUids.includes(target)) {
        matched.add(target);
      }
    }
  }

  return [...matched].sort((a, b) => a - b);
}

function makeSimpleRfc822(subject: string, messageId: string, bodyText: string): Buffer {
  return Buffer.from(
    [
      'From: Alice <alice@example.com>',
      'To: Bob <bob@example.com>',
      `Subject: ${subject}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      '',
      bodyText,
      '',
    ].join('\r\n'),
    'utf8',
  );
}

class MockImapServer {
  private server: net.Server;
  private folders = new Map<string, MockFolder>();
  private sessions = new Set<ClientSession>();
  public fetchLog: FetchRecord[] = [];
  public idleConnectionsCount = 0;
  public port = 0;

  constructor() {
    this.folders.set('INBOX', {
      path: 'INBOX',
      flags: ['\\HasNoChildren'],
      uidvalidity: 1001,
      nextUid: 1,
      messages: [],
    });
    this.folders.set('Sent', {
      path: 'Sent',
      flags: ['\\HasNoChildren', '\\Sent'],
      uidvalidity: 2001,
      nextUid: 1,
      messages: [],
    });
    this.folders.set('Archive', {
      path: 'Archive',
      flags: ['\\HasNoChildren', '\\Archive'],
      uidvalidity: 3001,
      nextUid: 1,
      messages: [],
    });
    this.folders.set('Trash', {
      path: 'Trash',
      flags: ['\\HasNoChildren', '\\Trash'],
      uidvalidity: 4001,
      nextUid: 1,
      messages: [],
    });

    this.server = net.createServer((socket) => {
      this.handleConnection(socket);
    });
  }

  async start(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to bind mock IMAP server'));
          return;
        }
        this.port = addr.port;
        resolve(this.port);
      });
    });
  }

  async stop(): Promise<void> {
    for (const session of [...this.sessions]) {
      session.socket.destroy();
    }
    this.sessions.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  appendMessage(
    folderPath: string,
    opts: Partial<Omit<MockMessage, 'uid'>> & { subject: string },
  ): MockMessage {
    const folder = this.folders.get(folderPath);
    if (!folder) {
      throw new Error(`Unknown folder: ${folderPath}`);
    }
    const uid = folder.nextUid++;
    const messageId = opts.messageId ?? `<msg-${folderPath.toLowerCase()}-${uid}@example.com>`;
    const rawSource =
      opts.rawSource ?? makeSimpleRfc822(opts.subject, messageId, `Body for ${opts.subject}`);
    const msg: MockMessage = {
      uid,
      flags: opts.flags ? new Set(opts.flags) : new Set<string>(),
      date: opts.date ?? new Date(),
      from: opts.from ?? { name: 'Alice', mailbox: 'alice', host: 'example.com' },
      to: opts.to ?? [{ name: 'Bob', mailbox: 'bob', host: 'example.com' }],
      subject: opts.subject,
      messageId,
      inReplyTo: opts.inReplyTo,
      extraHeaders: opts.extraHeaders,
      hasAttachment: opts.hasAttachment ?? false,
      rawSource,
    };
    folder.messages.push(msg);

    // Push * N EXISTS to any idling clients watching this folder.
    for (const session of this.sessions) {
      if (session.selectedFolder === folderPath && session.idleTag) {
        session.socket.write(`* ${folder.messages.length} EXISTS\r\n`);
      }
    }

    return msg;
  }

  setMessageFlags(folderPath: string, uid: number, flags: string[]): void {
    const folder = this.folders.get(folderPath);
    const msg = folder?.messages.find((m) => m.uid === uid);
    if (!msg) {
      throw new Error(`Message ${folderPath}:${uid} not found`);
    }
    msg.flags = new Set(flags);
  }

  deleteMessage(folderPath: string, uid: number): void {
    const folder = this.folders.get(folderPath);
    if (!folder) {
      throw new Error(`Unknown folder: ${folderPath}`);
    }
    folder.messages = folder.messages.filter((m) => m.uid !== uid);
  }

  resetUidValidity(folderPath: string, newUidValidity: number): void {
    const folder = this.folders.get(folderPath);
    if (!folder) {
      throw new Error(`Unknown folder: ${folderPath}`);
    }
    folder.uidvalidity = newUidValidity;
    folder.nextUid = 1;
    folder.messages = [];
  }

  destroyActiveIdleSockets(): number {
    let destroyed = 0;
    for (const session of [...this.sessions]) {
      if (session.idleTag !== null) {
        session.socket.destroy();
        destroyed += 1;
      }
    }
    return destroyed;
  }

  hasActiveIdleSession(folderPath = 'INBOX'): boolean {
    for (const session of this.sessions) {
      if (session.selectedFolder === folderPath && session.idleTag !== null) {
        return true;
      }
    }
    return false;
  }

  private handleConnection(socket: net.Socket): void {
    const session: ClientSession = {
      socket,
      selectedFolder: null,
      idleTag: null,
    };
    this.sessions.add(session);

    socket.on('close', () => {
      this.sessions.delete(session);
    });
    socket.on('error', () => {
      this.sessions.delete(session);
    });

    socket.write('* OK [CAPABILITY IMAP4rev1 UIDPLUS IDLE LITERAL+] Mock IMAP4rev1 ready\r\n');

    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx = buffer.indexOf('\r\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        this.handleLine(session, line);
        idx = buffer.indexOf('\r\n');
      }
    });
  }

  private handleLine(session: ClientSession, line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    if (session.idleTag !== null) {
      if (trimmed.toUpperCase() === 'DONE') {
        const tag = session.idleTag;
        session.idleTag = null;
        session.socket.write(`${tag} OK IDLE terminated\r\n`);
      }
      return;
    }

    const firstSpace = trimmed.indexOf(' ');
    if (firstSpace === -1) {
      return;
    }
    const tag = trimmed.slice(0, firstSpace);
    const rest = trimmed.slice(firstSpace + 1).trim();
    const secondSpace = rest.indexOf(' ');
    const command = (secondSpace === -1 ? rest : rest.slice(0, secondSpace)).toUpperCase();
    const args = secondSpace === -1 ? '' : rest.slice(secondSpace + 1).trim();

    switch (command) {
      case 'CAPABILITY':
        session.socket.write('* CAPABILITY IMAP4rev1 UIDPLUS IDLE LITERAL+\r\n');
        session.socket.write(`${tag} OK CAPABILITY completed\r\n`);
        break;
      case 'LOGIN':
        session.socket.write(
          `${tag} OK [CAPABILITY IMAP4rev1 UIDPLUS IDLE LITERAL+] LOGIN completed\r\n`,
        );
        break;
      case 'LIST':
        if (args === '"" ""') {
          session.socket.write('* LIST (\\Noselect) "/" ""\r\n');
        } else {
          for (const folder of this.folders.values()) {
            session.socket.write(
              `* LIST (${folder.flags.join(' ')}) "/" ${quoteImapString(folder.path)}\r\n`,
            );
          }
        }
        session.socket.write(`${tag} OK LIST completed\r\n`);
        break;
      case 'LSUB':
        for (const folder of this.folders.values()) {
          session.socket.write(
            `* LSUB (${folder.flags.join(' ')}) "/" ${quoteImapString(folder.path)}\r\n`,
          );
        }
        session.socket.write(`${tag} OK LSUB completed\r\n`);
        break;
      case 'SELECT':
      case 'EXAMINE': {
        const mailboxName = args.replace(/^"|"$/g, '');
        const folder = this.folders.get(mailboxName);
        if (!folder) {
          session.socket.write(`${tag} NO Mailbox does not exist\r\n`);
          break;
        }
        session.selectedFolder = folder.path;
        session.socket.write(`* ${folder.messages.length} EXISTS\r\n`);
        session.socket.write('* 0 RECENT\r\n');
        session.socket.write('* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n');
        session.socket.write(
          '* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*)] Flags permitted\r\n',
        );
        session.socket.write(`* OK [UIDVALIDITY ${folder.uidvalidity}] UIDs valid\r\n`);
        session.socket.write(`* OK [UIDNEXT ${folder.nextUid}] Predicted next UID\r\n`);
        session.socket.write(`${tag} OK [READ-WRITE] ${command} completed\r\n`);
        break;
      }
      case 'UID':
        this.handleUidCommand(session, tag, args);
        break;
      case 'IDLE':
        session.idleTag = tag;
        this.idleConnectionsCount += 1;
        session.socket.write('+ idling\r\n');
        break;
      case 'NOOP':
        session.socket.write(`${tag} OK NOOP completed\r\n`);
        break;
      case 'CLOSE':
        session.selectedFolder = null;
        session.socket.write(`${tag} OK CLOSE completed\r\n`);
        break;
      case 'LOGOUT':
        session.socket.write('* BYE Mock IMAP4rev1 logging out\r\n');
        session.socket.write(`${tag} OK LOGOUT completed\r\n`);
        session.socket.end();
        break;
      default:
        session.socket.write(`${tag} BAD Unsupported command ${command}\r\n`);
        break;
    }
  }

  private handleUidCommand(session: ClientSession, tag: string, args: string): void {
    const folder = session.selectedFolder ? this.folders.get(session.selectedFolder) : undefined;
    if (!folder) {
      session.socket.write(`${tag} NO No mailbox selected\r\n`);
      return;
    }

    const spaceIdx = args.indexOf(' ');
    const subCommand = (spaceIdx === -1 ? args : args.slice(0, spaceIdx)).toUpperCase();
    const subArgs = spaceIdx === -1 ? '' : args.slice(spaceIdx + 1).trim();

    if (subCommand === 'SEARCH') {
      const uids = this.evaluateSearch(folder, subArgs);
      session.socket.write(uids.length > 0 ? `* SEARCH ${uids.join(' ')}\r\n` : '* SEARCH\r\n');
      session.socket.write(`${tag} OK UID SEARCH completed\r\n`);
      return;
    }

    if (subCommand === 'FETCH') {
      const fetchSpace = subArgs.indexOf(' ');
      if (fetchSpace === -1) {
        session.socket.write(`${tag} BAD Invalid FETCH\r\n`);
        return;
      }
      const setExpr = subArgs.slice(0, fetchSpace).trim();
      const itemsRaw = subArgs.slice(fetchSpace + 1).trim();
      const allUids = folder.messages.map((m) => m.uid);
      const targetUids = parseUidSet(setExpr, allUids);

      this.fetchLog.push({
        folder: folder.path,
        uids: targetUids,
        itemsRaw,
      });

      const itemsUpper = itemsRaw.toUpperCase();
      const headerFieldsMatch = /BODY\.PEEK\[HEADER\.FIELDS\s+\(([^)]+)\)\]/i.exec(itemsRaw);
      const wantsFullBody = /BODY\.PEEK\[\](?!\.)/i.test(itemsRaw);

      for (const uid of targetUids) {
        const seqIndex = folder.messages.findIndex((m) => m.uid === uid);
        if (seqIndex === -1) {
          continue;
        }
        const msg = folder.messages[seqIndex];
        const seq = seqIndex + 1;
        const parts: Buffer[] = [];

        parts.push(Buffer.from(`UID ${msg.uid}`, 'utf8'));

        if (itemsUpper.includes('FLAGS')) {
          parts.push(Buffer.from(`FLAGS (${Array.from(msg.flags).join(' ')})`, 'utf8'));
        }
        if (itemsUpper.includes('RFC822.SIZE')) {
          parts.push(Buffer.from(`RFC822.SIZE ${msg.rawSource.length}`, 'utf8'));
        }
        if (itemsUpper.includes('INTERNALDATE')) {
          parts.push(Buffer.from(`INTERNALDATE "${formatImapDate(msg.date)}"`, 'utf8'));
        }
        if (itemsUpper.includes('ENVELOPE')) {
          parts.push(Buffer.from(`ENVELOPE ${formatEnvelope(msg)}`, 'utf8'));
        }
        if (itemsUpper.includes('BODYSTRUCTURE')) {
          parts.push(Buffer.from(`BODYSTRUCTURE ${formatBodyStructure(msg)}`, 'utf8'));
        }
        if (headerFieldsMatch) {
          const rawFieldList = headerFieldsMatch[1].trim();
          const fieldNames = rawFieldList.split(/\s+/).filter(Boolean);
          const headerBuf = buildHeaderFieldsBuffer(msg, fieldNames);
          parts.push(
            Buffer.concat([
              Buffer.from(
                `BODY[HEADER.FIELDS (${rawFieldList})] {${headerBuf.length}}\r\n`,
                'utf8',
              ),
              headerBuf,
            ]),
          );
        }
        if (wantsFullBody) {
          parts.push(
            Buffer.concat([
              Buffer.from(`BODY[] {${msg.rawSource.length}}\r\n`, 'utf8'),
              msg.rawSource,
            ]),
          );
        }

        const joined = joinBuffers(parts, Buffer.from(' ', 'utf8'));
        session.socket.write(
          Buffer.concat([
            Buffer.from(`* ${seq} FETCH (`, 'utf8'),
            joined,
            Buffer.from(')\r\n', 'utf8'),
          ]),
        );
      }

      session.socket.write(`${tag} OK UID FETCH completed\r\n`);
      return;
    }

    session.socket.write(`${tag} BAD Unsupported UID command ${subCommand}\r\n`);
  }

  private evaluateSearch(folder: MockFolder, criteria: string): number[] {
    let candidates = [...folder.messages];

    const uidMatch = /\bUID\s+([^\s)]+)/i.exec(criteria);
    if (uidMatch) {
      const allUids = folder.messages.map((m) => m.uid);
      const allowed = new Set(parseUidSet(uidMatch[1], allUids));
      candidates = candidates.filter((m) => allowed.has(m.uid));
    }

    const sinceMatch = /\bSINCE\s+"?(\d{1,2}-[A-Za-z]{3}-\d{4})"?/i.exec(criteria);
    if (sinceMatch) {
      const sinceMs = Date.parse(`${sinceMatch[1]} 00:00:00 UTC`);
      if (!Number.isNaN(sinceMs)) {
        candidates = candidates.filter((m) => m.date.getTime() >= sinceMs);
      }
    }

    return candidates.map((m) => m.uid).sort((a, b) => a - b);
  }
}

function joinBuffers(buffers: Buffer[], sep: Buffer): Buffer {
  if (buffers.length === 0) {
    return Buffer.alloc(0);
  }
  const interleaved: Buffer[] = [];
  for (let i = 0; i < buffers.length; i++) {
    if (i > 0) {
      interleaved.push(sep);
    }
    interleaved.push(buffers[i]);
  }
  return Buffer.concat(interleaved);
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

function makeConfig(port: number): ImapProviderConfig {
  return {
    email: 'bob@example.com',
    password: 'secret-password',
    imapHost: '127.0.0.1',
    imapPort: port,
    smtpHost: '127.0.0.1',
    smtpPort: 1025,
    tlsMode: 'proton-bridge',
  };
}

describe('ImapProvider integration (mock IMAP4rev1 server)', () => {
  let server: MockImapServer | null = null;
  let provider: ImapProvider | null = null;

  afterEach(async () => {
    if (provider) {
      await provider.disconnect();
      provider = null;
    }
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it('syncs 250 messages in batches during initialSync and returns accurate SyncState', async () => {
    server = new MockImapServer();
    const port = await server.start();

    const now = Date.now();
    for (let i = 1; i <= 250; i++) {
      server.appendMessage('INBOX', {
        subject: `Message #${i}`,
        date: new Date(now - (250 - i) * 60_000),
        flags: i % 2 === 0 ? new Set(['\\Seen']) : new Set(),
        hasAttachment: i === 1,
        extraHeaders: {
          'list-id': 'updates.example.com',
          'list-unsubscribe': '<mailto:unsub@example.com>',
          received: ['from mx1.example.com', 'from mx2.example.com'],
        },
      });
    }
    server.appendMessage('Sent', {
      subject: 'Sent Hello',
      date: new Date(now),
      flags: new Set(['\\Seen']),
    });

    const connTest = await testImapConnection(makeConfig(port));
    expect(connTest).toEqual({ ok: true, folderCount: 4 });

    provider = new ImapProvider(makeConfig(port));
    await provider.connect();

    const batchSizes: number[] = [];
    const syncedInbox: string[] = [];
    let firstMsgHeaders: Record<string, string | string[]> | undefined;
    let firstMsgHasAttachments = false;

    const state = await provider.initialSync({ sinceDays: 30 }, (batch) => {
      batchSizes.push(batch.length);
      for (const msg of batch) {
        if (msg.folderRemoteId === 'INBOX') {
          syncedInbox.push(msg.remoteId);
          if (msg.uid === 1) {
            firstMsgHeaders = msg.headers;
            firstMsgHasAttachments = msg.hasAttachments;
          }
        }
      }
    });

    // 250 INBOX messages split into 100 + 100 + 50, plus 1 Sent message batch
    expect(batchSizes).toEqual([100, 100, 50, 1]);
    expect(syncedInbox).toHaveLength(250);
    expect(firstMsgHasAttachments).toBe(true);
    expect(firstMsgHeaders?.['list-id']).toBe('updates.example.com');
    expect(firstMsgHeaders?.['list-unsubscribe']).toBe('<mailto:unsub@example.com>');
    expect(firstMsgHeaders?.received).toEqual(['from mx1.example.com', 'from mx2.example.com']);

    expect(state.folders?.INBOX).toEqual({
      uidvalidity: 1001,
      lastUid: 250,
      knownUids: Array.from({ length: 250 }, (_, idx) => idx + 1),
    });
    expect(state.folders?.Sent).toEqual({
      uidvalidity: 2001,
      lastUid: 1,
      knownUids: [1],
    });
  });

  it('picks up newly appended messages, flag changes, and deletes in incrementalSync without re-downloading existing metadata', async () => {
    server = new MockImapServer();
    const port = await server.start();

    server.appendMessage('INBOX', { subject: 'Existing 1', flags: new Set() });
    server.appendMessage('INBOX', { subject: 'Existing 2', flags: new Set(['\\Seen']) });
    server.appendMessage('INBOX', { subject: 'Existing 3', flags: new Set() });

    provider = new ImapProvider(makeConfig(port));
    await provider.connect();

    const state1 = await provider.initialSync({ sinceDays: 30 }, () => {});

    // Clear server fetch log before incrementalSync so we can verify exact IMAP commands.
    server.fetchLog = [];

    // Mutate server state: star & mark read UID 1, delete UID 2, append UID 4.
    server.setMessageFlags('INBOX', 1, ['\\Seen', '\\Flagged']);
    server.deleteMessage('INBOX', 2);
    server.appendMessage('INBOX', { subject: 'Brand New 4', flags: new Set() });

    const { changes, state: state2 } = await provider.incrementalSync(state1);

    expect(changes).toContainEqual({
      type: 'flags',
      remoteId: 'INBOX:1',
      isRead: true,
      isStarred: true,
      flags: ['\\Seen', '\\Flagged'],
    });
    expect(changes).toContainEqual({
      type: 'delete',
      remoteId: 'INBOX:2',
      folderRemoteId: 'INBOX',
    });

    const upserts = changes.filter((c) => c.type === 'upsert');
    expect(upserts).toHaveLength(1);
    expect(upserts[0].type === 'upsert' && upserts[0].message.remoteId).toBe('INBOX:4');
    expect(upserts[0].type === 'upsert' && upserts[0].message.subject).toBe('Brand New 4');

    // Verify existing UIDs (1, 3) were NEVER fetched for ENVELOPE or HEADER.FIELDS during incrementalSync.
    const metadataFetches = server.fetchLog.filter(
      (entry) =>
        entry.folder === 'INBOX' &&
        (entry.itemsRaw.toUpperCase().includes('ENVELOPE') ||
          entry.itemsRaw.toUpperCase().includes('HEADER.FIELDS')),
    );
    expect(metadataFetches).toHaveLength(1);
    expect(metadataFetches[0].uids).toEqual([4]);

    expect(state2.folders?.INBOX).toEqual({
      uidvalidity: 1001,
      lastUid: 4,
      knownUids: [1, 3, 4],
    });
  });

  it('emits folder_resync with updated uidvalidity when UIDVALIDITY changes', async () => {
    server = new MockImapServer();
    const port = await server.start();

    server.appendMessage('INBOX', { subject: 'Old Era 1' });
    server.appendMessage('INBOX', { subject: 'Old Era 2' });

    provider = new ImapProvider(makeConfig(port));
    await provider.connect();

    const state1 = await provider.initialSync({ sinceDays: 30 }, () => {});
    expect(state1.folders?.INBOX?.uidvalidity).toBe(1001);

    // Simulate mailbox rebuild with new UIDVALIDITY.
    server.resetUidValidity('INBOX', 9999);
    server.appendMessage('INBOX', { subject: 'New Era 1' });

    const { changes, state: state2 } = await provider.incrementalSync(state1);

    const resync = changes.find((c) => c.type === 'folder_resync' && c.folderRemoteId === 'INBOX');
    expect(resync).toBeDefined();
    expect(resync?.type === 'folder_resync' && resync.messages).toHaveLength(1);
    expect(resync?.type === 'folder_resync' && resync.messages[0].subject).toBe('New Era 1');
    expect(state2.folders?.INBOX).toEqual({
      uidvalidity: 9999,
      lastUid: 1,
      knownUids: [1],
    });
  });

  it('fires onChange via IDLE on * N EXISTS and reconnects automatically after socket destruction', async () => {
    server = new MockImapServer();
    const port = await server.start();

    server.appendMessage('INBOX', { subject: 'Initial Mail' });

    provider = new ImapProvider(makeConfig(port), {
      reconnectBaseMs: 50,
      reconnectMaxMs: 200,
    });

    let changeCount = 0;
    const unsubscribe = provider.watch(() => {
      changeCount += 1;
    });

    try {
      // Wait for first IDLE session to enter idling state on INBOX.
      await waitFor(() => server?.hasActiveIdleSession('INBOX') === true);
      expect(server.idleConnectionsCount).toBe(1);

      // Push a new message -> server sends * 2 EXISTS -> onChange fires.
      server.appendMessage('INBOX', { subject: 'Live Push 1' });
      await waitFor(() => changeCount >= 1);
      expect(changeCount).toBe(1);

      // Forcefully destroy the IDLE TCP socket to simulate a network drop.
      const destroyed = server.destroyActiveIdleSockets();
      expect(destroyed).toBe(1);

      // Wait for exponential backoff reconnect to establish a second IDLE session.
      // Reconnecting also triggers onChange so mail missed during disconnect is synced.
      await waitFor(
        () =>
          (server?.idleConnectionsCount ?? 0) >= 2 &&
          server?.hasActiveIdleSession('INBOX') === true &&
          changeCount >= 2,
      );
      const countAfterReconnect = changeCount;

      // Push another message on the reconnected IDLE session -> onChange fires again.
      server.appendMessage('INBOX', { subject: 'Live Push 2' });
      await waitFor(() => changeCount > countAfterReconnect);
      expect(changeCount).toBe(countAfterReconnect + 1);
    } finally {
      unsubscribe();
    }
  });

  it('parses multipart MIME email with HTML, text, inline cid image, and regular attachment in fetchBody/fetchAttachment', async () => {
    server = new MockImapServer();
    const port = await server.start();

    const inlinePngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02,
    ]);
    const attachmentBytes = Buffer.from('Hello attachment payload!', 'utf8');

    const rawMime = Buffer.from(
      [
        'From: Alice <alice@example.com>',
        'To: Bob <bob@example.com>',
        'Subject: Multipart Demo',
        'Message-ID: <multipart-1@example.com>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="MIXED_BOUNDARY"',
        '',
        '--MIXED_BOUNDARY',
        'Content-Type: multipart/related; boundary="RELATED_BOUNDARY"',
        '',
        '--RELATED_BOUNDARY',
        'Content-Type: multipart/alternative; boundary="ALT_BOUNDARY"',
        '',
        '--ALT_BOUNDARY',
        'Content-Type: text/plain; charset="utf-8"',
        '',
        'Plain text greeting.',
        '--ALT_BOUNDARY',
        'Content-Type: text/html; charset="utf-8"',
        '',
        '<html><body><p>Hello <b>HTML</b></p><img src="cid:logo@example.com" /></body></html>',
        '--ALT_BOUNDARY--',
        '--RELATED_BOUNDARY',
        'Content-Type: image/png; name="logo.png"',
        'Content-Transfer-Encoding: base64',
        'Content-Disposition: inline; filename="logo.png"',
        'Content-ID: <logo@example.com>',
        '',
        inlinePngBytes.toString('base64'),
        '--RELATED_BOUNDARY--',
        '--MIXED_BOUNDARY',
        'Content-Type: text/plain; name="notes.txt"',
        'Content-Transfer-Encoding: base64',
        'Content-Disposition: attachment; filename="notes.txt"',
        '',
        attachmentBytes.toString('base64'),
        '--MIXED_BOUNDARY--',
        '',
      ].join('\r\n'),
      'utf8',
    );

    server.appendMessage('INBOX', {
      subject: 'Multipart Demo',
      messageId: '<multipart-1@example.com>',
      hasAttachment: true,
      rawSource: rawMime,
    });

    provider = new ImapProvider(makeConfig(port));
    await provider.connect();

    const parsed = await provider.fetchBody('INBOX:1');

    expect(parsed.bodyText?.trim()).toBe('Plain text greeting.');
    expect(parsed.bodyHtml).toContain('<b>HTML</b>');
    expect(parsed.bodyHtml).toContain('cid:logo@example.com');

    expect(parsed.attachments).toHaveLength(2);
    expect(parsed.attachments[0].partId).toBe('att-0');
    expect(parsed.attachments[0].filename).toBe('logo.png');
    expect(parsed.attachments[0].mime).toBe('image/png');
    expect(parsed.attachments[0].contentId).toBe('logo@example.com');

    expect(parsed.attachments[1].partId).toBe('att-1');
    expect(parsed.attachments[1].filename).toBe('notes.txt');
    expect(parsed.attachments[1].mime).toBe('text/plain');
    expect(parsed.attachments[1].contentId).toBeNull();

    expect(parsed.cidMap['logo@example.com']).toBe(
      `data:image/png;base64,${inlinePngBytes.toString('base64')}`,
    );

    const downloadedAttachment = await provider.fetchAttachment('INBOX:1', 'att-1');
    expect(downloadedAttachment.equals(attachmentBytes)).toBe(true);
  });

  it('rejects tlsMode proton-bridge for any non-localhost host', async () => {
    const remoteConfig: ImapProviderConfig = {
      email: 'alice@example.com',
      password: 'secret',
      imapHost: 'imap.example.com',
      imapPort: 1143,
      smtpHost: 'smtp.example.com',
      smtpPort: 1025,
      tlsMode: 'proton-bridge',
    };

    expect(() => new ImapProvider(remoteConfig)).toThrow(/proton-bridge/i);
    await expect(testImapConnection(remoteConfig)).rejects.toThrow(/proton-bridge/i);

    // Localhost variants are accepted at construction time.
    expect(() => new ImapProvider({ ...remoteConfig, imapHost: '127.0.0.1' })).not.toThrow();
    expect(() => new ImapProvider({ ...remoteConfig, imapHost: 'localhost' })).not.toThrow();
  });
});
