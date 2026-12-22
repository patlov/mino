export interface ClassifierMessage {
  fromAddr: string;
  fromName: string;
  subject: string;
  snippet: string;
  bodyText?: string | null;
  isSent: boolean;
  headers: Record<string, string | string[]>;
  gmailCategories?: string[];
}

export interface ClassifierThread {
  accountEmail: string;
  userAddresses?: string[];
  subject: string;
  messages: ClassifierMessage[];
}

export type SenderStatsMap = Record<string, { userRepliedCount: number; receivedCount: number }>;

export interface StackOverrideEntry {
  matchKind: 'address' | 'domain';
  matchValue: string;
  bucket: string;
}

export interface ClassificationResult {
  bucket: string;
  source: 'rule' | 'header' | 'llm' | 'user';
  reasons: string[];
  weakSingleSoftSignal: boolean;
}

const PRECEDENCE_BULK_RE = /\b(?:bulk|list|junk)\b/i;
const AUTO_SUBMITTED_NO_RE = /^no$/i;

const HARD_LOCAL_PART_RE =
  /^(?:no-?reply|do-?not-?reply|notifications?|mailer-daemon|mailer|bounce|automated|auto-?confirm|system|robot|bot|orders?|shipping|tracking|delivery|dispatch|receipts?|invoices?|billing|payments?|bestellung(?:en)?|versand|rechnung(?:en)?|paket|sendung|alerts?|security|verify|verification|confirm(?:ation)?|newsletter|digest|promo(?:tions?)?|marketing|offers?|deals?|updates?)(?:[._+-].*)?$/i;
const SOFT_LOCAL_PART_RE =
  /^(?:info|hello|hi|team|support|news|service|kundenservice|kundendienst|kundenbetreuung|customerservice|customercare|care|help|shop|store|bestellservice|kontakt|contact|sales|vertrieb|booking|reservations?|reservierung(?:en)?|buchung|mail|post|office|wordpress)(?:[._+-].*)?$/i;

const ESP_PATTERNS: ReadonlyArray<{ name: string; pattern: RegExp; isMarketingEsp: boolean }> = [
  { name: 'SendGrid', pattern: /sendgrid/i, isMarketingEsp: false },
  { name: 'Mailchimp', pattern: /mailchimp|mcsv\.net|mandrill/i, isMarketingEsp: true },
  { name: 'Mailgun', pattern: /mailgun/i, isMarketingEsp: false },
  { name: 'Amazon SES', pattern: /amazonses/i, isMarketingEsp: false },
  { name: 'Postmark', pattern: /postmarkapp|mtasv\.net/i, isMarketingEsp: false },
  { name: 'Customer.io', pattern: /customer\.io|customeriomail/i, isMarketingEsp: false },
  { name: 'HubSpot', pattern: /hubspot|hs-email/i, isMarketingEsp: true },
  { name: 'Salesforce MC', pattern: /exacttarget|salesforce|sfmc/i, isMarketingEsp: true },
  { name: 'Klaviyo', pattern: /klaviyo|klaviyomail/i, isMarketingEsp: true },
  { name: 'Braze', pattern: /braze|appboy/i, isMarketingEsp: true },
  { name: 'Brevo', pattern: /sendinblue|brevo|sibmail/i, isMarketingEsp: true },
  { name: 'Shopify', pattern: /shopify/i, isMarketingEsp: false },
];

const GMAIL_CATEGORY_TO_BUCKET: Record<string, string> = {
  CATEGORY_PROMOTIONS: 'marketing',
  CATEGORY_SOCIAL: 'social',
  CATEGORY_UPDATES: 'notifications',
  CATEGORY_FORUMS: 'newsletters',
};

