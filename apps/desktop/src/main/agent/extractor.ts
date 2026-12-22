import type { ExtractionKind, ThreadExtraction } from '../../shared/ipc.js';
import type { MailDatabase } from '../db/index.js';

const DAY_MS = 86_400_000;
const OTP_RECENT_WINDOW_MS = 7 * DAY_MS;

export interface ExtractorMessageInput {
  fromAddr: string;
  fromName: string;
  subject: string;
  snippet: string;
  bodyText: string | null;
  isSent: boolean;
  date: number;
}

export interface ThreadExtractionInput {
  threadId: number;
  subject: string;
  bucket: string;
  lastDate: number;
  unreadCount: number;
  messages: ExtractorMessageInput[];
  now?: number;
}

type ExtractedFields = Omit<ThreadExtraction, 'updatedAt'>;

const KNOWN_BRAND_MAP: Record<string, string> = {
  dhl: 'DHL',
  ups: 'UPS',
  dpd: 'DPD',
  gls: 'GLS',
  fedex: 'FedEx',
  hermes: 'Hermes',
  myhermes: 'Hermes',
  amazon: 'Amazon',
  bmw: 'BMW',
  paypal: 'PayPal',
  immoscout24: 'ImmoScout24',
  immobilienscout24: 'ImmoScout24',
  zazzle: 'Zazzle',
  github: 'GitHub',
  google: 'Google',
  apple: 'Apple',
  stripe: 'Stripe',
};

const GENERIC_SUBDOMAINS = new Set([
  'mail',
  'email',
  'e-mail',
  'news',
  'newsletter',
  'noreply',
  'no-reply',
  'notifications',
  'notification',
  'notify',
  'info',
  'service',
  'billing',
  'support',
  'account',
  'accounts',
  'orders',
  'order',
  'shop',
  'www',
  'm',
  'de',
  'en',
]);

function extractVendor(fromName: string, fromAddr: string): string | null {
  const cleanedName = fromName
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanedName && !cleanedName.includes('@')) {
    const lowered = cleanedName.toLowerCase();
    if (KNOWN_BRAND_MAP[lowered]) {
      return KNOWN_BRAND_MAP[lowered];
    }
    return cleanedName.length > 60 ? cleanedName.slice(0, 60).trim() : cleanedName;
  }

  const atIdx = fromAddr.lastIndexOf('@');
  if (atIdx === -1) {
    return null;
  }
  const domain = fromAddr
    .slice(atIdx + 1)
    .toLowerCase()
    .replace(/[>\s]+$/g, '');
  const parts = domain.split('.').filter(Boolean);
  if (parts.length === 0) {
    return null;
  }

  // Pick the registrable-ish label (skip TLD and generic mail subdomains).
  const candidateParts = parts.length >= 2 ? parts.slice(0, -1) : parts;
  let chosen = candidateParts[candidateParts.length - 1] ?? parts[0];
  for (let i = candidateParts.length - 1; i >= 0; i -= 1) {
    const part = candidateParts[i];
    if (!GENERIC_SUBDOMAINS.has(part)) {
      chosen = part;
      break;
    }
  }

  if (KNOWN_BRAND_MAP[chosen]) {
    return KNOWN_BRAND_MAP[chosen];
  }
  return chosen ? chosen.charAt(0).toUpperCase() + chosen.slice(1) : null;
}

function makeBaseExtraction(
  threadId: number,
  kind: ExtractionKind,
  label: string,
  vendor: string | null,
): ExtractedFields {
  return {
    threadId,
    kind,
    label,
    code: null,
    amountValue: null,
    amountCurrency: null,
    dueDate: null,
    vendor,
    carrier: null,
    trackingNumber: null,
    trackingUrl: null,
    status: null,
    followupDirection: null,
    waitingDays: null,
  };
}

// ---------------------------------------------------------------------------
// 1. OTP / Verification Code
// ---------------------------------------------------------------------------

const STRONG_OTP_KEYWORD_RE =
  /\b(?:one[- ]time\s+(?:code|passcode|password)|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|confirmation\s+code|auth(?:entication)?\s+code|passcode|2fa|mfa|otp|einmal[- ]?code|einmalpasswort|bestätigungs[- ]?code|bestaetigungs[- ]?code|sicherheits[- ]?code|verifizierungs[- ]?code|anmelde[- ]?code|prüf[- ]?code|pruef[- ]?code|zugangs[- ]?code|freischalt[- ]?code)\b/i;

const PROMO_CODE_RE =
  /\b(?:promo(?:tion)?\s*code|discount\s*code|coupon\s*code|voucher\s*code|rabatt[- ]?code|gutschein[- ]?code|aktions[- ]?code)\b/i;

const DIRECT_OTP_PATTERNS: readonly RegExp[] = [
  /(?:einmal[- ]?code|bestätigungs[- ]?code|bestaetigungs[- ]?code|sicherheits[- ]?code|verifizierungs[- ]?code|anmelde[- ]?code|prüf[- ]?code|pruef[- ]?code|zugangs[- ]?code|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|one[- ]time\s+(?:code|passcode|password)|passcode|auth(?:entication)?\s+code|confirmation\s+code|2fa\s+code|mfa\s+code|otp|(?:dein|ihr|your)\s+(?:persönlicher\s+)?code|\bcode)(?:\s+(?:ist|lautet|is))?\s*[:=\-–—]?\s*(\d{3}[\s-]\d{3}|\d{4,8})(?![\d.,/%]|[-/]\d)/gi,
  /(?:einmal[- ]?code|bestätigungs[- ]?code|bestaetigungs[- ]?code|sicherheits[- ]?code|verifizierungs[- ]?code|anmelde[- ]?code|prüf[- ]?code|pruef[- ]?code|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|one[- ]time\s+(?:code|passcode|password)|passcode|confirmation\s+code|otp|(?:dein|ihr|your)\s+code|\bcode)(?:\s+(?:ist|lautet|is))?\s*[:=\-–—]?\s*([A-Z0-9]{6})\b/gi,
];

