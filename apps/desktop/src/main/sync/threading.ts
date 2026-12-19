export interface ThreadableMessage {
  id: number;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string;
  date: number;
  fromAddr: string;
  fromName: string;
}

export interface ComputedThread {
  key: string;
  messageIds: number[];
  subject: string;
  lastDate: number;
  participants: Array<{ name: string; address: string }>;
}

const SUBJECT_PREFIX_RE =
  /^(?:\s*(?:re|fwd|fw|aw|wg|antwort|sv)(?:\s*(?:\[\d+\]|\(\d+\)))?\s*:\s*)+/i;
const MS_PER_DAY = 86_400_000;

export function normalizeSubject(subject: string): string {
  const collapsed = subject.replace(/\s+/g, ' ').trim();
  const stripped = collapsed.replace(SUBJECT_PREFIX_RE, '').trim();
  return stripped.toLowerCase();
}

export function normalizeMessageId(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const angleMatch = trimmed.match(/<([^<>]*)>/);
  const inner = (angleMatch ? angleMatch[1] : trimmed.replace(/[<>]/g, '')).trim().toLowerCase();
  if (!inner) {
    return null;
  }
  return `<${inner}>`;
}

function extractMessageIds(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const results: string[] = [];
  const angleMatches = trimmed.match(/<[^<>]+>/g);
  if (angleMatches && angleMatches.length > 0) {
    for (const token of angleMatches) {
      const normalized = normalizeMessageId(token);
      if (normalized) {
        results.push(normalized);
      }
    }
    return results;
  }
  for (const token of trimmed.split(/\s+/)) {
    const normalized = normalizeMessageId(token);
    if (normalized) {
      results.push(normalized);
    }
  }
  return results;
}

interface Container {
  id: string;
  messages: ThreadableMessage[];
  parent: Container | null;
  children: Container[];
}

function hasAncestor(node: Container, target: Container): boolean {
  let curr: Container | null = node;
  while (curr !== null) {
    if (curr === target) {
      return true;
    }
    curr = curr.parent;
  }
  return false;
}

function attachChild(parent: Container, child: Container): void {
  if (parent === child || child.parent === parent) {
    return;
  }
  if (hasAncestor(parent, child)) {
    return;
  }
  if (child.parent) {
    const idx = child.parent.children.indexOf(child);
    if (idx !== -1) {
      child.parent.children.splice(idx, 1);
    }
  }
  child.parent = parent;
  parent.children.push(child);
}

function pruneEmptyContainers(roots: Container[]): Container[] {
  const result: Container[] = [];

  const pruneChildren = (container: Container): void => {
    const nextChildren: Container[] = [];
    for (const child of container.children) {
      pruneChildren(child);
      if (child.messages.length === 0) {
        if (child.children.length === 0) {
          continue;
        }
        // Promote grandchildren into container.
        for (const grand of child.children) {
          grand.parent = container;
          nextChildren.push(grand);
        }
      } else {
        nextChildren.push(child);
      }
    }
    container.children = nextChildren;
  };

  for (const root of roots) {
    pruneChildren(root);
    if (root.messages.length === 0) {
      if (root.children.length === 0) {
        continue;
      }
      if (root.children.length === 1) {
        const onlyChild = root.children[0];
        onlyChild.parent = null;
        result.push(onlyChild);
      } else {
        // Keep phantom root with >= 2 children so sibling replies stay grouped.
        result.push(root);
      }
    } else {
      result.push(root);
    }
  }

  return result;
}

function collectMessages(root: Container): ThreadableMessage[] {
  const out: ThreadableMessage[] = [];
  const stack: Container[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) {
      continue;
    }
    for (const msg of node.messages) {
      out.push(msg);
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      stack.push(node.children[i]);
    }
  }
  return out;
}

function compareMessages(a: ThreadableMessage, b: ThreadableMessage): number {
  return a.date - b.date || a.id - b.id;
}

interface ThreadGroup {
  messages: ThreadableMessage[];
  rootMessage: ThreadableMessage;
  normSubject: string;
  minDate: number;
  maxDate: number;
}

function isMergeableSubject(normSubject: string): boolean {
  return normSubject.length > 0 && normSubject !== '(no subject)';
}