const RECEIPT_AND_SHIPPING_DOMAINS: readonly string[] = [
  'dhl.de',
  'dhl.com',
  'dpd.de',
  'dpd.com',
  'ups.com',
  'fedex.com',
  'hermesworld.com',
  'myhermes.de',
  'gls-group.eu',
  'gls-pakete.de',
  'deutschepost.de',
  'amazon.de',
  'amazon.com',
  'amazon.co.uk',
  'paypal.de',
  'paypal.com',
  'klarna.de',
  'klarna.com',
  'ebay.de',
  'ebay.com',
  'zalando.de',
  'zalando.com',
  'otto.de',
  'shopify.com',
];

const RECEIPT_RE =
  /\b(?:your\s+order|order\s*(?:#|number|no\.?|confirm\w*|summary|receipt|shipped|delivered|status|placed|received|update)|thank\s+you\s+for\s+your\s+order|shipping\s+confirm\w*|shipment|has\s+shipped|is\s+on\s+its\s+way|out\s+for\s+delivery|estimated\s+delivery|track\s+your\s+(?:order|package|shipment|parcel)|tracking\s*(?:number|id|code|link|update)|your\s+(?:package|parcel|shipment|invoice|receipt)|your\s+(?:class|table|booking|reservation|appointment)\s+is\s+(?:booked|confirmed)|return\s+label|refund|invoice|receipt|booking|reservation|your\s+payment|payment\s+(?:received|confirm\w*|receipt|processed|succeeded|failed)|bestellbestätigung|versandbestätigung|auftragsbestätigung|bestellnummer|deine\s+bestellung|ihre\s+bestellung|bestellung\s*(?:#|nr\.?|nummer|bei|von|wurde|ist|eingegangen|versandt|bestätigt|ausgeliefert|storniert|komplett|[a-z0-9-]{4,})?|ausgeliefert|sendungsverfolgung|sendungsnummer|paketankündigung|dhl\s+zustellung|im\s+briefkasten\s+zugestellt|(?:dein|ihr)e?\s+(?:[a-zäöüß-]+\s+)?(?:paket|sendung|lieferung|reservierung)|reservierungsbestätigung|denk\s+an\s+deine\s+reservierung|(?:paket|sendung)\s+(?:ist\s+unterwegs|liegt\s+bei|wurde\b.*\bzugestellt|wird\b.*\bzugestellt|abholbereit)|in\s+zustellung|packstation|lieferschein|lieferung|rechnung|quittung|beleg|buchung|buchungsbestätigung|zahlungsbestätigung|stornierung|retoure|rücksendung|erstattung)\b|\b(?:order|invoice|confirmation|bestellung|rechnung)\s*(?:#|nr\.?\s*\d|über\b|vom\b|(?=[a-z0-9-]*\d)[a-z0-9-]{4,})/i;

/**
 * Unambiguous transactional subject patterns that identify automated order/shipping/invoice
 * mail even when sent from a custom shop address without List-Unsubscribe headers.
 * Only evaluated for unknown senders the user has never replied to or participated with.
 */
const TRANSACTIONAL_SUBJECT_RE =
  /\b(?:order\s*(?:confirm\w*|summary|receipt|shipped|delivered|status|update|#|number|no\.?)|shipping\s+confirm\w*|tracking\s*(?:number|update|info)|track\s+your\s+(?:order|package|shipment)|out\s+for\s+delivery|your\s+order\s+(?:has|is|#)|your\s+(?:package|parcel|shipment)\s+(?:has|is)|your\s+(?:invoice|receipt)\b|your\s+(?:class|table|booking|reservation|appointment)\s+is\s+(?:booked|confirmed)|payment\s+(?:confirm\w*|receipt|received)|bestellbestätigung|versandbestätigung|auftragsbestätigung|sendungsverfolgung|sendungsnummer|paketankündigung|im\s+briefkasten\s+zugestellt|(?:dein|ihr)e?\s+(?:[a-zäöüß-]+\s+)?(?:paket|sendung|lieferung|bestellung|rechnung|reservierung)|reservierungsbestätigung|denk\s+an\s+deine\s+reservierung|bestellung\s+(?:bei|von|wurde|ist|eingegangen|versandt|bestätigt|ausgeliefert|storniert|komplett|[a-z0-9-]{4,})|wurde\s+(?:ausgeliefert|versandt|zugestellt|storniert)|rechnung\s+(?:über|nr\.?|vom\b|#|(?=[a-z0-9-]*\d)[a-z0-9-]{4,})|buchungsbestätigung|zahlungsbestätigung|retourenschein)\b|\b(?:invoice|receipt|order|rechnung|bestellung)\s*(?:#|nr\.?)\s*[\w-]+\b/i;

/**
 * Unambiguous automated security/OTP/account/CMS notification subjects from unknown un-replied senders.
 */
const AUTOMATED_NOTIFICATION_SUBJECT_RE =
  /\b(?:verification\s+code|security\s+code|one-time(?:\s+(?:code|password|passcode|pin))?|einmal-?code|bestätigungscode|sicherheitscode|verifizierungscode|anmeldecode|2fa|otp|login\s+alert|new\s+sign-?in|password\s+reset|reset\s+your\s+password|passwort\s+zurücksetzen|activate\s+your\b.*\baccount|confirm\s+your\s+(?:email|account)|verify\s+your\s+(?:email|account)|konto\s+aktivieren|deine\s+website\s+wurde\s+auf\s+wordpress)\b/i;

/**
 * Unambiguous automated listing/review/promotional alert subjects from unknown un-replied senders.
 */
const AUTOMATED_MARKETING_SUBJECT_RE =
  /\b(?:neue\s+immobilie|suchauftrag|preisalarm|share\s+your\s+thoughts\s+about|rate\s+your\s+(?:order|experience)|how\s+was\s+your\s+order|bewerte\s+(?:deine|ihre)\s+(?:bestellung|erfahrung))\b/i;

const REVIEW_REQUEST_RE =
  /\b(?:share\s+your\s+thoughts\s+about|rate\s+your\s+(?:order|experience)|how\s+was\s+your\s+order|leave\s+a\s+review|bewerte\s+(?:deine|ihre)\s+(?:bestellung|erfahrung))\b/i;

const PRODUCT_NOTIFICATION_DOMAINS: readonly string[] = [
  'github.com',
  'linear.app',
  'slack.com',
  'atlassian.net',
  'jira.com',
  'notion.so',
  'vercel.com',
  'sentry.io',
  'figma.com',
  'apple.com',
  'stripe.com',
  'gitlab.com',
  'cloudflare.com',
  'aws.amazon.com',
];

const NOTIFICATION_CONTENT_RE =
  /\b(?:verification\s+code|security\s+code|2fa|one-time(?:\s+(?:code|password|passcode|pin))?|einmal-?code|bestätigungscode|sicherheitscode|verifizierungscode|anmeldecode|otp|login\s+alert|new\s+sign-?in|password\s+reset|reset\s+your\s+password|passwort\s+zurücksetzen|confirm\s+your\s+(?:email|account)|verify\s+your\s+(?:email|account)|activate\s+your\b.*\baccount|konto\s+aktivieren|deine\s+website\s+wurde\s+auf\s+wordpress)\b/i;

const SOCIAL_DOMAINS: readonly string[] = [
  'linkedin.com',
  'x.com',
  'twitter.com',
  'facebookmail.com',
  'instagram.com',
  'redditmail.com',
  'discord.com',
  'meetup.com',
  'bsky.app',
  'threads.net',
  'quora.com',
];

const NEWSLETTER_DOMAINS: readonly string[] = [
  'substack.com',
  'beehiiv.com',
  'buttondown.email',
  'ghost.io',
  'convertkit.com',
  'revue.email',
  'medium.com',
];

const NEWSLETTER_CONTENT_RE = /\b(?:digest|newsletter|weekly roundup)\b/i;

const MARKETING_CONTENT_RE =
  /(?:\d+\s*)?%\s*off\b|\b(?:sale|discount|limited\s+time|promo(?:tion|tional)?|offer|black\s+friday|cyber\s+monday|coupon|save\s+\$?\d+|new\s+arrival|product\s+launch|webinar|free\s+trial|neue\s+immobilie|suchauftrag|preisalarm|share\s+your\s+thoughts\s+about|bewerte\s+(?:deine|ihre)|rabatt|angebot|gutschein)\b/i;

function normalizeAddress(email: string): string {
  const trimmed = email.trim();
  if (!trimmed) {
    return '';
  }
  const angleMatch = trimmed.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
}

/**
 * Extracts the sender domain, unwrapping Apple Hide My Email relay addresses
 * such as `pragmaticengineer+deepdives_at_substack_com_5xr9sswykc8802_be1c174e@icloud.com` -> `substack.com`.
 */
export function extractDomain(email: string): string {
  const normalized = normalizeAddress(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) {
    return '';
  }
  const local = normalized.slice(0, atIndex).trim();
  const domain = normalized.slice(atIndex + 1).trim();
  if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com') {
    const relayMatch = /_at_([a-z0-9_]+)_[a-z0-9]{8,}_[a-f0-9]{6,}$/i.exec(local);
    if (relayMatch?.[1]) {
      const unwrapped = relayMatch[1].replace(/_/g, '.').toLowerCase();
      if (unwrapped.includes('.')) {
        return unwrapped;
      }
    }
  }
  return domain;
}

function extractLocalPart(email: string): string {
  const normalized = normalizeAddress(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) {
    return '';
  }
  return normalized.slice(0, atIndex).trim();
}

function matchesDomain(domain: string, target: string): boolean {
  return domain === target || domain.endsWith(`.${target}`);
}

function isGoogleNotificationSender(addr: string, domain: string): boolean {
  if (!matchesDomain(domain, 'google.com')) {
    return false;
  }
  const local = extractLocalPart(addr);
  return (
    /(?:accounts|calendar|security|no-?reply)/i.test(local) ||
    /(?:accounts|calendar|security)\./i.test(domain)
  );
}

function buildNormalizedHeaders(headers: Record<string, string | string[]>): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.toLowerCase();
    const values = Array.isArray(rawVal) ? rawVal : [rawVal];
    const cleaned = values.map((v) => String(v).trim()).filter((v) => v.length > 0);
    if (cleaned.length === 0) {
      continue;
    }
    const existing = map.get(key);
    if (existing) {
      existing.push(...cleaned);
    } else {
      map.set(key, cleaned);
    }
  }
  return map;
}

function extractGmailCategories(msg: ClassifierMessage, headers: Map<string, string[]>): string[] {
  const found = new Set<string>();
  const addTokens = (raw: string): void => {
    for (const token of raw.split(/[\s,]+/)) {
      const upper = token.trim().toUpperCase();
      if (upper in GMAIL_CATEGORY_TO_BUCKET) {
        found.add(upper);
      }
    }
  };
  if (msg.gmailCategories) {
    for (const cat of msg.gmailCategories) {
      addTokens(cat);
    }
  }
  const headerVals = headers.get('x-gmail-categories');
  if (headerVals) {
    for (const val of headerVals) {
      addTokens(val);
    }
  }
  return [...found];
}

export function classify(
  thread: ClassifierThread,
  senderStats: SenderStatsMap,
  overrides: readonly StackOverrideEntry[],
): ClassificationResult {
  const userAddressSet = new Set<string>();
  const addUserAddr = (addr: string): void => {
    const normalized = normalizeAddress(addr);
    if (normalized) {
      userAddressSet.add(normalized);
    }
  };
  addUserAddr(thread.accountEmail);
  if (thread.userAddresses) {
    for (const addr of thread.userAddresses) {
      addUserAddr(addr);
    }
  }

  const primaryMsg =
    thread.messages.find(
      (msg) => !msg.isSent && !userAddressSet.has(normalizeAddress(msg.fromAddr)),
    ) ?? thread.messages[0];
  const primaryAddr = primaryMsg ? normalizeAddress(primaryMsg.fromAddr) : '';
  const primaryDomain = extractDomain(primaryAddr);

  // Step 1: User override (exact address takes precedence over domain).
  if (primaryAddr) {
    const addressOverride = overrides.find(
      (ov) => ov.matchKind === 'address' && ov.matchValue.trim().toLowerCase() === primaryAddr,
    );
    if (addressOverride) {
      return {
        bucket: addressOverride.bucket,
        source: 'user',
        reasons: [`User override for address ${primaryAddr}`],
        weakSingleSoftSignal: false,
      };
    }
  }
  if (primaryDomain) {
    const domainOverride = overrides.find(
      (ov) =>
        ov.matchKind === 'domain' &&
        ov.matchValue.trim().toLowerCase().replace(/^@/, '') === primaryDomain,
    );
    if (domainOverride) {
      return {
        bucket: domainOverride.bucket,
        source: 'user',
        reasons: [`User override for domain ${primaryDomain}`],
        weakSingleSoftSignal: false,
      };
    }
  }

  // Step 2: Sent by me / thread I took part in.
  const userParticipated = thread.messages.some(
    (msg) => msg.isSent || userAddressSet.has(normalizeAddress(msg.fromAddr)),
  );
  if (userParticipated) {
    return {
      bucket: 'personal',
      source: 'rule',
      reasons: ['User participated in thread'],
      weakSingleSoftSignal: false,
    };
  }

  // Step 3: Known human (previously replied to primary sender).
  if (primaryAddr && (senderStats[primaryAddr]?.userRepliedCount ?? 0) > 0) {
    return {
      bucket: 'personal',
      source: 'rule',
      reasons: ['Previously replied to sender'],
      weakSingleSoftSignal: false,
    };
  }

  // Step 4: Automation signals.
  const hardSignals = new Map<string, string>();
  const softSignals = new Map<string, string>();
  let hasHeaderSignal = false;
  let hasListUnsubscribe = false;
  let hasListId = false;
  const detectedEsps = new Set<string>();
  const gmailCategories = new Set<string>();

  for (const msg of thread.messages) {
    const headers = buildNormalizedHeaders(msg.headers);

    if (headers.has('list-unsubscribe')) {
      hasListUnsubscribe = true;
      hasHeaderSignal = true;
      hardSignals.set('header:list-unsubscribe', 'List-Unsubscribe header present');
    }

    if (headers.has('list-id')) {
      hasListId = true;
      hasHeaderSignal = true;
      hardSignals.set('header:list-id', 'List-Id header present');
    }

    const precedenceVals = headers.get('precedence');
    if (precedenceVals?.some((v) => PRECEDENCE_BULK_RE.test(v))) {
      hasHeaderSignal = true;
      hardSignals.set('header:precedence', 'Precedence header indicates bulk/list mail');
    }

    const autoSubmittedVals = headers.get('auto-submitted');
    if (autoSubmittedVals?.some((v) => !AUTO_SUBMITTED_NO_RE.test(v))) {
      hasHeaderSignal = true;
      hardSignals.set('header:auto-submitted', 'Auto-Submitted header present');
    }

    const localPart = extractLocalPart(msg.fromAddr);
    if (localPart) {
      if (HARD_LOCAL_PART_RE.test(localPart)) {
        hardSignals.set(`local:${localPart}`, `Automated sender address (${localPart}@)`);
      } else if (SOFT_LOCAL_PART_RE.test(localPart)) {
        softSignals.set(`local:${localPart}`, `Role sender address (${localPart}@)`);
      }
    }

    const espHeaderText = [
      ...(headers.get('received') ?? []),
      ...(headers.get('x-mailer') ?? []),
      ...(headers.get('return-path') ?? []),
    ].join('\n');
    if (espHeaderText) {
      for (const esp of ESP_PATTERNS) {
        if (esp.pattern.test(espHeaderText)) {
          hasHeaderSignal = true;
          detectedEsps.add(esp.name);
          softSignals.set(`esp:${esp.name}`, `ESP fingerprint: ${esp.name}`);
        }
      }
    }

    for (const cat of extractGmailCategories(msg, headers)) {
      hasHeaderSignal = true;
      gmailCategories.add(cat);
      hardSignals.set(`gmail:${cat}`, `Gmail category: ${cat}`);
    }

    const msgDomain = extractDomain(msg.fromAddr);
    const isProductDomain =
      msgDomain && PRODUCT_NOTIFICATION_DOMAINS.some((d) => matchesDomain(msgDomain, d));
    if (
      msgDomain &&
      !isProductDomain &&
      RECEIPT_AND_SHIPPING_DOMAINS.some((d) => matchesDomain(msgDomain, d))
    ) {
      hardSignals.set(
        `commerce-domain:${msgDomain}`,
        `Known commerce/shipping domain (${msgDomain})`,
      );
    }
  }

  // Also detect unambiguous automated subjects (orders/invoices/tracking, OTP/account alerts, listing alerts)
  // from unknown senders the user has never replied to.
  if (hardSignals.size === 0 && softSignals.size === 0) {
    const subjectsText = [thread.subject, ...thread.messages.map((m) => m.subject)].join('\n');
    if (TRANSACTIONAL_SUBJECT_RE.test(subjectsText)) {
      hardSignals.set('subject:transactional', 'Transactional order/shipping/invoice subject');
    } else if (AUTOMATED_NOTIFICATION_SUBJECT_RE.test(subjectsText)) {
      hardSignals.set(
        'subject:notification',
        'Automated security/OTP/account notification subject',
      );
    } else if (AUTOMATED_MARKETING_SUBJECT_RE.test(subjectsText)) {
      hardSignals.set('subject:marketing', 'Automated listing/review/promotional alert subject');
    }
  }

  // Step 6: No signals at all -> plain mail from unknown sender defaults to personal.
  if (hardSignals.size === 0 && softSignals.size === 0) {
    return {
      bucket: 'personal',
      source: 'rule',
      reasons: ['No automation signals detected'],
      weakSingleSoftSignal: false,
    };
  }

  // Step 5: Pick stack for automated mail.
  const source: 'header' | 'rule' = hasHeaderSignal ? 'header' : 'rule';
  const reasons: string[] = [...hardSignals.values(), ...softSignals.values()];

  const subjectAndSnippet = [
    thread.subject,
    ...thread.messages.flatMap((m) => [m.subject, m.snippet]),
  ].join('\n');

  const fullText = [subjectAndSnippet, ...thread.messages.map((m) => m.bodyText ?? '')].join('\n');

  const senderAndSubject = [
    thread.subject,
    ...thread.messages.flatMap((m) => [m.subject, m.fromName, m.fromAddr]),
  ].join('\n');

  const senderEntries = thread.messages
    .map((m) => {
      const addr = normalizeAddress(m.fromAddr);
      return { addr, domain: extractDomain(addr) };
    })
    .filter((entry) => entry.domain.length > 0);

  let bucket = 'other';

  // 5.1 Receipts (keywords or known commerce/shipping carrier domains, excluding review solicitations,
  // product notification subdomains like aws.amazon.com, and long newsletter essays that casually mention receipt words in their body)
  const matchedNewsletterDomainEarly = senderEntries.find((entry) =>
    NEWSLETTER_DOMAINS.some((d) => matchesDomain(entry.domain, d)),
  );
  const matchedCommerceDomain = senderEntries.some(
    (entry) =>
      !PRODUCT_NOTIFICATION_DOMAINS.some((d) => matchesDomain(entry.domain, d)) &&
      RECEIPT_AND_SHIPPING_DOMAINS.some((d) => matchesDomain(entry.domain, d)),
  );
  const receiptSearchText = matchedNewsletterDomainEarly ? subjectAndSnippet : fullText;
  if (
    !REVIEW_REQUEST_RE.test(subjectAndSnippet) &&
    (RECEIPT_RE.test(receiptSearchText) || matchedCommerceDomain)
  ) {
    bucket = 'receipts';
    reasons.push('Matched receipt/order/shipping signal');
  }

  // 5.2 Notifications (known product domains or 2FA / security patterns)
  if (bucket === 'other') {
    const matchedProductDomain = senderEntries.find(
      (entry) =>
        PRODUCT_NOTIFICATION_DOMAINS.some((d) => matchesDomain(entry.domain, d)) ||
        isGoogleNotificationSender(entry.addr, entry.domain),
    );
    if (matchedProductDomain) {
      bucket = 'notifications';
      reasons.push(`Product notification domain (${matchedProductDomain.domain})`);
    } else if (NOTIFICATION_CONTENT_RE.test(subjectAndSnippet)) {
      bucket = 'notifications';
      reasons.push('Matched verification/security alert pattern');
    }
  }

  // 5.3 Social (checked before list-id newsletter fallback so social mail with List-Id stays social)
  if (bucket === 'other') {
    const matchedSocial = senderEntries.find((entry) =>
      SOCIAL_DOMAINS.some((d) => matchesDomain(entry.domain, d)),
    );
    if (matchedSocial) {
      bucket = 'social';
      reasons.push(`Social platform domain (${matchedSocial.domain})`);
    }
  }

  // 5.4 Newsletters (platform domains, explicit newsletter/digest keywords, or non-promotional List-Id)
  if (bucket === 'other') {
    const matchedNewsletterDomain = senderEntries.find((entry) =>
      NEWSLETTER_DOMAINS.some((d) => matchesDomain(entry.domain, d)),
    );
    if (matchedNewsletterDomain) {
      bucket = 'newsletters';
      reasons.push(`Newsletter platform domain (${matchedNewsletterDomain.domain})`);
    } else if (NEWSLETTER_CONTENT_RE.test(senderAndSubject)) {
      bucket = 'newsletters';
      reasons.push('Matched newsletter/digest keywords');
    } else if (hasListId && !MARKETING_CONTENT_RE.test(subjectAndSnippet)) {
      bucket = 'newsletters';
      reasons.push('List-Id header indicates mailing list or newsletter');
    }
  }

  // 5.5 Gmail categories map
  if (bucket === 'other' && gmailCategories.size > 0) {
    const priorityOrder = [
      'CATEGORY_SOCIAL',
      'CATEGORY_FORUMS',
      'CATEGORY_UPDATES',
      'CATEGORY_PROMOTIONS',
    ];
    for (const cat of priorityOrder) {
      if (gmailCategories.has(cat)) {
        bucket = GMAIL_CATEGORY_TO_BUCKET[cat];
        reasons.push(`Mapped ${cat} to ${bucket}`);
        break;
      }
    }
  }

  // 5.6 Marketing
  if (bucket === 'other') {
    if (MARKETING_CONTENT_RE.test(subjectAndSnippet)) {
      bucket = 'marketing';
      reasons.push('Matched promotional/marketing keywords');
    } else if (hasListUnsubscribe) {
      const marketingEsp = ESP_PATTERNS.find(
        (esp) => esp.isMarketingEsp && detectedEsps.has(esp.name),
      );
      if (marketingEsp) {
        bucket = 'marketing';
        reasons.push(`Marketing ESP (${marketingEsp.name}) with List-Unsubscribe`);
      }
    }
  }

  const weakSingleSoftSignal =
    bucket === 'other' && hardSignals.size === 0 && softSignals.size === 1;

  return {
    bucket,
    source,
    reasons,
    weakSingleSoftSignal,
  };
}
