export interface CleanedPlainTextEmail {
  mainText: string;
  hiddenText: string;
  hiddenLabel: string;
  hasQuoted: boolean;
  hasSignatureOrDisclaimer: boolean;
}

const QUOTE_LINE_RE = /^\s*>/;
const ORIGINAL_DIVIDER_RE =
  /^\s*-{3,}\s*(?:original message|ursprüngliche nachricht|forwarded message|weitergeleitete nachricht)\s*-{3,}\s*$/i;
const BEGIN_FORWARDED_RE =
  /^\s*(?:begin forwarded message|anfang der weitergeleiteten nachricht)\s*:?\s*$/i;
const SINGLE_LINE_ATTRIBUTION_RE =
  /^\s*(?:on\s+.{4,160}\s+wrote:|am\s+.{4,160}\s+schrieb\s+.{1,120}:|le\s+.{4,160}\s+a\s+écrit\s*:)\s*$/i;
const MULTI_LINE_ATTRIBUTION_START_RE = /^\s*(?:on\s+\S|am\s+\d|le\s+\S)/i;
const MULTI_LINE_ATTRIBUTION_END_RE = /(?:wrote:|schrieb(?:\s+[^:]{1,80})?:|a\s+écrit\s*:)\s*$/i;
const OUTLOOK_HEADER_FROM_RE = /^\s*(?:from|von)\s*:\s*\S/i;
const OUTLOOK_HEADER_NEXT_RE = /^\s*(?:sent|date|gesendet|datum|to|an|subject|betreff)\s*:\s*/i;
const SIGNATURE_SEP_RE = /^\s*(?:--\s*|_{5,}|-{5,}|={5,})\s*$/;
const DISCLAIMER_START_RE =
  /^\s*(?:der austausch von nachrichten|diese e-?mail\s+(?:enthält|ist|und)|diese nachricht\s+(?:enthält|ist)|rechtlicher hinweis|vertraulichkeitshinweis|correspondence with the a\.m\. sender|this e-?mail\s+(?:and any|is intended|may contain)|confidentiality notice|legal notice|disclaimer\s*:)/i;
const CORPORATE_FOOTER_SIGNAL_RE =
  /(?:hrb\s*\d+|amtsgericht|geschäftsführ|vorstand|sitz der gesellschaft|ust-?id|steuer-?nr|der austausch von nachrichten|ausschließlich informationszwecken|rechtlich bindend|correspondence with the|legally binding|confidential|privileged|intended solely|gmbh|ag\b|kg\b|mbh\b|tel\.?:?\s*\+|m\s*\+\d{2}|e\s+\S+@\S+)/i;

function isAttributionAt(lines: string[], index: number): { matched: boolean; lineCount: number } {
  const line = lines[index] ?? '';
  if (ORIGINAL_DIVIDER_RE.test(line) || BEGIN_FORWARDED_RE.test(line)) {
    return { matched: true, lineCount: 1 };
  }
  if (SINGLE_LINE_ATTRIBUTION_RE.test(line)) {
    return { matched: true, lineCount: 1 };
  }
  // 2-line wrapped "On ..., ...\nwrote:" or "Am ... schrieb\n...:"
  if (index + 1 < lines.length && MULTI_LINE_ATTRIBUTION_START_RE.test(line)) {
    const joined = `${line.trim()} ${(lines[index + 1] ?? '').trim()}`;
    if (
      joined.length <= 240 &&
      (SINGLE_LINE_ATTRIBUTION_RE.test(joined) || MULTI_LINE_ATTRIBUTION_END_RE.test(joined))
    ) {
      return { matched: true, lineCount: 2 };
    }
  }
  // Outlook-style header block: "From: ..." / "Von: ..." followed within 3 lines by Sent/Date/To/Subject
  if (OUTLOOK_HEADER_FROM_RE.test(line)) {
    let headerMatches = 0;
    for (let j = index + 1; j < Math.min(lines.length, index + 5); j += 1) {
      if (OUTLOOK_HEADER_NEXT_RE.test(lines[j] ?? '')) {
        headerMatches += 1;
      }
    }
    if (headerMatches >= 2) {
      return { matched: true, lineCount: 1 };
    }
  }
  return { matched: false, lineCount: 0 };
}