const NON_OTP_CONTEXT_BEFORE_RE =
  /(?:rechnung|invoice|bestellung|bestellnummer|order|kundennummer|customer|auftrag|vertrag|ref\.?|nr\.?|no\.?|plz|zip|tel\.?|telefon|phone|fax|mobil|©|copyright|stand|jahr|year|€|\$|£|eur|usd|gbp|chf)\s*[:#-]?\s*$/i;

const NON_OTP_CONTEXT_AFTER_RE =
  /^\s*(?:€|\$|£|\b(?:eur|euro|usd|gbp|chf)\b|\b(?:berlin|hamburg|münchen|köln|frankfurt|stuttgart|düsseldorf|leipzig|dortmund|essen|bremen|dresden|hannover|nürnberg)\b)/i;

function isYearLike(token: string): boolean {
  if (!/^\d{4}$/.test(token)) {
    return false;
  }
  const n = Number.parseInt(token, 10);
  return n >= 1990 && n <= 2099;
}

function isValidAlphanumericOtp(raw: string): boolean {
  // Require strict uppercase in original text, length 6, with at least one letter and one digit.
  return /^[A-Z0-9]{6}$/.test(raw) && /[A-Z]/.test(raw) && /\d/.test(raw);
}

function isCandidateInBadContext(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 32), start);
  const after = text.slice(end, Math.min(text.length, end + 24));

  // Reject numbers directly attached to dates, decimals, phone prefixes, or hashes
  if (/[+.,/#-]$/.test(before) || /^[.,/-]\d/.test(after)) {
    return true;
  }
  if (/\+\d{1,3}\s*$/.test(before)) {
    return true;
  }
  if (NON_OTP_CONTEXT_BEFORE_RE.test(before)) {
    return true;
  }
  if (NON_OTP_CONTEXT_AFTER_RE.test(after)) {
    return true;
  }
  return false;
}

function extractOtpCode(text: string): string | null {
  // 1. Direct keyword-adjacent numeric or uppercase alphanumeric code
  for (let i = 0; i < DIRECT_OTP_PATTERNS.length; i += 1) {
    const pattern = new RegExp(DIRECT_OTP_PATTERNS[i].source, DIRECT_OTP_PATTERNS[i].flags);
    for (const match of text.matchAll(pattern)) {
      const rawCapture = match[1];
      if (!rawCapture) {
        continue;
      }
      const matchStart = match.index ?? 0;
      const captureOffset = match[0].lastIndexOf(rawCapture);
      const tokenStart = matchStart + captureOffset;
      const tokenEnd = tokenStart + rawCapture.length;

      if (i === 0) {
        const normalized = rawCapture.replace(/[\s-]/g, '');
        if (!/^\d{4,8}$/.test(normalized) || isYearLike(normalized)) {
          continue;
        }
        if (isCandidateInBadContext(text, tokenStart, tokenEnd)) {
          continue;
        }
        return normalized;
      }

      // Alphanumeric pattern: verify strict uppercase in the raw input slice
      const exactSlice = text.slice(tokenStart, tokenEnd);
      if (!isValidAlphanumericOtp(exactSlice)) {
        continue;
      }
      if (isCandidateInBadContext(text, tokenStart, tokenEnd)) {
        continue;
      }
      return exactSlice;
    }
  }

  // 2. Standalone code on its own line
  const standaloneLineRe = /^[ \t]*(\d{3}[\s-]\d{3}|\d{4,8}|[A-Z0-9]{6})[ \t]*$/gm;
  for (const match of text.matchAll(standaloneLineRe)) {
    const raw = match[1];
    if (!raw) {
      continue;
    }
    const normalized = raw.replace(/[\s-]/g, '');
    if (/^\d{4,8}$/.test(normalized)) {
      if (!isYearLike(normalized)) {
        return normalized;
      }
      continue;
    }
    if (isValidAlphanumericOtp(raw)) {
      return raw;
    }
  }

  // 3. Fallback numeric scan (prefer 6-digit codes, avoid years/dates/invoices/zips/phones)
  const numericCandidates: Array<{ code: string; score: number }> = [];
  const digitRe = /\b(\d{4,8})\b/g;
  for (const match of text.matchAll(digitRe)) {
    const code = match[1];
    if (!code || isYearLike(code)) {
      continue;
    }
    const start = match.index ?? 0;
    const end = start + code.length;
    if (isCandidateInBadContext(text, start, end)) {
      continue;
    }
    const score = code.length === 6 ? 3 : code.length === 5 || code.length === 8 ? 2 : 1;
    numericCandidates.push({ code, score });
  }

  if (numericCandidates.length > 0) {
    numericCandidates.sort((a, b) => b.score - a.score);
    return numericCandidates[0].code;
  }

  return null;
}