function pickThreadSubject(
  rootMessage: ThreadableMessage,
  sortedMessages: ThreadableMessage[],
): string {
  const rootSubj = rootMessage.subject.trim();
  if (rootSubj.length > 0) {
    return rootSubj;
  }
  for (const msg of sortedMessages) {
    const trimmed = msg.subject.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return '';
}

function pickNormalizedSubject(
  rootMessage: ThreadableMessage,
  sortedMessages: ThreadableMessage[],
): string {
  const rootNorm = normalizeSubject(rootMessage.subject);
  if (isMergeableSubject(rootNorm)) {
    return rootNorm;
  }
  for (const msg of sortedMessages) {
    const norm = normalizeSubject(msg.subject);
    if (isMergeableSubject(norm)) {
      return norm;
    }
  }
  return rootNorm;
}

export function computeJwzThreads(
  messages: ThreadableMessage[],
  subjectWindowDays = 30,
): ComputedThread[] {
  if (messages.length === 0) {
    return [];
  }

  // Sort deterministically before building containers so linking order is reproducible.
  const orderedInput = [...messages].sort(compareMessages);

  const idTable = new Map<string, Container>();
  const allContainers: Container[] = [];

  const getOrCreateContainer = (id: string): Container => {
    const existing = idTable.get(id);
    if (existing) {
      return existing;
    }
    const created: Container = { id, messages: [], parent: null, children: [] };
    idTable.set(id, created);
    allContainers.push(created);
    return created;
  };

  // Step 1 & 2: Populate containers and link References / In-Reply-To parent chains.
  for (const msg of orderedInput) {
    const msgId = normalizeMessageId(msg.rfcMessageId);
    let container: Container;
    if (msgId) {
      container = getOrCreateContainer(msgId);
    } else {
      container = { id: `__synthetic__:${msg.id}`, messages: [], parent: null, children: [] };
      allContainers.push(container);
    }
    container.messages.push(msg);

    const refChain: string[] = [];
    const seen = new Set<string>();
    for (const rawRef of msg.references) {
      for (const refId of extractMessageIds(rawRef)) {
        if (refId !== msgId && !seen.has(refId)) {
          seen.add(refId);
          refChain.push(refId);
        }
      }
    }
    if (msg.inReplyTo) {
      for (const replyId of extractMessageIds(msg.inReplyTo)) {
        if (replyId !== msgId && !seen.has(replyId)) {
          seen.add(replyId);
          refChain.push(replyId);
        }
      }
    }

    if (refChain.length === 0) {
      continue;
    }

    let prev: Container | null = null;
    for (const refId of refChain) {
      const refContainer = getOrCreateContainer(refId);
      if (prev !== null && refContainer.parent === null && !hasAncestor(prev, refContainer)) {
        attachChild(prev, refContainer);
      }
      prev = refContainer;
    }

    if (prev !== null && !hasAncestor(prev, container)) {
      attachChild(prev, container);
    }
  }

  // Step 3: Collect root containers and prune empty containers.
  const initialRoots = allContainers.filter((c) => c.parent === null);
  const prunedRoots = pruneEmptyContainers(initialRoots);

  const initialGroups: ThreadGroup[] = [];
  for (const root of prunedRoots) {
    const collected = collectMessages(root);
    if (collected.length === 0) {
      continue;
    }
    collected.sort(compareMessages);
    const rootMessage =
      root.messages.length > 0 ? [...root.messages].sort(compareMessages)[0] : collected[0];
    const normSubject = pickNormalizedSubject(rootMessage, collected);
    initialGroups.push({
      messages: collected,
      rootMessage,
      normSubject,
      minDate: collected[0].date,
      maxDate: collected[collected.length - 1].date,
    });
  }

  // Step 4: Subject fallback merge within subjectWindowDays for non-empty non-placeholder subjects.
  const windowMs = subjectWindowDays * MS_PER_DAY;
  const bySubject = new Map<string, ThreadGroup[]>();
  const finalGroups: ThreadGroup[] = [];

  for (const group of initialGroups) {
    if (!isMergeableSubject(group.normSubject)) {
      finalGroups.push(group);
      continue;
    }
    const list = bySubject.get(group.normSubject);
    if (list) {
      list.push(group);
    } else {
      bySubject.set(group.normSubject, [group]);
    }
  }

  for (const groups of bySubject.values()) {
    groups.sort((a, b) => a.minDate - b.minDate || a.messages[0].id - b.messages[0].id);

    let current = groups[0];
    for (let i = 1; i < groups.length; i += 1) {
      const next = groups[i];
      const nextIsReplyOrForward = SUBJECT_PREFIX_RE.test(next.rootMessage.subject);
      if (nextIsReplyOrForward && next.minDate - current.maxDate <= windowMs) {
        const mergedMessages = [...current.messages, ...next.messages].sort(compareMessages);
        // Prefer the chronologically earlier group's rootMessage.
        const rootMessage =
          compareMessages(current.rootMessage, next.rootMessage) <= 0
            ? current.rootMessage
            : next.rootMessage;
        current = {
          messages: mergedMessages,
          rootMessage,
          normSubject: current.normSubject,
          minDate: Math.min(current.minDate, next.minDate),
          maxDate: Math.max(current.maxDate, next.maxDate),
        };
      } else {
        finalGroups.push(current);
        current = next;
      }
    }
    finalGroups.push(current);
  }

  // Step 5: Materialize ComputedThread entries sorted by lastDate DESC.
  const threads: ComputedThread[] = finalGroups.map((group) => {
    const sorted = group.messages;
    const subject = pickThreadSubject(group.rootMessage, sorted);
    const lastDate = sorted[sorted.length - 1].date;

    const participants: Array<{ name: string; address: string }> = [];
    const seenAddr = new Map<string, number>();
    for (const msg of sorted) {
      const lower = msg.fromAddr.trim().toLowerCase();
      if (!lower) {
        continue;
      }
      const existingIdx = seenAddr.get(lower);
      if (existingIdx === undefined) {
        seenAddr.set(lower, participants.length);
        participants.push({ name: msg.fromName.trim(), address: lower });
      } else if (!participants[existingIdx].name && msg.fromName.trim()) {
        participants[existingIdx] = { name: msg.fromName.trim(), address: lower };
      }
    }

    const rootMsgId = normalizeMessageId(group.rootMessage.rfcMessageId);
    const firstMsgId = sorted[0].id;
    let key: string;
    if (rootMsgId) {
      key = rootMsgId;
    } else if (isMergeableSubject(group.normSubject)) {
      key = `subj:${group.normSubject}:${firstMsgId}`;
    } else {
      key = `msg:${firstMsgId}`;
    }

    return {
      key,
      messageIds: sorted.map((m) => m.id),
      subject,
      lastDate,
      participants,
    };
  });

  threads.sort((a, b) => b.lastDate - a.lastDate || a.key.localeCompare(b.key));
  return threads;
}