function findTrailingQuoteStart(lines: string[]): number | null {
  // 1. Walk backwards from the last non-empty line to detect a trailing block of `>` quoted lines.
  let lastNonEmpty = lines.length - 1;
  while (lastNonEmpty >= 0 && !(lines[lastNonEmpty] ?? '').trim()) {
    lastNonEmpty -= 1;
  }
  if (lastNonEmpty < 0) {
    return null;
  }

  let trailingQuoteIdx: number | null = null;
  if (QUOTE_LINE_RE.test(lines[lastNonEmpty] ?? '')) {
    let i = lastNonEmpty;
    let quoteCount = 0;
    while (i >= 0) {
      const l = lines[i] ?? '';
      if (QUOTE_LINE_RE.test(l)) {
        quoteCount += 1;
        i -= 1;
      } else if (!l.trim()) {
        i -= 1;
      } else {
        break;
      }
    }
    if (quoteCount >= 1) {
      // Advance past blank lines right after the non-quote line
      let start = i + 1;
      while (start <= lastNonEmpty && !(lines[start] ?? '').trim()) {
        start += 1;
      }
      // Also pull in an immediately preceding attribution line ("On ... wrote:" / "Am ... schrieb:")
      let probe = start - 1;
      while (probe >= 0 && !(lines[probe] ?? '').trim()) {
        probe -= 1;
      }
      if (probe >= 0) {
        if (isAttributionAt(lines, probe).matched) {
          start = probe;
        } else if (probe > 0 && isAttributionAt(lines, probe - 1).lineCount === 2) {
          start = probe - 1;
        }
      }
      trailingQuoteIdx = start;
    }
  }

  // 2. Also scan top-down for an explicit reply attribution or Outlook header block.
  let explicitAttributionIdx: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const check = isAttributionAt(lines, i);
    if (check.matched) {
      // Confirm there is actual content after the attribution.
      const hasBodyAfter = lines.slice(i + check.lineCount).some((l) => l.trim().length > 0);
      if (hasBodyAfter) {
        explicitAttributionIdx = i;
        break;
      }
    }
  }

  if (explicitAttributionIdx !== null && trailingQuoteIdx !== null) {
    return Math.min(explicitAttributionIdx, trailingQuoteIdx);
  }
  return explicitAttributionIdx ?? trailingQuoteIdx;
}

function findTrailingSignatureOrDisclaimerStart(lines: string[]): number | null {
  if (lines.length < 3) {
    return null;
  }

  // 1. Standard RFC signature delimiter `-- ` or long divider (`_____` / `-----`) followed by
  // corporate footer / disclaimer signals.
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (SIGNATURE_SEP_RE.test(line)) {
      const tailText = lines
        .slice(i + 1)
        .join('\n')
        .trim();
      const tailLines = lines.slice(i + 1).filter((l) => l.trim().length > 0);
      const isRfcDashDash = /^\s*--\s*$/.test(line);
      if (
        tailText.length > 0 &&
        (isRfcDashDash ||
          (tailLines.length >= 2 && CORPORATE_FOOTER_SIGNAL_RE.test(tailText)) ||
          tailLines.length >= 5)
      ) {
        return i;
      }
    }
  }

  // 2. Un-delimited trailing legal disclaimer paragraph (EN/DE).
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (DISCLAIMER_START_RE.test(line)) {
      const priorHasText = lines.slice(0, i).some((l) => l.trim().length > 0);
      if (priorHasText) {
        return i;
      }
    }
  }

  return null;
}

/**
 * Splits a plain-text email into its primary message body and any trailing
 * quoted reply history and/or corporate signature & legal disclaimer.
 *
 * Never hides the entire message: if folding would leave no visible main text,
 * the original text is kept intact.
 */
export function splitPlainTextEmail(rawText: string): CleanedPlainTextEmail {
  const normalized = rawText.replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return {
      mainText: normalized,
      hiddenText: '',
      hiddenLabel: '',
      hasQuoted: false,
      hasSignatureOrDisclaimer: false,
    };
  }

  const lines = normalized.split('\n');
  const quoteStart = findTrailingQuoteStart(lines);
  const preQuoteLines = quoteStart !== null ? lines.slice(0, quoteStart) : lines;
  const sigStart = findTrailingSignatureOrDisclaimerStart(preQuoteLines);

  let cutIndex: number | null = null;
  const hasQuoted = quoteStart !== null;
  const hasSignatureOrDisclaimer = sigStart !== null;

  if (sigStart !== null) {
    cutIndex = sigStart;
  } else if (quoteStart !== null) {
    cutIndex = quoteStart;
  }

  if (cutIndex === null) {
    return {
      mainText: normalized.trimEnd(),
      hiddenText: '',
      hiddenLabel: '',
      hasQuoted: false,
      hasSignatureOrDisclaimer: false,
    };
  }

  const mainText = lines.slice(0, cutIndex).join('\n').trimEnd();
  const hiddenText = lines.slice(cutIndex).join('\n').trim();

  // Never collapse the entire email if there is no new text before the quote/signature.
  if (!mainText.trim() || !hiddenText) {
    return {
      mainText: normalized.trimEnd(),
      hiddenText: '',
      hiddenLabel: '',
      hasQuoted: false,
      hasSignatureOrDisclaimer: false,
    };
  }

  const hiddenLabel =
    hasQuoted && hasSignatureOrDisclaimer
      ? 'quoted history & disclaimer'
      : hasQuoted
        ? 'quoted history'
        : 'signature & disclaimer';

  return {
    mainText,
    hiddenText,
    hiddenLabel,
    hasQuoted,
    hasSignatureOrDisclaimer,
  };
}