function tryExtractOtp(
  input: ThreadExtractionInput,
  sortedMessages: ExtractorMessageInput[],
  now: number,
): ExtractedFields | null {
  // Check messages newest-first so the freshest OTP wins.
  for (let i = sortedMessages.length - 1; i >= 0; i -= 1) {
    const msg = sortedMessages[i];
    const subjectText = msg.subject || input.subject;
    const bodyText = msg.bodyText ?? msg.snippet ?? '';
    const combined = `${subjectText}\n${msg.snippet}\n${bodyText}`;

    const hasStrongKeyword = STRONG_OTP_KEYWORD_RE.test(combined);
    if (!hasStrongKeyword) {
      continue;
    }
    if (PROMO_CODE_RE.test(combined) && !STRONG_OTP_KEYWORD_RE.test(subjectText)) {
      continue;
    }

    const code = extractOtpCode(combined);
    if (!code) {
      continue;
    }

    const msgAge = now - (msg.date || input.lastDate);
    const isRecent = msgAge <= OTP_RECENT_WINDOW_MS;
    const isClearlyOtp =
      STRONG_OTP_KEYWORD_RE.test(subjectText) || STRONG_OTP_KEYWORD_RE.test(combined);

    if (!isRecent && !isClearlyOtp) {
      continue;
    }

    const vendor = extractVendor(msg.fromName, msg.fromAddr);
    const result = makeBaseExtraction(input.threadId, 'otp', `Code ${code}`, vendor);
    result.code = code;
    return result;
  }

  return null;
}

// ---------------------------------------------------------------------------
// 2. Delivery / Parcel
// ---------------------------------------------------------------------------

type CarrierName = 'DHL' | 'Hermes' | 'UPS' | 'DPD' | 'GLS' | 'FedEx' | 'Amazon';

const CARRIER_RULES: ReadonlyArray<{ name: CarrierName; pattern: RegExp }> = [
  { name: 'DHL', pattern: /\bdhl\b|dhl\.de|dhl\.com|dhlpaket/i },
  { name: 'Hermes', pattern: /\bhermes\b|myhermes\.de|hermesworld/i },
  // Case-sensitive uppercase UPS (excluding hyphenated words like "start-ups" / "follow-ups")
  { name: 'UPS', pattern: /(?<![A-Za-z-])UPS(?![A-Za-z-])|ups\.com/ },
  { name: 'DPD', pattern: /\bdpd\b|dpd\.de|dpd\.com/i },
  { name: 'GLS', pattern: /\bgls\b|gls-group|gls-pakete/i },
  { name: 'FedEx', pattern: /\bfedex\b|fedex\.com/i },
  { name: 'Amazon', pattern: /\bamazon\b|amazon\.de|amazon\.com/i },
];

