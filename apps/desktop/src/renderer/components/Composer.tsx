import Link from '@tiptap/extension-link';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  ComposeAttachmentInput,
  ComposeDraftInput,
  ComposeMode,
  ContactSuggestion,
} from '../../shared/ipc.js';
import { type ComposerState, useMailStore } from '../store.js';

const AUTOSAVE_DELAY_MS = 1200;
const CONTACT_SEARCH_DEBOUNCE_MS = 120;

function parseAddressList(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function extractBareEmail(entry: string): string {
  const match = entry.match(/<([^<>]+)>/);
  return (match ? match[1] : entry).trim();
}

function isValidEmailEntry(entry: string): boolean {
  const email = extractBareEmail(entry);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function plainTextToHtml(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return '';
  }
  return trimmed
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replaceAll('\n', '<br>')}</p>`)
    .join('');
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(1)} GB`;
}

function normalizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (/^(javascript|data|vbscript):/i.test(trimmed)) {
    return null;
  }
  if (/^(https?:\/\/|mailto:)/i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

function getInlineModeLabel(mode: ComposeMode): string {
  switch (mode) {
    case 'reply':
      return 'Reply';
    case 'reply-all':
      return 'Reply all';
    case 'forward':
      return 'Forward';
    case 'new':
      return 'Draft';
  }
}

interface RecipientChipsInputProps {
  id: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  chips: string[];
  draft: string;
  disabled: boolean;
  placeholder: string;
  onChange: (chips: string[], draft: string) => void;
}

function formatContactChip(contact: ContactSuggestion): string {
  const cleanName = contact.name.trim();
  const cleanAddress = contact.address.trim();
  if (
    cleanName &&
    cleanName.toLowerCase() !== cleanAddress.toLowerCase() &&
    !/[<>]/.test(cleanName)
  ) {
    return `${cleanName} <${cleanAddress}>`;
  }
  return cleanAddress;
}

function RecipientChipsInput({
  id,
  inputRef,
  chips,
  draft,
  disabled,
  placeholder,
  onChange,
}: RecipientChipsInputProps) {
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [isFocused, setIsFocused] = useState(false);
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null);

  const existingLower = useMemo(
    () => new Set(chips.map((c) => extractBareEmail(c).toLowerCase())),
    [chips],
  );

  useEffect(() => {
    const query = draft.trim();
    if (disabled || !isFocused || query.length < 1 || dismissedQuery === query) {
      setSuggestions([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.mail
        .searchContacts(query, 6)
        .then((results) => {
          if (cancelled) {
            return;
          }
          const filtered = results.filter(
            (item) => !existingLower.has(item.address.trim().toLowerCase()),
          );
          setSuggestions(filtered);
          setActiveIndex(0);
        })
        .catch(() => {
          if (!cancelled) {
            setSuggestions([]);
          }
        });
    }, CONTACT_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draft, existingLower, disabled, isFocused, dismissedQuery]);

  const visibleSuggestions = useMemo(
    () => suggestions.filter((item) => !existingLower.has(item.address.trim().toLowerCase())),
    [suggestions, existingLower],
  );

  const isMenuOpen = !disabled && isFocused && visibleSuggestions.length > 0;
  const safeActiveIndex = Math.min(activeIndex, Math.max(0, visibleSuggestions.length - 1));

  const commitText = (raw: string) => {
    const parsed = parseAddressList(raw);
    if (parsed.length === 0) {
      if (draft !== '') onChange(chips, '');
      return;
    }
    const nextLower = new Set(existingLower);
    const next = [...chips];
    for (const addr of parsed) {
      const key = extractBareEmail(addr).toLowerCase();
      if (!nextLower.has(key)) {
        nextLower.add(key);
        next.push(addr);
      }
    }
    onChange(next, '');
    setSuggestions([]);
    setDismissedQuery(null);
  };

  const selectSuggestion = (contact: ContactSuggestion) => {
    const key = contact.address.trim().toLowerCase();
    const next = existingLower.has(key) ? chips : [...chips, formatContactChip(contact)];
    onChange(next, '');
    setSuggestions([]);
    setActiveIndex(0);
    setDismissedQuery(null);
    inputRef.current?.focus();
  };

  const removeChipAt = (index: number) => {
    const next = chips.filter((_, idx) => idx !== index);
    onChange(next, draft);
    inputRef.current?.focus();
  };

  return (
    <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
      {chips.map((addr, idx) => {
        const valid = isValidEmailEntry(addr);
        return (
          <span
            key={addr}
            title={valid ? addr : `Invalid email address: ${addr}`}
            className={`inline-flex max-w-[260px] items-center gap-1 rounded-[6px] py-0.5 pr-1 pl-2 text-[12px] leading-[18px] ${
              valid
                ? 'bg-black/[0.055] text-neutral-800 dark:bg-white/[0.08] dark:text-[#E4E5E9]'
                : 'bg-red-500/12 text-red-700 ring-1 ring-red-500/35 dark:bg-red-500/15 dark:text-red-300'
            }`}
          >
            <span className="truncate">{addr}</span>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Remove ${addr}`}
              onClick={() => removeChipAt(idx)}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-neutral-400 transition-colors hover:bg-black/[0.08] hover:text-neutral-900 disabled:opacity-40 dark:text-[#8E9099] dark:hover:bg-white/[0.12] dark:hover:text-white"
            >
              ×
            </button>
          </span>
        );
      })}
      <input
        ref={inputRef}
        id={id}
        type="text"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={isMenuOpen}
        value={draft}
        disabled={disabled}
        onFocus={() => setIsFocused(true)}
        onChange={(e) => {
          const val = e.target.value;
          setDismissedQuery(null);
          if (/[,;\n]/.test(val)) {
            const parts = val.split(/[,;\n]+/);
            const endsWithSep = /[,;\n]\s*$/.test(val);
            const toCommit = endsWithSep ? parts : parts.slice(0, -1);
            const remainder = endsWithSep ? '' : (parts[parts.length - 1] ?? '');
            const nextLower = new Set(existingLower);
            const next = [...chips];
            for (const rawEntry of toCommit) {
              const trimmed = rawEntry.trim();
              if (!trimmed) continue;
              const key = extractBareEmail(trimmed).toLowerCase();
              if (!nextLower.has(key)) {
                nextLower.add(key);
                next.push(trimmed);
              }
            }
            onChange(next, remainder);
            setSuggestions([]);
          } else {
            onChange(chips, val);
          }
        }}
        onKeyDown={(e) => {
          if (isMenuOpen) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % visibleSuggestions.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex(
                (prev) => (prev - 1 + visibleSuggestions.length) % visibleSuggestions.length,
              );
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              const picked = visibleSuggestions[safeActiveIndex];
              if (picked) {
                e.preventDefault();
                selectSuggestion(picked);
                return;
              }
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setDismissedQuery(draft.trim());
              setSuggestions([]);
              return;
            }
          }

          if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
            if (draft.trim()) {
              e.preventDefault();
              commitText(draft);
            } else if (e.key === ',' || e.key === ';') {
              e.preventDefault();
            }
          } else if (e.key === 'Tab' && draft.trim()) {
            commitText(draft);
          } else if (e.key === 'Backspace' && draft === '' && chips.length > 0) {
            e.preventDefault();
            onChange(chips.slice(0, -1), '');
          }
        }}
        onBlur={() => {
          setIsFocused(false);
          setSuggestions([]);
          if (draft.trim()) {
            commitText(draft);
          }
        }}
        placeholder={chips.length === 0 ? placeholder : 'Add another…'}
        className="min-w-[140px] flex-1 bg-transparent py-0.5 text-[13px] text-neutral-900 placeholder:text-neutral-400 outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
      />

      {isMenuOpen && (
        <div
          role="listbox"
          data-testid="contact-autocomplete-menu"
          className="absolute top-full left-0 z-30 mt-1.5 max-h-56 w-full max-w-[360px] min-w-[240px] overflow-y-auto rounded-[10px] bg-white py-1 shadow-[0_12px_36px_rgba(0,0,0,0.16)] ring-1 ring-black/[0.08] dark:bg-[#1E2027] dark:shadow-[0_16px_44px_rgba(0,0,0,0.55)] dark:ring-white/[0.1]"
        >
          {visibleSuggestions.map((contact, idx) => {
            const isActive = idx === safeActiveIndex;
            const showName =
              contact.name.trim().length > 0 &&
              contact.name.trim().toLowerCase() !== contact.address.trim().toLowerCase();
            return (
              <button
                key={contact.address}
                type="button"
                role="option"
                aria-selected={isActive}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectSuggestion(contact);
                }}
                className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left transition-colors ${
                  isActive
                    ? 'bg-[#5E6AD2]/10 text-neutral-950 dark:bg-[#717CE6]/18 dark:text-white'
                    : 'text-neutral-800 hover:bg-black/[0.04] dark:text-[#E4E5E9] dark:hover:bg-white/[0.05]'
                }`}
              >
                <div className="min-w-0 flex-1">
                  {showName ? (
                    <>
                      <p className="truncate text-[12.5px] font-medium leading-snug text-neutral-900 dark:text-[#F2F3F7]">
                        {contact.name}
                      </p>
                      <p className="truncate text-[11.5px] leading-snug text-neutral-500 dark:text-[#8E9099]">
                        {contact.address}
                      </p>
                    </>
                  ) : (
                    <p className="truncate text-[12.5px] font-medium leading-snug text-neutral-900 dark:text-[#F2F3F7]">
                      {contact.address}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ComposerProps {
  variant: 'modal' | 'inline';
}

export function Composer({ variant }: ComposerProps) {
  const composer = useMailStore((s) => s.composer);
  const composerSessionId = useMailStore((s) => s.composerSessionId);

  if (!composer) {
    return null;
  }
  if (variant === 'modal' && composer.inlineThreadId !== null) {
    return null;
  }
  if (variant === 'inline' && composer.inlineThreadId === null) {
    return null;
  }

  return <ComposerForm key={composerSessionId} variant={variant} composer={composer} />;
}

interface ComposerFormProps {
  variant: 'modal' | 'inline';
  composer: ComposerState;
}

function ComposerForm({ variant, composer }: ComposerFormProps) {
  const accounts = useMailStore((s) => s.accounts);
  const closeComposer = useMailStore((s) => s.closeComposer);
  const setComposerDraftId = useMailStore((s) => s.setComposerDraftId);
  const refreshDrafts = useMailStore((s) => s.refreshDrafts);
  const queueSendMail = useMailStore((s) => s.queueSendMail);

  const idPrefix = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);
  const ccInputRef = useRef<HTMLInputElement>(null);
  const bccInputRef = useRef<HTMLInputElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);

  const [accountId, setAccountId] = useState(composer.accountId || accounts[0]?.id || '');
  const [toChips, setToChips] = useState<string[]>(composer.to);
  const [toDraft, setToDraft] = useState('');
  const [ccChips, setCcChips] = useState<string[]>(composer.cc);
  const [ccDraft, setCcDraft] = useState('');
  const [bccChips, setBccChips] = useState<string[]>(composer.bcc ?? []);
  const [bccDraft, setBccDraft] = useState('');
  const [showCc, setShowCc] = useState(composer.cc.length > 0);
  const [showBcc, setShowBcc] = useState(Boolean(composer.bcc?.length));
  const [subject, setSubject] = useState(composer.subject);
  const [bodyHtml, setBodyHtml] = useState(composer.bodyHtml);
  const [bodyText, setBodyText] = useState(composer.bodyText);
  const [attachments, setAttachments] = useState<ComposeAttachmentInput[]>(
    composer.attachments ?? [],
  );
  const [showQuoted, setShowQuoted] = useState(false);

  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrlInput, setLinkUrlInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    composer.draftId !== undefined ? 'saved' : 'idle',
  );
  const [isSending, setIsSending] = useState(false);
  const [isDiscarding, setIsDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const draftIdRef = useRef<number | undefined>(composer.draftId);
  const dirtyRef = useRef(false);
  const isSendingRef = useRef(false);
  const isDiscardedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);

  const latestRef = useRef({
    accountId,
    toChips,
    toDraft,
    ccChips,
    ccDraft,
    bccChips,
    bccDraft,
    subject,
    bodyHtml,
    bodyText,
    attachments,
  });
  latestRef.current = {
    accountId,
    toChips,
    toDraft,
    ccChips,
    ccDraft,
    bccChips,
    bccDraft,
    subject,
    bodyHtml,
    bodyText,
    attachments,
  };

  const initialContent = useMemo(() => {
    if (composer.bodyHtml.trim()) {
      return composer.bodyHtml;
    }
    if (composer.bodyText.trim()) {
      return plainTextToHtml(composer.bodyText);
    }
    return '';
  }, [composer.bodyHtml, composer.bodyText]);

  const clearAutosaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: false,
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        HTMLAttributes: {
          rel: 'noopener noreferrer',
          target: '_blank',
        },
      }),
    ],
    content: initialContent,
    editorProps: {
      attributes: {
        class: `composer-editor w-full outline-none text-[14px] leading-relaxed text-neutral-900 dark:text-neutral-100 ${
          variant === 'modal' ? 'min-h-[220px]' : 'min-h-[120px]'
        }`,
        'aria-label': 'Message body',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const nextHtml = ed.getHTML();
      const nextText = ed.getText();
      latestRef.current.bodyHtml = nextHtml;
      latestRef.current.bodyText = nextText;
      setBodyHtml(nextHtml);
      setBodyText(nextText);
      dirtyRef.current = true;
      setSaveStatus('idle');
    },
  });

  const editorMarks = useEditorState({
    editor,
    selector: (snapshot) => ({
      isBold: snapshot.editor.isActive('bold'),
      isItalic: snapshot.editor.isActive('italic'),
      isLink: snapshot.editor.isActive('link'),
      isBulletList: snapshot.editor.isActive('bulletList'),
    }),
  });

  const saveDraftNow = useCallback(async () => {
    clearAutosaveTimer();
    if (isSendingRef.current || isDiscardedRef.current) {
      return;
    }

    if (inFlightSaveRef.current) {
      try {
        await inFlightSaveRef.current;
      } catch {
        // Proceed to attempt saving latest edits.
      }
      if (isSendingRef.current || isDiscardedRef.current) {
        return;
      }
    }

    const current = latestRef.current;
    const to = [...current.toChips, ...parseAddressList(current.toDraft)];
    const cc = [...current.ccChips, ...parseAddressList(current.ccDraft)];
    const bcc = [...current.bccChips, ...parseAddressList(current.bccDraft)];
    const currentHtml = editor ? editor.getHTML() : current.bodyHtml;
    const currentText = editor ? editor.getText() : current.bodyText;

    const hasContent =
      to.length > 0 ||
      cc.length > 0 ||
      bcc.length > 0 ||
      current.subject.trim().length > 0 ||
      currentText.trim().length > 0 ||
      current.attachments.length > 0;

    if (!hasContent || !current.accountId) {
      return;
    }

    setSaveStatus('saving');
    const savePromise = (async () => {
      try {
        const saved = await window.mail.saveDraft({
          draftId: draftIdRef.current,
          accountId: current.accountId,
          to,
          cc,
          bcc,
          subject: current.subject,
          bodyText: currentText,
          bodyHtml: currentHtml,
          quotedText: composer.quotedText,
          quotedHtml: composer.quotedHtml,
          inReplyTo: composer.inReplyTo,
          references: composer.references,
          threadId: composer.mode === 'forward' ? null : composer.inlineThreadId,
          attachments: current.attachments,
        });
        draftIdRef.current = saved.id;
        if (!isDiscardedRef.current && !isSendingRef.current) {
          dirtyRef.current = false;
          setComposerDraftId(saved.id);
          setSaveStatus('saved');
          void refreshDrafts();
        }
      } catch {
        if (!isDiscardedRef.current && !isSendingRef.current) {
          setSaveStatus('error');
        }
      }
    })();

    inFlightSaveRef.current = savePromise;
    try {
      await savePromise;
    } finally {
      if (inFlightSaveRef.current === savePromise) {
        inFlightSaveRef.current = null;
      }
    }
  }, [
    clearAutosaveTimer,
    composer.inReplyTo,
    composer.inlineThreadId,
    composer.mode,
    composer.quotedHtml,
    composer.quotedText,
    composer.references,
    editor,
    refreshDrafts,
    setComposerDraftId,
  ]);

  // Debounced auto-save whenever any editable field changes while dirty.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fields trigger debounce reschedule
  useEffect(() => {
    if (!dirtyRef.current || isSendingRef.current || isDiscardedRef.current) {
      return;
    }

    const to = [...toChips, ...parseAddressList(toDraft)];
    const cc = [...ccChips, ...parseAddressList(ccDraft)];
    const bcc = [...bccChips, ...parseAddressList(bccDraft)];
    const hasContent =
      to.length > 0 ||
      cc.length > 0 ||
      bcc.length > 0 ||
      subject.trim().length > 0 ||
      bodyText.trim().length > 0 ||
      attachments.length > 0;

    if (!hasContent) {
      clearAutosaveTimer();
      return;
    }

    clearAutosaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void saveDraftNow();
    }, AUTOSAVE_DELAY_MS);

    return clearAutosaveTimer;
  }, [
    accountId,
    toChips,
    toDraft,
    ccChips,
    ccDraft,
    bccChips,
    bccDraft,
    subject,
    bodyHtml,
    bodyText,
    attachments,
    clearAutosaveTimer,
    saveDraftNow,
  ]);

  const saveDraftNowRef = useRef(saveDraftNow);
  saveDraftNowRef.current = saveDraftNow;

  useEffect(() => {
    return () => {
      clearAutosaveTimer();
      if (dirtyRef.current && !isDiscardedRef.current && !isSendingRef.current) {
        void saveDraftNowRef.current();
      }
    };
  }, [clearAutosaveTimer]);

  // Scroll inline composer into view and focus the right field on open.
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      if (variant === 'inline') {
        rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      }
      const hasRecipients =
        composer.to.length + composer.cc.length + (composer.bcc?.length ?? 0) > 0;
      if (!hasRecipients || composer.mode === 'forward') {
        toInputRef.current?.focus();
      } else {
        editor?.commands.focus('end');
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    variant,
    composer.to.length,
    composer.cc.length,
    composer.bcc?.length,
    composer.mode,
    editor,
  ]);

  useEffect(() => {
    if (showLinkInput) {
      const frame = window.requestAnimationFrame(() => {
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    return undefined;
  }, [showLinkInput]);

  const markFieldDirty = useCallback(() => {
    dirtyRef.current = true;
    setSaveStatus('idle');
    setError(null);
  }, []);

  const handleCloseWithSave = useCallback(async () => {
    if (isSendingRef.current || isDiscardedRef.current) {
      return;
    }
    clearAutosaveTimer();
    if (dirtyRef.current) {
      await saveDraftNow();
    }
    closeComposer();
  }, [clearAutosaveTimer, closeComposer, saveDraftNow]);

  const handleDiscard = useCallback(async () => {
    if (isSendingRef.current || isDiscardedRef.current) {
      return;
    }
    clearAutosaveTimer();
    isDiscardedRef.current = true;
    setIsDiscarding(true);
    try {
      if (inFlightSaveRef.current) {
        try {
          await inFlightSaveRef.current;
        } catch {
          // Ignore in-flight save error before cleanup.
        }
      }
      if (draftIdRef.current !== undefined) {
        await window.mail.deleteDraft(draftIdRef.current);
        await refreshDrafts();
      }
      closeComposer();
    } catch (err) {
      isDiscardedRef.current = false;
      setIsDiscarding(false);
      setError(err instanceof Error ? err.message : 'Could not discard draft.');
    }
  }, [clearAutosaveTimer, closeComposer, refreshDrafts]);

  const handleSend = useCallback(async () => {
    if (isSendingRef.current || isDiscardedRef.current) {
      return;
    }

    const current = latestRef.current;
    const to = [...current.toChips, ...parseAddressList(current.toDraft)];
    const cc = [...current.ccChips, ...parseAddressList(current.ccDraft)];
    const bcc = [...current.bccChips, ...parseAddressList(current.bccDraft)];

    if (!current.accountId) {
      setError('Select a sender account before sending.');
      return;
    }
    if (to.length + cc.length + bcc.length === 0) {
      setError('Enter at least one recipient.');
      toInputRef.current?.focus();
      return;
    }

    const invalidTo = to.find((addr) => !isValidEmailEntry(addr));
    if (invalidTo) {
      setError(`Invalid To address: ${invalidTo}`);
      toInputRef.current?.focus();
      return;
    }

    const invalidCc = cc.find((addr) => !isValidEmailEntry(addr));
    if (invalidCc) {
      setError(`Invalid Cc address: ${invalidCc}`);
      ccInputRef.current?.focus();
      return;
    }

    const invalidBcc = bcc.find((addr) => !isValidEmailEntry(addr));
    if (invalidBcc) {
      setError(`Invalid Bcc address: ${invalidBcc}`);
      bccInputRef.current?.focus();
      return;
    }

    clearAutosaveTimer();
    setError(null);
    isSendingRef.current = true;
    setIsSending(true);

    try {
      if (inFlightSaveRef.current) {
        try {
          await inFlightSaveRef.current;
        } catch {
          // Continue sending even if the last auto-save failed.
        }
      }

      const currentHtml = editor ? editor.getHTML() : current.bodyHtml;
      const currentText = editor ? editor.getText() : current.bodyText;

      const finalBodyText = composer.quotedText.trim()
        ? currentText.trim()
          ? `${currentText}\n\n${composer.quotedText}`
          : composer.quotedText
        : currentText;

      const quotedHtmlPart =
        composer.quotedHtml.trim() ||
        (composer.quotedText.trim()
          ? `<blockquote>${plainTextToHtml(composer.quotedText)}</blockquote>`
          : '');
      const finalBodyHtml = quotedHtmlPart
        ? `${currentHtml}${currentHtml.trim() ? '<br>' : ''}${quotedHtmlPart}`
        : currentHtml;

      const input: ComposeDraftInput = {
        draftId: draftIdRef.current,
        accountId: current.accountId,
        to,
        cc,
        bcc,
        subject: current.subject.trim(),
        bodyText: finalBodyText,
        bodyHtml: finalBodyHtml,
        inReplyTo: composer.inReplyTo,
        references: composer.references,
        threadId: composer.mode === 'forward' ? null : composer.inlineThreadId,
        attachments: current.attachments,
      };

      const snapshot: ComposerState = {
        mode: composer.mode,
        inlineThreadId: composer.inlineThreadId,
        draftId: draftIdRef.current,
        accountId: current.accountId,
        to,
        cc,
        bcc,
        subject: current.subject,
        bodyHtml: currentHtml,
        bodyText: currentText,
        inReplyTo: composer.inReplyTo,
        references: composer.references,
        quotedText: composer.quotedText,
        quotedHtml: composer.quotedHtml,
        attachments: current.attachments,
      };

      await queueSendMail(input, snapshot);
    } catch (err) {
      isSendingRef.current = false;
      setIsSending(false);
      setError(err instanceof Error ? err.message : 'Failed to send message.');
    }
  }, [
    clearAutosaveTimer,
    composer.inReplyTo,
    composer.inlineThreadId,
    composer.mode,
    composer.quotedHtml,
    composer.quotedText,
    composer.references,
    editor,
    queueSendMail,
  ]);

  // Handle Cmd/Ctrl+Enter (send) and Escape (save draft if dirty & close).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void handleSend();
        return;
      }
      if (event.key === 'Escape') {
        if (event.defaultPrevented) {
          return;
        }
        if (rootRef.current?.querySelector('[data-testid="contact-autocomplete-menu"]')) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (showLinkInput) {
          setShowLinkInput(false);
          setLinkError(null);
          editor?.commands.focus();
          return;
        }
        void handleCloseWithSave();
      }
    };

    if (variant === 'modal') {
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    }

    const node = rootRef.current;
    if (!node) {
      return;
    }
    node.addEventListener('keydown', onKeyDown);
    return () => node.removeEventListener('keydown', onKeyDown);
  }, [variant, showLinkInput, editor, handleCloseWithSave, handleSend]);

  async function handlePickAttachments() {
    try {
      const picked = await window.mail.pickAttachments();
      if (picked.length === 0) {
        return;
      }
      setAttachments((prev) => {
        const existingPaths = new Set(prev.map((a) => a.path));
        const next = [...prev];
        for (const item of picked) {
          if (!existingPaths.has(item.path)) {
            next.push(item);
            existingPaths.add(item.path);
          }
        }
        return next;
      });
      markFieldDirty();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not attach files.');
    }
  }

  function handleRemoveAttachment(path: string) {
    setAttachments((prev) => prev.filter((item) => item.path !== path));
    markFieldDirty();
  }

  function handleToggleLinkInput() {
    if (showLinkInput) {
      setShowLinkInput(false);
      setLinkError(null);
      editor?.commands.focus();
      return;
    }
    const existingHref = (editor?.getAttributes('link').href as string | undefined) ?? '';
    setLinkUrlInput(existingHref);
    setLinkError(null);
    setShowLinkInput(true);
  }

  function handleApplyLink() {
    if (!editor) {
      return;
    }
    const raw = linkUrlInput.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setShowLinkInput(false);
      setLinkError(null);
      return;
    }

    const normalized = normalizeLinkUrl(raw);
    if (!normalized) {
      setLinkError('Enter a valid http(s) or mailto URL.');
      return;
    }

    if (editor.state.selection.empty && !editor.isActive('link')) {
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: normalized,
          marks: [{ type: 'link', attrs: { href: normalized } }],
        })
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: normalized }).run();
    }

    setShowLinkInput(false);
    setLinkError(null);
  }

  function handleRemoveLink() {
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    setShowLinkInput(false);
    setLinkError(null);
  }

  const hasQuoted = Boolean(composer.quotedText.trim() || composer.quotedHtml.trim());
  const isModal = variant === 'modal';
  const showSubjectInput = isModal || composer.mode === 'forward';
  const isBusy = isSending || isDiscarding;

  const statusText =
    saveStatus === 'saving'
      ? 'Saving draft…'
      : saveStatus === 'saved'
        ? 'Draft saved'
        : saveStatus === 'error'
          ? 'Draft save failed'
          : '';

  useEffect(() => {
    if (variant === 'inline') {
      rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [variant]);

  const formContent = (
    <div
      ref={rootRef}
      className={
        isModal
          ? 'animate-modal-in relative z-10 flex max-h-[85vh] w-full max-w-[660px] flex-col overflow-hidden rounded-xl bg-white shadow-[0_20px_60px_rgba(0,0,0,0.22)] ring-1 ring-black/[0.08] dark:bg-[#18191D] dark:shadow-[0_24px_70px_rgba(0,0,0,0.6)] dark:ring-white/[0.1]'
          : 'animate-modal-in flex flex-col overflow-hidden rounded-[10px] bg-white shadow-[0_2px_12px_rgba(0,0,0,0.06)] ring-1 ring-black/[0.08] dark:bg-[#18191D] dark:shadow-none dark:ring-white/[0.1]'
      }
    >
      {/* Header */}
      <div
        className={`flex shrink-0 items-center justify-between gap-3 border-b border-black/[0.06] px-4 dark:border-white/[0.07] ${
          isModal ? 'bg-chrome/90 py-2.5 dark:bg-[#141518]' : 'py-2'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-[13px] font-semibold text-neutral-900 dark:text-neutral-100">
            {isModal
              ? composer.draftId !== undefined
                ? 'Draft'
                : 'New message'
              : getInlineModeLabel(composer.mode)}
          </span>
          {!isModal && accounts.length > 1 && (
            <select
              aria-label="From account"
              value={accountId}
              disabled={isBusy}
              onChange={(e) => {
                setAccountId(e.target.value);
                markFieldDirty();
              }}
              className="h-6 max-w-[200px] rounded border border-neutral-200 bg-white px-1.5 text-[11.5px] text-neutral-700 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.email}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {statusText && (
            <span
              className={`text-[11.5px] ${
                saveStatus === 'error'
                  ? 'text-red-500 dark:text-red-400'
                  : 'text-neutral-400 dark:text-neutral-500'
              }`}
            >
              {statusText}
            </span>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleCloseWithSave()}
            aria-label="Close composer"
            title="Save draft & close (Esc)"
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-neutral-400 transition-colors hover:bg-neutral-200/70 hover:text-neutral-700 disabled:opacity-50 dark:text-neutral-500 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
            >
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </div>

      {/* Address & Subject Fields */}
      <div className="shrink-0 divide-y divide-neutral-100 border-b border-neutral-200 dark:divide-neutral-800/80 dark:border-neutral-800">
        {isModal && accounts.length > 1 && (
          <div className="flex items-center gap-2 px-4 py-2">
            <label
              htmlFor={`${idPrefix}-from`}
              className="w-14 shrink-0 text-[12px] font-medium text-neutral-400 dark:text-neutral-500"
            >
              From
            </label>
            <select
              id={`${idPrefix}-from`}
              value={accountId}
              disabled={isBusy}
              onChange={(e) => {
                setAccountId(e.target.value);
                markFieldDirty();
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-neutral-900 outline-none dark:text-neutral-100"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.displayName ? `${acc.displayName} <${acc.email}>` : acc.email}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-start gap-2 px-4 py-2">
          <label
            htmlFor={`${idPrefix}-to`}
            className="w-14 shrink-0 pt-0.5 text-[12px] font-medium text-neutral-500 dark:text-[#8E9099]"
          >
            To
          </label>
          <RecipientChipsInput
            id={`${idPrefix}-to`}
            inputRef={toInputRef}
            chips={toChips}
            draft={toDraft}
            disabled={isBusy}
            placeholder="Type an email and press Enter or comma"
            onChange={(nextChips, nextDraft) => {
              setToChips(nextChips);
              setToDraft(nextDraft);
              markFieldDirty();
            }}
          />
          {(!showCc || !showBcc) && (
            <div className="mt-0.5 flex shrink-0 items-center gap-1">
              {!showCc && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setShowCc(true);
                    window.requestAnimationFrame(() => ccInputRef.current?.focus());
                  }}
                  className="rounded px-1.5 py-0.5 text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                >
                  Cc
                </button>
              )}
              {!showBcc && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setShowBcc(true);
                    window.requestAnimationFrame(() => bccInputRef.current?.focus());
                  }}
                  className="rounded px-1.5 py-0.5 text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
                >
                  Bcc
                </button>
              )}
            </div>
          )}
        </div>

        {showCc && (
          <div className="flex items-start gap-2 px-4 py-2">
            <label
              htmlFor={`${idPrefix}-cc`}
              className="w-14 shrink-0 pt-0.5 text-[12px] font-medium text-neutral-400 dark:text-neutral-500"
            >
              Cc
            </label>
            <RecipientChipsInput
              id={`${idPrefix}-cc`}
              inputRef={ccInputRef}
              chips={ccChips}
              draft={ccDraft}
              disabled={isBusy}
              placeholder="Type an email and press Enter or comma"
              onChange={(nextChips, nextDraft) => {
                setCcChips(nextChips);
                setCcDraft(nextDraft);
                markFieldDirty();
              }}
            />
          </div>
        )}

        {showBcc && (
          <div className="flex items-start gap-2 px-4 py-2">
            <label
              htmlFor={`${idPrefix}-bcc`}
              className="w-14 shrink-0 pt-0.5 text-[12px] font-medium text-neutral-400 dark:text-neutral-500"
            >
              Bcc
            </label>
            <RecipientChipsInput
              id={`${idPrefix}-bcc`}
              inputRef={bccInputRef}
              chips={bccChips}
              draft={bccDraft}
              disabled={isBusy}
              placeholder="Type an email and press Enter or comma"
              onChange={(nextChips, nextDraft) => {
                setBccChips(nextChips);
                setBccDraft(nextDraft);
                markFieldDirty();
              }}
            />
          </div>
        )}

        {showSubjectInput && (
          <div className="flex items-center gap-2 px-4 py-2">
            <label
              htmlFor={`${idPrefix}-subject`}
              className="w-14 shrink-0 text-[12px] font-medium text-neutral-500 dark:text-[#8E9099]"
            >
              Subject
            </label>
            <input
              id={`${idPrefix}-subject`}
              type="text"
              value={subject}
              disabled={isBusy}
              onChange={(e) => {
                setSubject(e.target.value);
                markFieldDirty();
              }}
              placeholder="Subject"
              className="min-w-0 flex-1 bg-transparent text-[13px] font-medium text-neutral-900 placeholder:font-normal placeholder:text-neutral-400 outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
            />
          </div>
        )}
      </div>

      {/* Formatting Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-neutral-100 bg-neutral-50/50 px-3 py-1.5 dark:border-neutral-800/80 dark:bg-neutral-900/50">
        <button
          type="button"
          disabled={isBusy}
          aria-label="Bold"
          aria-pressed={editorMarks.isBold}
          title="Bold"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className={`inline-flex h-6 min-w-6 items-center justify-center rounded px-1.5 text-[12px] font-bold transition-colors ${
            editorMarks.isBold
              ? 'bg-neutral-200 text-neutral-950 dark:bg-neutral-700 dark:text-neutral-50'
              : 'text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
          }`}
        >
          B
        </button>

        <button
          type="button"
          disabled={isBusy}
          aria-label="Italic"
          aria-pressed={editorMarks.isItalic}
          title="Italic"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className={`inline-flex h-6 min-w-6 items-center justify-center rounded px-1.5 text-[12px] italic font-serif transition-colors ${
            editorMarks.isItalic
              ? 'bg-neutral-200 text-neutral-950 dark:bg-neutral-700 dark:text-neutral-50'
              : 'text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
          }`}
        >
          I
        </button>

        <button
          type="button"
          disabled={isBusy}
          aria-label="Insert link"
          aria-pressed={editorMarks.isLink || showLinkInput}
          title="Insert or edit link"
          onClick={handleToggleLinkInput}
          className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[12px] font-medium transition-colors ${
            editorMarks.isLink || showLinkInput
              ? 'bg-neutral-200 text-neutral-950 dark:bg-neutral-700 dark:text-neutral-50'
              : 'text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
          }`}
        >
          Link
        </button>

        <button
          type="button"
          disabled={isBusy}
          aria-label="Bullet list"
          aria-pressed={editorMarks.isBulletList}
          title="Bullet list"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          className={`inline-flex h-6 items-center gap-1 rounded px-2 text-[12px] font-medium transition-colors ${
            editorMarks.isBulletList
              ? 'bg-neutral-200 text-neutral-950 dark:bg-neutral-700 dark:text-neutral-50'
              : 'text-neutral-600 hover:bg-neutral-200/60 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
          }`}
        >
          • List
        </button>
      </div>

      {/* Inline Link URL Input */}
      {showLinkInput && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-neutral-200 bg-neutral-50 px-4 py-2 dark:border-neutral-800 dark:bg-neutral-950/60">
          <input
            ref={linkInputRef}
            type="text"
            value={linkUrlInput}
            onChange={(e) => {
              setLinkUrlInput(e.target.value);
              setLinkError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                handleApplyLink();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setShowLinkInput(false);
                setLinkError(null);
                editor?.commands.focus();
              }
            }}
            placeholder="https://example.com"
            aria-label="Link URL"
            className="h-7 min-w-[200px] flex-1 rounded-md border border-neutral-200 bg-white px-2.5 text-[12.5px] text-neutral-900 placeholder:text-neutral-400 outline-none focus:border-blue-500 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          />
          <button
            type="button"
            onClick={handleApplyLink}
            className="h-7 rounded-md bg-neutral-900 px-2.5 text-[12px] font-medium text-white transition-colors hover:bg-neutral-800 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
          >
            Apply
          </button>
          {editorMarks.isLink && (
            <button
              type="button"
              onClick={handleRemoveLink}
              className="h-7 rounded-md border border-neutral-200 bg-white px-2 text-[12px] font-medium text-neutral-600 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setShowLinkInput(false);
              setLinkError(null);
              editor?.commands.focus();
            }}
            className="h-7 rounded-md px-2 text-[12px] text-neutral-500 transition-colors hover:bg-neutral-200/60 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
          >
            Cancel
          </button>
          {linkError && (
            <span className="w-full text-[11.5px] text-red-600 dark:text-red-400">{linkError}</span>
          )}
        </div>
      )}

      {/* Editor Body + Optional Quoted Message */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        <EditorContent editor={editor} />

        {hasQuoted && (
          <div className="mt-3 pt-2">
            <button
              type="button"
              onClick={() => setShowQuoted((prev) => !prev)}
              aria-expanded={showQuoted}
              className="inline-flex items-center gap-1.5 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11.5px] font-medium text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:border-neutral-700/80 dark:bg-neutral-800/60 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            >
              <span aria-hidden="true">···</span>
              <span>{showQuoted ? 'Hide quoted message' : 'Show quoted message'}</span>
            </button>

            {showQuoted && (
              <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-neutral-200/80 bg-neutral-50/70 px-3 py-2.5 dark:border-neutral-800 dark:bg-neutral-950/60">
                <pre className="whitespace-pre-wrap break-words font-sans text-[12.5px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  {composer.quotedText || '(Quoted HTML message)'}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Attachment Chips */}
      {attachments.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1.5 border-t border-neutral-100 bg-neutral-50/60 px-4 py-2.5 dark:border-neutral-800/80 dark:bg-neutral-900/50">
          {attachments.map((att) => (
            <div
              key={att.path}
              className="inline-flex max-w-full items-center gap-2 rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[12px] dark:border-neutral-700 dark:bg-neutral-900"
            >
              <span className="max-w-[180px] truncate font-medium text-neutral-800 dark:text-neutral-200">
                {att.filename}
              </span>
              <span className="shrink-0 text-[11px] text-neutral-400 dark:text-neutral-500">
                {formatBytes(att.size)}
              </span>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => handleRemoveAttachment(att.path)}
                aria-label={`Remove ${att.filename}`}
                className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="shrink-0 border-t border-red-200 bg-red-50 px-4 py-2 text-[12px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* Footer Actions */}
      <div
        className={`flex shrink-0 items-center justify-between gap-3 border-t border-black/[0.06] px-4 py-2.5 dark:border-white/[0.07] ${
          isModal ? 'bg-chrome/90 dark:bg-[#141518]' : ''
        }`}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleSend()}
            className="inline-flex h-8 items-center gap-2 rounded-[7px] bg-[#5E6AD2] px-3.5 text-[12.5px] font-medium text-white shadow-xs transition-colors hover:bg-[#525EC4] disabled:cursor-default disabled:opacity-60 dark:bg-[#717CE6] dark:hover:bg-[#808BEB]"
          >
            <span>{isSending ? 'Sending…' : 'Send'}</span>
            <kbd className="rounded bg-black/20 px-1.5 py-0.5 font-mono text-[10px] text-white/90">
              ⌘↵
            </kbd>
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handlePickAttachments()}
            className="inline-flex h-8 items-center gap-1.5 rounded-[7px] bg-white px-2.5 text-[12px] font-medium text-neutral-700 shadow-2xs ring-1 ring-black/[0.08] transition-colors hover:bg-neutral-50 disabled:opacity-60 dark:bg-white/[0.06] dark:text-[#D5D7DE] dark:shadow-none dark:ring-white/[0.08] dark:hover:bg-white/[0.1]"
          >
            <svg
              aria-hidden="true"
              className="h-3.5 w-3.5"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13.5 7.5 7.75 13.25a3.5 3.5 0 0 1-4.95-4.95l6.1-6.1a2.25 2.25 0 0 1 3.18 3.18l-6.1 6.1a1 1 0 0 1-1.41-1.41L10.1 4.5" />
            </svg>
            <span>Attach</span>
          </button>
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={() => void handleDiscard()}
          className="inline-flex h-8 items-center rounded-md px-2.5 text-[12px] font-medium text-neutral-500 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-60 dark:text-neutral-400 dark:hover:bg-red-950/50 dark:hover:text-red-400"
        >
          {isDiscarding ? 'Discarding…' : 'Discard'}
        </button>
      </div>
    </div>
  );

  if (isModal) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={composer.draftId !== undefined ? 'Edit draft' : 'New message'}
        className="fixed inset-0 z-40 flex items-center justify-center px-4 py-6"
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label="Save draft and close composer"
          onClick={() => void handleCloseWithSave()}
          className="fixed inset-0 bg-neutral-950/35 backdrop-blur-[1px]"
        />
        {formContent}
      </div>
    );
  }

  return formContent;
}