const EXPLICIT_HTML_QUOTE_SELECTORS = [
  '.gmail_quote',
  '.gmail_extra',
  '.yahoo_quoted',
  '.protonmail_quote',
  '.moz-cite-prefix',
  '.OutlookMessageHeader',
  '#divRplyFwdMsg',
  '#appendonsend',
  '#mail-editor-reference-message-container',
  'blockquote[type="cite"]',
].join(', ');

function isLikelyAttributionElement(el: Element | null): boolean {
  if (!el) return false;
  const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 260) return false;
  return (
    SINGLE_LINE_ATTRIBUTION_RE.test(text) ||
    ORIGINAL_DIVIDER_RE.test(text) ||
    BEGIN_FORWARDED_RE.test(text) ||
    /(?:wrote:|schrieb(?:\s+[^:]{1,80})?:|a\s+écrit\s*:)$/i.test(text)
  );
}

/**
 * Detects mail-client quoted reply containers in a sanitized HTML DOM tree
 * and removes them when `hideQuoted` is true (preserving newsletters and
 * avoiding blanking out emails whose only content is quoted).
 */
export function foldQuotedHtmlInDom(
  container: HTMLElement,
  opts: { hideQuoted: boolean; isRichHtml: boolean },
): { hasQuotedHtml: boolean } {
  const toRemove = new Set<Element>();

  // 1. Explicit mail-client quote wrappers (Gmail, Apple Mail, Outlook, Yahoo, Proton, Thunderbird).
  for (const el of Array.from(container.querySelectorAll(EXPLICIT_HTML_QUOTE_SELECTORS))) {
    // Skip nested matches whose ancestor is already marked.
    let ancestor = el.parentElement;
    let covered = false;
    while (ancestor && ancestor !== container) {
      if (toRemove.has(ancestor)) {
        covered = true;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    if (covered) continue;

    // Outlook `#appendonsend` / `#divRplyFwdMsg` are often sibling markers right before the quoted body.
    if (el.id === 'appendonsend' || el.id === 'divRplyFwdMsg') {
      let sib: Element | null = el;
      while (sib) {
        toRemove.add(sib);
        sib = sib.nextElementSibling;
      }
    } else {
      toRemove.add(el);
      if (isLikelyAttributionElement(el.previousElementSibling)) {
        toRemove.add(el.previousElementSibling as Element);
      }
    }
  }

  // 2. Trailing <blockquote> in plain/personal HTML replies (skip rich designed newsletters where
  // <blockquote> is used for editorial pull quotes unless preceded by an attribution line).
  if (toRemove.size === 0) {
    const blockquotes = Array.from(container.querySelectorAll('blockquote'));
    const lastBq = blockquotes[blockquotes.length - 1];
    if (lastBq) {
      const prevEl = lastBq.previousElementSibling;
      const precededByAttribution = isLikelyAttributionElement(prevEl);
      if (precededByAttribution || !opts.isRichHtml) {
        // Verify nothing substantial follows this blockquote at the container tail.
        let trailingText = '';
        let cursor: Node | null = lastBq.nextSibling;
        while (cursor) {
          trailingText += cursor.textContent ?? '';
          cursor = cursor.nextSibling;
        }
        if (trailingText.trim().length <= 40) {
          toRemove.add(lastBq);
          if (precededByAttribution && prevEl) {
            toRemove.add(prevEl);
          }
        }
      }
    }
  }

  if (toRemove.size === 0) {
    return { hasQuotedHtml: false };
  }

  // Safety guard: ensure removing the quoted blocks still leaves meaningful visible reply text.
  const fullTextLen = (container.textContent ?? '').replace(/\s+/g, ' ').trim().length;
  let removedTextLen = 0;
  for (const el of toRemove) {
    removedTextLen += (el.textContent ?? '').replace(/\s+/g, ' ').trim().length;
  }
  if (fullTextLen - removedTextLen < 8) {
    return { hasQuotedHtml: false };
  }

  if (opts.hideQuoted) {
    for (const el of toRemove) {
      el.remove();
    }
  }

  return { hasQuotedHtml: true };
}