const DELIVERY_SIGNAL_RE =
  /\b(?:sendungsverfolgung|sendungsnummer|sendungs-?nr|paket|paketankündigung|zustellung|zugestellt|versandt|versendet|versandbestätigung|ausgeliefert|in\s+zustellung|heute\s+zugestellt|unterwegs|out\s+for\s+delivery|shipped|delivered|tracking\s*(?:number|no\.?|nr\.?|id|code|#)|parcel|shipment|delivery|arriving\s+today|on\s+(?:its|the)\s+way|in\s+transit)\b/i;

// High-precision parcel/shipping phrases safe to match inside longer bodies (excludes generic prose words like "delivered" or "shipped").
const STRONG_PARCEL_BODY_SIGNAL_RE =
  /\b(?:sendungsverfolgung|sendungsnummer|sendungs-?nr|paketankündigung|versandbestätigung|in\s+zustellung|heute\s+zugestellt|packstation|out\s+for\s+delivery|tracking\s*(?:number|no\.?|nr\.?|id|code|#)|your\s+(?:package|parcel|shipment|order\s+has\s+shipped)|arriving\s+today|paket\s+(?:ist|wurde|wird))\b/i;

const DEDICATED_CARRIER_SENDER_RE =
  /@(?:[\w-]+\.)*(?:dhl\.(?:de|com)|myhermes\.de|hermesworld\.com|ups\.com|dpd\.(?:de|com)|gls-group\.eu|gls-pakete\.de|fedex\.com)$/i;

const STATUS_OUT_FOR_DELIVERY_RE =
  /\b(?:out\s+for\s+delivery|in\s+zustellung|befindet\s+sich\s+in\s+(?:der\s+)?zustellung|heute\s+zugestellt|zustellung\s+heute|wird\s+heute\s+(?:geliefert|zugestellt)|kommt\s+heute|arriving\s+today|delivery\s+today)\b/i;

const STATUS_DELIVERED_RE =
  /\b(?:delivered|zugestellt|ausgeliefert|abgeliefert|erfolgreich\s+zugestellt|wurde\s+geliefert|has\s+been\s+delivered|was\s+delivered|abgelegt|beim\s+nachbarn\s+abgegeben)\b/i;

const STATUS_SHIPPED_RE =
  /\b(?:shipped|versandt|versendet|unterwegs|in\s+transit|dispatched|on\s+(?:its|the)\s+way|versandbestätigung|auf\s+dem\s+weg)\b/i;

const LABELED_TRACKING_RE =
  /(?:sendungsnummer|sendungs-?nr\.?|sendungs-?id|paketnummer|tracking\s*(?:number|no\.?|nr\.?|id|code|#))(?:\s+(?:ist|lautet|is))?\s*[:#=\-–—]?\s*([A-Z0-9]{8,24})\b/gi;

const UPS_TRACKING_RE = /\b(1Z[A-Z0-9]{16})\b/i;

function detectCarrier(text: string, fromAddr: string, fromName: string): CarrierName | null {
  const senderContext = `${fromName} ${fromAddr}`;
  for (const rule of CARRIER_RULES) {
    if (rule.name !== 'Amazon' && rule.pattern.test(senderContext)) {
      return rule.name;
    }
  }
  for (const rule of CARRIER_RULES) {
    if (rule.name !== 'Amazon' && rule.pattern.test(text)) {
      return rule.name;
    }
  }
  const amazonRule = CARRIER_RULES[CARRIER_RULES.length - 1];
  if (amazonRule.pattern.test(senderContext) || amazonRule.pattern.test(text)) {
    return 'Amazon';
  }
  return null;
}

function detectDeliveryStatus(text: string): 'Delivered' | 'Out for delivery' | 'Shipped' {
  if (STATUS_OUT_FOR_DELIVERY_RE.test(text)) {
    return 'Out for delivery';
  }
  if (STATUS_DELIVERED_RE.test(text)) {
    return 'Delivered';
  }
  if (STATUS_SHIPPED_RE.test(text)) {
    return 'Shipped';
  }
  return 'Shipped';
}

function hasEnoughDigits(token: string, minDigits: number): boolean {
  let count = 0;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      count += 1;
    }
  }
  return count >= minDigits;
}

function extractTrackingNumber(text: string, carrier: CarrierName | null): string | null {
  // 1. Explicit UPS 1Z format anywhere
  const upsMatch = UPS_TRACKING_RE.exec(text);
  if (upsMatch?.[1]) {
    return upsMatch[1].toUpperCase();
  }

  // 2. Explicitly labeled tracking / Sendungsnummer
  const labeledRe = new RegExp(LABELED_TRACKING_RE.source, LABELED_TRACKING_RE.flags);
  for (const match of text.matchAll(labeledRe)) {
    const candidate = match[1];
    if (candidate && hasEnoughDigits(candidate, 6)) {
      return candidate.toUpperCase();
    }
  }

  // 3. Carrier-specific unlabeled formats
  if (carrier === 'DHL') {
    const dhlAlnum = /\b((?:JJD|CY|RR|LX|CP|EA|LE)[A-Z0-9]{10,18})\b/i.exec(text);
    if (dhlAlnum?.[1] && hasEnoughDigits(dhlAlnum[1], 8)) {
      return dhlAlnum[1].toUpperCase();
    }
    const dhlDigits = /(?<![+\d./-])\b(\d{12,20})\b(?![\d./-])/.exec(text);
    if (dhlDigits?.[1]) {
      return dhlDigits[1];
    }
  }

  if (carrier === 'Hermes') {
    const hermesAlnum = /\b(H\d{15,19})\b/i.exec(text);
    if (hermesAlnum?.[1]) {
      return hermesAlnum[1].toUpperCase();
    }
    const hermesDigits = /(?<![+\d./-])\b(\d{14,16})\b(?![\d./-])/.exec(text);
    if (hermesDigits?.[1]) {
      return hermesDigits[1];
    }
  }

  if (carrier === 'DPD') {
    const dpdDigits = /(?<![+\d./-])\b(\d{14})\b(?![\d./-])/.exec(text);
    if (dpdDigits?.[1]) {
      return dpdDigits[1];
    }
  }

  if (carrier === 'FedEx') {
    const fedexDigits = /(?<![+\d./-])\b(\d{12}|\d{15}|\d{20}|\d{22})\b(?![\d./-])/.exec(text);
    if (fedexDigits?.[1]) {
      return fedexDigits[1];
    }
  }

  return null;
}

function buildTrackingUrl(carrier: CarrierName | null, trackingNumber: string): string | null {
  const encoded = encodeURIComponent(trackingNumber);
  switch (carrier) {
    case 'DHL':
      return `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${encoded}`;
    case 'UPS':
      return `https://www.ups.com/track?tracknum=${encoded}`;
    case 'Hermes':
      return `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${encoded}`;
    case 'DPD':
      return `https://tracking.dpd.de/status/de_DE/parcel/${encoded}`;
    case 'FedEx':
      return `https://www.fedex.com/fedextrack/?trknbr=${encoded}`;
    case 'GLS':
      return `https://www.gls-pakete.de/sendungsverfolgung?match=${encoded}`;
    default:
      return null;
  }
}

function tryExtractDelivery(
  input: ThreadExtractionInput,
  sortedMessages: ExtractorMessageInput[],
): ExtractedFields | null {
  const latest = sortedMessages[sortedMessages.length - 1];
  const subjectAndSnippet = [
    input.subject,
    ...sortedMessages.map((m) => `${m.subject}\n${m.snippet}`),
  ].join('\n');
  const allText = [
    input.subject,
    ...sortedMessages.map((m) => `${m.subject}\n${m.snippet}\n${m.bodyText ?? ''}`),
  ].join('\n');

  const fromDedicatedCarrier = sortedMessages.some((m) =>
    DEDICATED_CARRIER_SENDER_RE.test(m.fromAddr),
  );
  const hasSubjectOrSnippetSignal = DELIVERY_SIGNAL_RE.test(subjectAndSnippet);
  const hasStrongBodySignal = STRONG_PARCEL_BODY_SIGNAL_RE.test(allText);

  let carrier = detectCarrier(allText, latest.fromAddr, latest.fromName);
  const trackingNumber = extractTrackingNumber(allText, carrier);
  if (!carrier && trackingNumber && UPS_TRACKING_RE.test(trackingNumber)) {
    carrier = 'UPS';
  }

  // Never stamp newsletters/marketing/social prose as parcel deliveries unless there's a real carrier sender or tracking number.
  if (
    (input.bucket === 'newsletters' || input.bucket === 'marketing' || input.bucket === 'social') &&
    !fromDedicatedCarrier &&
    !trackingNumber
  ) {
    return null;
  }

  if (
    !fromDedicatedCarrier &&
    !trackingNumber &&
    !hasSubjectOrSnippetSignal &&
    !hasStrongBodySignal
  ) {
    return null;
  }

  // Prefer status from the latest message first so Delivered supersedes earlier Shipped updates.
  const latestText = `${latest.subject || input.subject}\n${latest.snippet}\n${latest.bodyText ?? ''}`;
  const status =
    STATUS_OUT_FOR_DELIVERY_RE.test(latestText) ||
    STATUS_DELIVERED_RE.test(latestText) ||
    STATUS_SHIPPED_RE.test(latestText)
      ? detectDeliveryStatus(latestText)
      : detectDeliveryStatus(allText);

  const trackingUrl = trackingNumber ? buildTrackingUrl(carrier, trackingNumber) : null;
  const vendor = extractVendor(latest.fromName, latest.fromAddr);
  const label = `${carrier ?? 'Delivery'} · ${status}`;

  const result = makeBaseExtraction(input.threadId, 'delivery', label, vendor);
  result.carrier = carrier;
  result.status = status;
  result.trackingNumber = trackingNumber;
  result.trackingUrl = trackingUrl;
  return result;
}

// ---------------------------------------------------------------------------
// 3. Invoice / Receipt
// ---------------------------------------------------------------------------

type CurrencyCode = 'EUR' | 'USD' | 'GBP' | 'CHF';

const STRONG_INVOICE_KEYWORD_RE =
  /\b(?:rechnung|rechnungsbetrag|rechnungsnummer|invoice|quittung|beleg|receipt|zahlungsaufforderung|abrechnung|amount\s+due|payment\s+due|balance\s+due)\b/i;

const WEAK_INVOICE_KEYWORD_RE =
  /\b(?:zahlung|fällig|faellig|total|gesamtbetrag|endbetrag|summe|betrag|bestellung|bestellbestätigung|order|bill|statement)\b/i;

const TOTAL_CONTEXT_BEFORE_RE =
  /(?:gesamtbetrag|rechnungsbetrag|endbetrag|zu\s+zahlen|offener\s+betrag|fälliger\s+betrag|amount\s+due|total\s+due|balance\s+due|grand\s+total|total\s+amount|\btotal|\bsumme|\bbetrag|\bgesamt)\s*[:=\-–—]?\s*$/i;

const NUMBER_TOKEN =
  '(?:\\d{1,3}(?:[.,\\u00A0\\u202F]\\d{3})+(?:[.,]\\d{1,2}|,[–-])?|\\d+(?:[.,]\\d{1,2}|,[–-])?)';

const PREFIX_AMOUNT_RE = new RegExp(
  `(?:US\\$|(?<![A-Za-z0-9])[$€£]|\\b(?:EUR|Euro|USD|GBP|CHF)\\b)\\s*(${NUMBER_TOKEN})(?![\\d.,]\\d)`,
  'gi',
);

const SUFFIX_AMOUNT_RE = new RegExp(
  `(?<![\\d.,])(${NUMBER_TOKEN})\\s*(€|£|\\$|\\b(?:EUR|Euro|USD|GBP|CHF)\\b)`,
  'gi',
);

const DUE_DATE_MONTH_EN =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';

const DUE_DATE_MONTH_DE_EN =
  '(?:Jan(?:uar|uary)?|Feb(?:ruar|ruary)?|März|Maerz|Mar(?:ch)?|Apr(?:il)?|Mai|May|Jun(?:i|e)?|Jul(?:i|y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Okt(?:ober)?|Oct(?:ober)?|Nov(?:ember)?|Dez(?:ember)?|Dec(?:ember)?)';

const DUE_DATE_VALUE = `(?:\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}/\\d{2,4}|${DUE_DATE_MONTH_EN}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?|\\d{1,2}\\.?\\s+${DUE_DATE_MONTH_DE_EN}\\s+\\d{4})`;

const DUE_DATE_RE = new RegExp(
  `(?:fällig\\s+(?:am|bis(?:\\s+zum)?)|faellig\\s+(?:am|bis(?:\\s+zum)?)|fälligkeitsdatum|zahlbar\\s+bis(?:\\s+zum)?|zahlungsziel|zu\\s+zahlen\\s+bis(?:\\s+zum)?|due(?:\\s+(?:date|by|on))?|pay(?:ment)?\\s+(?:due|by))\\s*[:\\-–—]?\\s*(${DUE_DATE_VALUE})`,
  'i',
);

function normalizeCurrency(raw: string): CurrencyCode | null {
  const token = raw.trim().toUpperCase();
  if (token === '€' || token === 'EUR' || token === 'EURO') {
    return 'EUR';
  }
  if (token === '$' || token === 'US$' || token === 'USD') {
    return 'USD';
  }
  if (token === '£' || token === 'GBP') {
    return 'GBP';
  }
  if (token === 'CHF') {
    return 'CHF';
  }
  return null;
}

function parseMonetaryNumber(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/[\u00A0\u202F\s]+/g, '')
    .replace(/,[–-]$/, '.00');

  if (!cleaned) {
    return null;
  }

  let normalized: string;
  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');
    if (lastComma > lastDot) {
      // European format: 1.249,50
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // US/UK format: 1,249.50
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    if (/^\d{1,3}(?:,\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/,/g, '');
    } else if (/^\d+,\d{1,2}$/.test(cleaned)) {
      normalized = cleaned.replace(',', '.');
    } else {
      return null;
    }
  } else if (hasDot) {
    if (/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, '');
    } else if (/^\d+\.\d{1,2}$/.test(cleaned)) {
      normalized = cleaned;
    } else {
      return null;
    }
  } else if (/^\d+$/.test(cleaned)) {
    normalized = cleaned;
  } else {
    return null;
  }

  const value = Number.parseFloat(normalized);
  if (!Number.isFinite(value) || value <= 0 || value >= 100_000_000) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

interface ParsedAmount {
  value: number;
  currency: CurrencyCode;
  nearTotal: boolean;
}

function collectAmounts(text: string): ParsedAmount[] {
  const results: ParsedAmount[] = [];

  const prefixRe = new RegExp(PREFIX_AMOUNT_RE.source, PREFIX_AMOUNT_RE.flags);
  for (const match of text.matchAll(prefixRe)) {
    const numStr = match[1];
    if (!numStr) {
      continue;
    }
    const prefixPart = match[0].slice(0, match[0].length - numStr.length);
    const currency = normalizeCurrency(prefixPart);
    const value = parseMonetaryNumber(numStr);
    if (!currency || value === null) {
      continue;
    }
    const idx = match.index ?? 0;
    const before = text.slice(Math.max(0, idx - 40), idx);
    results.push({ value, currency, nearTotal: TOTAL_CONTEXT_BEFORE_RE.test(before) });
  }

  const suffixRe = new RegExp(SUFFIX_AMOUNT_RE.source, SUFFIX_AMOUNT_RE.flags);
  for (const match of text.matchAll(suffixRe)) {
    const numStr = match[1];
    const currStr = match[2];
    if (!numStr || !currStr) {
      continue;
    }
    const currency = normalizeCurrency(currStr);
    const value = parseMonetaryNumber(numStr);
    if (!currency || value === null) {
      continue;
    }
    const idx = match.index ?? 0;
    const before = text.slice(Math.max(0, idx - 40), idx);
    results.push({ value, currency, nearTotal: TOTAL_CONTEXT_BEFORE_RE.test(before) });
  }

  return results;
}

function extractBestAmount(
  subjectText: string,
  bodyText: string,
): { value: number; currency: CurrencyCode } | null {
  const bodyAmounts = collectAmounts(bodyText);
  const subjectAmounts = collectAmounts(subjectText);

  const nearTotalBody = bodyAmounts.filter((a) => a.nearTotal);
  if (nearTotalBody.length > 0) {
    nearTotalBody.sort((a, b) => b.value - a.value);
    return { value: nearTotalBody[0].value, currency: nearTotalBody[0].currency };
  }

  if (subjectAmounts.length > 0) {
    subjectAmounts.sort((a, b) => b.value - a.value);
    return { value: subjectAmounts[0].value, currency: subjectAmounts[0].currency };
  }

  if (bodyAmounts.length > 0) {
    bodyAmounts.sort((a, b) => b.value - a.value);
    return { value: bodyAmounts[0].value, currency: bodyAmounts[0].currency };
  }

  return null;
}

function formatAmountLabel(value: number, currency: CurrencyCode): string {
  const formatted = value.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  switch (currency) {
    case 'EUR':
      return `€${formatted}`;
    case 'USD':
      return `$${formatted}`;
    case 'GBP':
      return `£${formatted}`;
    case 'CHF':
      return `CHF ${formatted}`;
  }
}

function tryExtractInvoice(
  input: ThreadExtractionInput,
  sortedMessages: ExtractorMessageInput[],
): ExtractedFields | null {
  const latest = sortedMessages[sortedMessages.length - 1];
  const subjectText = latest.subject || input.subject;
  const bodyText = sortedMessages.map((m) => `${m.snippet}\n${m.bodyText ?? ''}`).join('\n');
  const fullText = `${subjectText}\n${bodyText}`;

  const hasStrongKeyword = STRONG_INVOICE_KEYWORD_RE.test(fullText);
  const hasWeakKeyword = WEAK_INVOICE_KEYWORD_RE.test(fullText);

  if (!hasStrongKeyword && !hasWeakKeyword) {
    return null;
  }

  const amount = extractBestAmount(subjectText, bodyText);
  if (!amount && !hasStrongKeyword) {
    return null;
  }

  const dueMatch = DUE_DATE_RE.exec(fullText);
  const dueDate = dueMatch?.[1] ? dueMatch[1].replace(/\s+/g, ' ').trim() : null;

  let label: string;
  if (amount) {
    const amountLabel = formatAmountLabel(amount.value, amount.currency);
    label = dueDate ? `${amountLabel} · Due ${dueDate}` : amountLabel;
  } else {
    label = dueDate ? `Invoice · Due ${dueDate}` : 'Invoice';
  }

  const vendor = extractVendor(latest.fromName, latest.fromAddr);
  const result = makeBaseExtraction(input.threadId, 'invoice', label, vendor);
  result.amountValue = amount?.value ?? null;
  result.amountCurrency = amount?.currency ?? null;
  result.dueDate = dueDate;
  return result;
}

// ---------------------------------------------------------------------------
// 4. Follow-up Radar (personal bucket only)
// ---------------------------------------------------------------------------

function stripUrlsAndQuotes(text: string): string {
  const withoutQuotes = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line))
    .join('\n');
  return withoutQuotes.replace(/https?:\/\/\S+/gi, ' ');
}

function containsDirectQuestion(msg: ExtractorMessageInput, threadSubject: string): boolean {
  const subjectPart = stripUrlsAndQuotes(msg.subject || threadSubject);
  const bodyPart = stripUrlsAndQuotes(msg.bodyText ?? msg.snippet ?? '');
  return subjectPart.includes('?') || bodyPart.includes('?');
}

function tryExtractFollowup(
  input: ThreadExtractionInput,
  sortedMessages: ExtractorMessageInput[],
  now: number,
): ExtractedFields | null {
  if (input.bucket !== 'personal') {
    return null;
  }

  const latest = sortedMessages[sortedMessages.length - 1];
  const ageMs = now - input.lastDate;
  if (ageMs < 0) {
    return null;
  }

  const waitingDays = Math.floor(ageMs / DAY_MS);

  if (latest.isSent) {
    if (ageMs >= 3 * DAY_MS && ageMs <= 30 * DAY_MS) {
      // Prefer counterparty vendor if an earlier incoming message exists
      const incoming = [...sortedMessages].reverse().find((m) => !m.isSent);
      const vendor = incoming
        ? extractVendor(incoming.fromName, incoming.fromAddr)
        : extractVendor(latest.fromName, latest.fromAddr);
      const result = makeBaseExtraction(
        input.threadId,
        'followup',
        `Waiting ${waitingDays}d`,
        vendor,
      );
      result.followupDirection = 'awaiting_reply';
      result.waitingDays = waitingDays;
      return result;
    }
    return null;
  }

  const isUnreadOrUnreplied = input.unreadCount > 0 || sortedMessages.every((m) => !m.isSent);

  if (
    isUnreadOrUnreplied &&
    ageMs >= DAY_MS &&
    ageMs <= 21 * DAY_MS &&
    containsDirectQuestion(latest, input.subject)
  ) {
    const vendor = extractVendor(latest.fromName, latest.fromAddr);
    const result = makeBaseExtraction(input.threadId, 'followup', 'Reply needed', vendor);
    result.followupDirection = 'needs_your_reply';
    result.waitingDays = waitingDays;
    return result;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Public pure extraction entry point
// ---------------------------------------------------------------------------

export function extractFromThreadMessages(input: ThreadExtractionInput): ExtractedFields | null {
  if (input.messages.length === 0) {
    return null;
  }

  const now = input.now ?? Date.now();
  const sortedMessages = [...input.messages].sort((a, b) => a.date - b.date);

  return (
    tryExtractOtp(input, sortedMessages, now) ??
    tryExtractDelivery(input, sortedMessages) ??
    tryExtractInvoice(input, sortedMessages) ??
    tryExtractFollowup(input, sortedMessages, now)
  );
}

// ---------------------------------------------------------------------------
// SQLite persistence helpers
// ---------------------------------------------------------------------------

interface ExtractionDbRow {
  threadId: number;
  kind: ExtractionKind;
  label: string;
  code: string | null;
  amountValue: number | null;
  amountCurrency: string | null;
  dueDate: string | null;
  vendor: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  status: string | null;
  followupDirection: 'awaiting_reply' | 'needs_your_reply' | null;
  waitingDays: number | null;
  updatedAt: number;
}

const SELECT_EXTRACTION_COLUMNS = `
  thread_id AS threadId,
  kind,
  label,
  code,
  amount_value AS amountValue,
  amount_currency AS amountCurrency,
  due_date AS dueDate,
  vendor,
  carrier,
  tracking_number AS trackingNumber,
  tracking_url AS trackingUrl,
  status,
  followup_direction AS followupDirection,
  waiting_days AS waitingDays,
  updated_at AS updatedAt
`;

function mapRowToExtraction(row: ExtractionDbRow): ThreadExtraction {
  return {
    threadId: row.threadId,
    kind: row.kind,
    label: row.label,
    code: row.code,
    amountValue: row.amountValue,
    amountCurrency: row.amountCurrency,
    dueDate: row.dueDate,
    vendor: row.vendor,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    trackingUrl: row.trackingUrl,
    status: row.status,
    followupDirection: row.followupDirection,
    waitingDays: row.waitingDays,
    updatedAt: row.updatedAt,
  };
}

export function extractAllThreadsIntelligence(
  db: MailDatabase,
  accountId?: string | null,
  now: number = Date.now(),
): number {
  const whereAccount = accountId ? 'AND t.account_id = ?' : '';

  const threadsSql = `
    SELECT
      t.id,
      t.subject,
      t.bucket,
      t.last_date AS lastDate,
      t.unread_count AS unreadCount
    FROM threads t
    WHERE EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1)
      ${whereAccount}
    ORDER BY t.last_date DESC, t.id DESC
  `;

  const threadRows = (
    accountId ? db.prepare(threadsSql).all(accountId) : db.prepare(threadsSql).all()
  ) as Array<{
    id: number;
    subject: string;
    bucket: string;
    lastDate: number;
    unreadCount: number;
  }>;

  const messagesSql = `
    SELECT
      m.thread_id AS threadId,
      m.from_addr AS fromAddr,
      m.from_name AS fromName,
      m.subject,
      m.snippet,
      m.body_text AS bodyText,
      m.is_sent AS isSent,
      m.date
    FROM messages m
    INNER JOIN threads t ON t.id = m.thread_id
    WHERE m.is_draft = 0
      AND EXISTS (SELECT 1 FROM messages im WHERE im.thread_id = t.id AND im.in_inbox = 1)
      ${whereAccount}
    ORDER BY m.thread_id ASC, m.date ASC, m.id ASC
  `;

  const messageRows = (
    accountId ? db.prepare(messagesSql).all(accountId) : db.prepare(messagesSql).all()
  ) as Array<{
    threadId: number;
    fromAddr: string;
    fromName: string;
    subject: string;
    snippet: string;
    bodyText: string | null;
    isSent: number;
    date: number;
  }>;

  const messagesByThread = new Map<number, ExtractorMessageInput[]>();
  for (const m of messageRows) {
    let list = messagesByThread.get(m.threadId);
    if (!list) {
      list = [];
      messagesByThread.set(m.threadId, list);
    }
    list.push({
      fromAddr: m.fromAddr,
      fromName: m.fromName,
      subject: m.subject,
      snippet: m.snippet,
      bodyText: m.bodyText,
      isSent: m.isSent === 1,
      date: m.date,
    });
  }

  const upsertStmt = db.prepare(`
    INSERT INTO thread_extractions (
      thread_id,
      kind,
      label,
      code,
      amount_value,
      amount_currency,
      due_date,
      vendor,
      carrier,
      tracking_number,
      tracking_url,
      status,
      followup_direction,
      waiting_days,
      updated_at
    ) VALUES (
      @threadId,
      @kind,
      @label,
      @code,
      @amountValue,
      @amountCurrency,
      @dueDate,
      @vendor,
      @carrier,
      @trackingNumber,
      @trackingUrl,
      @status,
      @followupDirection,
      @waitingDays,
      @updatedAt
    )
    ON CONFLICT(thread_id) DO UPDATE SET
      kind = excluded.kind,
      label = excluded.label,
      code = excluded.code,
      amount_value = excluded.amount_value,
      amount_currency = excluded.amount_currency,
      due_date = excluded.due_date,
      vendor = excluded.vendor,
      carrier = excluded.carrier,
      tracking_number = excluded.tracking_number,
      tracking_url = excluded.tracking_url,
      status = excluded.status,
      followup_direction = excluded.followup_direction,
      waiting_days = excluded.waiting_days,
      updated_at = excluded.updated_at
  `);

  const existingIdsSql = accountId
    ? `
      SELECT te.thread_id AS threadId
      FROM thread_extractions te
      INNER JOIN threads t ON t.id = te.thread_id
      WHERE t.account_id = ?
    `
    : 'SELECT thread_id AS threadId FROM thread_extractions';

  const deleteStmt = db.prepare('DELETE FROM thread_extractions WHERE thread_id = ?');

  const extractedIds = new Set<number>();

  const runInTransaction = db.transaction(() => {
    for (const thread of threadRows) {
      const messages = messagesByThread.get(thread.id) ?? [];
      const extraction = extractFromThreadMessages({
        threadId: thread.id,
        subject: thread.subject,
        bucket: thread.bucket,
        lastDate: thread.lastDate,
        unreadCount: thread.unreadCount,
        messages,
        now,
      });

      if (!extraction) {
        continue;
      }

      extractedIds.add(thread.id);
      upsertStmt.run({
        threadId: extraction.threadId,
        kind: extraction.kind,
        label: extraction.label,
        code: extraction.code ?? null,
        amountValue: extraction.amountValue ?? null,
        amountCurrency: extraction.amountCurrency ?? null,
        dueDate: extraction.dueDate ?? null,
        vendor: extraction.vendor ?? null,
        carrier: extraction.carrier ?? null,
        trackingNumber: extraction.trackingNumber ?? null,
        trackingUrl: extraction.trackingUrl ?? null,
        status: extraction.status ?? null,
        followupDirection: extraction.followupDirection ?? null,
        waitingDays: extraction.waitingDays ?? null,
        updatedAt: now,
      });
    }

    const existingRows = (
      accountId ? db.prepare(existingIdsSql).all(accountId) : db.prepare(existingIdsSql).all()
    ) as Array<{ threadId: number }>;

    for (const row of existingRows) {
      if (!extractedIds.has(row.threadId)) {
        deleteStmt.run(row.threadId);
      }
    }
  });

  runInTransaction();
  return extractedIds.size;
}

export function getThreadExtraction(db: MailDatabase, threadId: number): ThreadExtraction | null {
  const row = db
    .prepare(`SELECT ${SELECT_EXTRACTION_COLUMNS} FROM thread_extractions WHERE thread_id = ?`)
    .get(threadId) as ExtractionDbRow | undefined;

  return row ? mapRowToExtraction(row) : null;
}

export function getExtractionsByThreadIds(
  db: MailDatabase,
  threadIds: number[],
): Map<number, ThreadExtraction> {
  const map = new Map<number, ThreadExtraction>();
  if (threadIds.length === 0) {
    return map;
  }

  const uniqueIds = Array.from(new Set(threadIds));
  const chunkSize = 500;

  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(
        `SELECT ${SELECT_EXTRACTION_COLUMNS} FROM thread_extractions WHERE thread_id IN (${placeholders})`,
      )
      .all(...chunk) as ExtractionDbRow[];

    for (const row of rows) {
      map.set(row.threadId, mapRowToExtraction(row));
    }
  }

  return map;
}
