import type { CalendarAttendee, CalendarInviteInfo, CalendarRsvpStatus } from '../../shared/ipc.js';

interface ParsedIcsLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface ParsedIcsDate {
  iso: string;
  date: Date;
  allDay: boolean;
}

const VALID_MY_STATUSES = new Set<CalendarRsvpStatus | 'NEEDS-ACTION'>([
  'ACCEPTED',
  'TENTATIVE',
  'DECLINED',
  'NEEDS-ACTION',
]);

// Common Windows timezone identifiers emitted by Outlook / Exchange mapped to IANA IDs.
const WINDOWS_TO_IANA_TZ: Record<string, string> = {
  utc: 'UTC',
  'coordinated universal time': 'UTC',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Etc/GMT',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw',
  'romance standard time': 'Europe/Paris',
  'eastern standard time': 'America/New_York',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'central standard time': 'America/Chicago',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
  'atlantic standard time': 'America/Halifax',
  'e. south america standard time': 'America/Sao_Paulo',
  'india standard time': 'Asia/Kolkata',
  'china standard time': 'Asia/Shanghai',
  'singapore standard time': 'Asia/Singapore',
  'tokyo standard time': 'Asia/Tokyo',
  'korea standard time': 'Asia/Seoul',
  'aus eastern standard time': 'Australia/Sydney',
  'new zealand standard time': 'Pacific/Auckland',
  'israel standard time': 'Asia/Jerusalem',
  'arabian standard time': 'Asia/Dubai',
};

function unescapeIcsText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_match, ch: string) => {
    if (ch === 'n' || ch === 'N') {
      return '\n';
    }
    return ch;
  });
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function sanitizeLineValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function formatParamValue(value: string): string {
  const clean = sanitizeLineValue(value).replace(/"/g, "'");
  if (/[;:,]/.test(clean)) {
    return `"${clean}"`;
  }
  return clean;
}

function splitUnquoted(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === delimiter && !inQuotes) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  parts.push(current);
  return parts;
}

function parseIcsLine(line: string): ParsedIcsLine | null {
  let inQuotes = false;
  let colonIdx = -1;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ':' && !inQuotes) {
      colonIdx = i;
      break;
    }
  }

  if (colonIdx === -1) {
    return null;
  }

  const head = line.slice(0, colonIdx);
  const value = line.slice(colonIdx + 1);
  const segments = splitUnquoted(head, ';');
  const name = segments[0]?.trim().toUpperCase();
  if (!name) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i];
    const eqIdx = seg.indexOf('=');
    if (eqIdx === -1) continue;
    const key = seg.slice(0, eqIdx).trim().toUpperCase();
    let val = seg.slice(eqIdx + 1).trim();
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }
    if (key) {
      params[key] = val;
    }
  }

  return { name, params, value };
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 60) {
    return false;
  }
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function resolveIanaTimeZone(rawTzid: string): string | null {
  const trimmed = rawTzid.trim().replace(/^\/+/, '');
  if (!trimmed) return null;

  const winMapped = WINDOWS_TO_IANA_TZ[trimmed.toLowerCase()];
  const candidates = [winMapped, trimmed].filter((v): v is string => Boolean(v));

  // Some libical/Apple TZIDs embed an Olson path prefix, e.g. "mozilla.org/20050126_1/America/New_York"
  const olsonSuffixMatch = trimmed.match(
    /((?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)?)$/,
  );
  if (olsonSuffixMatch) {
    candidates.push(olsonSuffixMatch[1]);
  }

  for (const tz of candidates) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(0);
      return tz;
    } catch {
      // Try next candidate
    }
  }

  return null;
}

function getZonedWallTimeAsUtcMs(epochMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'second') second = Number(part.value);
  }

  return Date.UTC(year, month - 1, day, hour, minute, second);
}

function zonedWallTimeToUtcDate(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getZonedWallTimeAsUtcMs(utcGuess, timeZone) - utcGuess;
  const adjusted = utcGuess - offset1;
  const offset2 = getZonedWallTimeAsUtcMs(adjusted, timeZone) - adjusted;
  return new Date(utcGuess - offset2);
}

function parseIcsDate(rawValue: string, params: Record<string, string>): ParsedIcsDate | null {
  const value = rawValue.trim();
  const isExplicitDate = params.VALUE?.toUpperCase() === 'DATE';

  // All-day date: YYYYMMDD
  const dateOnlyMatch = value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnlyMatch || (isExplicitDate && /^\d{8}/.test(value))) {
    const match = dateOnlyMatch ?? value.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    return { iso: date.toISOString(), date, allDay: true };
  }

  // Date-time: YYYYMMDDTHHMMSS[Z]
  const dateTimeMatch = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/i);
  if (!dateTimeMatch) {
    return null;
  }

  const year = Number(dateTimeMatch[1]);
  const month = Number(dateTimeMatch[2]);
  const day = Number(dateTimeMatch[3]);
  const hour = Number(dateTimeMatch[4]);
  const minute = Number(dateTimeMatch[5]);
  const second = Number(dateTimeMatch[6]);
  const isUtc = Boolean(dateTimeMatch[7]);

  if (!isValidCalendarDate(year, month, day, hour, minute, second)) {
    return null;
  }

  if (isUtc) {
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    return { iso: date.toISOString(), date, allDay: false };
  }

  if (params.TZID) {
    const ianaTz = resolveIanaTimeZone(params.TZID);
    if (ianaTz) {
      const date = zonedWallTimeToUtcDate(year, month, day, hour, minute, second, ianaTz);
      return { iso: date.toISOString(), date, allDay: false };
    }
  }

  // Floating timestamp (no Z, no resolvable TZID)
  const date = new Date(year, month - 1, day, hour, minute, second);
  return { iso: date.toISOString(), date, allDay: false };
}

function parseIcsDurationMs(rawValue: string): number | null {
  const value = rawValue.trim();
  const match = value.match(
    /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/i,
  );
  if (!match) return null;

  const [, sign, weeks, days, hours, minutes, seconds] = match;
  if (!weeks && !days && !hours && !minutes && !seconds) {
    return null;
  }

  const totalSeconds =
    (Number(weeks ?? 0) * 7 + Number(days ?? 0)) * 86_400 +
    Number(hours ?? 0) * 3_600 +
    Number(minutes ?? 0) * 60 +
    Number(seconds ?? 0);

  const multiplier = sign === '-' ? -1 : 1;
  return multiplier * totalSeconds * 1_000;
}

function extractEmail(rawValue: string): string {
  const trimmed = rawValue
    .trim()
    .replace(/^mailto:/i, '')
    .trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isVideoMeetingHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'zoom.us' ||
    host.endsWith('.zoom.us') ||
    host === 'meet.google.com' ||
    host === 'teams.microsoft.com' ||
    host === 'teams.live.com' ||
    host === 'webex.com' ||
    host.endsWith('.webex.com') ||
    host === 'whereby.com' ||
    host.endsWith('.whereby.com') ||
    host === 'meet.jit.si' ||
    host === 'cal.com' ||
    host.endsWith('.cal.com')
  );
}

function extractMeetingUrl(...sources: Array<string | null | undefined>): string | null {
  const urlPattern = /https:\/\/[^\s<>"']+/gi;

  for (const source of sources) {
    if (!source) continue;
    for (const match of source.matchAll(urlPattern)) {
      const cleaned = match[0].replace(/[.,;:!?>)\]]+$/, '');
      try {
        const parsed = new URL(cleaned);
        if (parsed.protocol === 'https:' && isVideoMeetingHost(parsed.hostname)) {
          return cleaned;
        }
      } catch {
        // Ignore malformed URL candidates
      }
    }
  }

  return null;
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

function formatUtcDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

export function parseIcsInvite(
  rawIcs: string,
  opts?: { selfEmail?: string | null; attachmentId?: number | null },
): CalendarInviteInfo | null {
  if (!rawIcs || typeof rawIcs !== 'string') {
    return null;
  }

  // Unfold RFC 5545 folded lines (CRLF or LF followed by a single space or horizontal tab)
  const unfolded = rawIcs.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const componentStack: string[] = [];
  let veventCount = 0;
  let inFirstVevent = false;
  let foundVevent = false;

  let method: string | null = null;
  let uid: string | null = null;
  let summary: string | null = null;
  let description: string | null = null;
  let location: string | null = null;
  let conferenceUrl: string | null = null;
  let start: ParsedIcsDate | null = null;
  let end: ParsedIcsDate | null = null;
  let durationMs: number | null = null;
  let organizerName: string | null = null;
  let organizerEmail: string | null = null;
  const attendees: CalendarAttendee[] = [];

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const parsed = parseIcsLine(rawLine);
    if (!parsed) continue;

    const { name, params, value } = parsed;

    if (name === 'BEGIN') {
      const comp = value.trim().toUpperCase();
      componentStack.push(comp);
      if (comp === 'VEVENT') {
        veventCount += 1;
        if (veventCount === 1) {
          foundVevent = true;
          inFirstVevent = true;
        }
      }
      continue;
    }

    if (name === 'END') {
      const comp = value.trim().toUpperCase();
      if (
        comp === 'VEVENT' &&
        inFirstVevent &&
        componentStack[componentStack.length - 1] === 'VEVENT'
      ) {
        inFirstVevent = false;
      }
      if (componentStack[componentStack.length - 1] === comp) {
        componentStack.pop();
      }
      continue;
    }

    const currentComponent = componentStack[componentStack.length - 1];

    if (currentComponent === 'VCALENDAR' && name === 'METHOD' && method === null) {
      const trimmed = value.trim().toUpperCase();
      method = trimmed || null;
      continue;
    }

    // Only capture direct properties of the first VEVENT (ignore nested VALARM, etc.)
    if (!inFirstVevent || currentComponent !== 'VEVENT') {
      continue;
    }

    switch (name) {
      case 'UID': {
        uid = unescapeIcsText(value).trim();
        break;
      }
      case 'SUMMARY': {
        summary = unescapeIcsText(value).trim();
        break;
      }
      case 'DESCRIPTION': {
        const unescaped = unescapeIcsText(value);
        description = unescaped.trim() ? unescaped : null;
        break;
      }
      case 'LOCATION': {
        const unescaped = unescapeIcsText(value).trim();
        location = unescaped || null;
        break;
      }
      case 'DTSTART': {
        start = parseIcsDate(value, params);
        break;
      }
      case 'DTEND': {
        end = parseIcsDate(value, params);
        break;
      }
      case 'DURATION': {
        durationMs = parseIcsDurationMs(value);
        break;
      }
      case 'ORGANIZER': {
        const rawEmail = extractEmail(value);
        const email =
          rawEmail.includes('@') || !params.EMAIL ? rawEmail : extractEmail(params.EMAIL);
        if (email) {
          organizerEmail = email;
          const cn = params.CN ? unescapeIcsText(params.CN).trim() : '';
          organizerName = cn || null;
        }
        break;
      }
      case 'ATTENDEE': {
        const rawEmail = extractEmail(value);
        const email =
          rawEmail.includes('@') || !params.EMAIL ? rawEmail : extractEmail(params.EMAIL);
        if (email) {
          const cn = params.CN ? unescapeIcsText(params.CN).trim() : '';
          const partstat = params.PARTSTAT ? params.PARTSTAT.trim().toUpperCase() : null;
          attendees.push({
            name: cn || null,
            email,
            partstat: partstat || null,
          });
        }
        break;
      }
      case 'X-GOOGLE-CONFERENCE':
      case 'CONFERENCE': {
        if (!conferenceUrl) {
          conferenceUrl = unescapeIcsText(value).trim() || null;
        }
        break;
      }
      default:
        break;
    }
  }

  if (!foundVevent || !start) {
    return null;
  }

  let endIso: string | null = end?.iso ?? null;
  if (!endIso && durationMs !== null) {
    endIso = new Date(start.date.getTime() + durationMs).toISOString();
  }

  const meetingUrl = extractMeetingUrl(location, description, conferenceUrl);

  let myStatus: CalendarRsvpStatus | 'NEEDS-ACTION' | null = null;
  const selfEmail = opts?.selfEmail?.trim().toLowerCase();
  if (selfEmail) {
    const selfAttendee = attendees.find((a) => a.email.toLowerCase() === selfEmail);
    if (selfAttendee) {
      if (selfAttendee.partstat === null) {
        myStatus = 'NEEDS-ACTION';
      } else if (
        VALID_MY_STATUSES.has(selfAttendee.partstat as CalendarRsvpStatus | 'NEEDS-ACTION')
      ) {
        myStatus = selfAttendee.partstat as CalendarRsvpStatus | 'NEEDS-ACTION';
      }
    }
  }

  return {
    uid: uid ?? '',
    summary: summary || '(No title)',
    description,
    location,
    startIso: start.iso,
    endIso,
    allDay: start.allDay,
    organizerName,
    organizerEmail,
    attendees,
    meetingUrl,
    method,
    attachmentId: opts?.attachmentId ?? null,
    myStatus,
  };
}

export function buildIcsReply(input: {
  invite: CalendarInviteInfo;
  attendeeEmail: string;
  attendeeName?: string;
  status: CalendarRsvpStatus;
}): string {
  const { invite, attendeeEmail, attendeeName, status } = input;
  const startDate = new Date(invite.startIso);
  const endDate = invite.endIso ? new Date(invite.endIso) : null;
  const cleanUid = sanitizeLineValue(invite.uid);
  const cleanAttendeeEmail = sanitizeLineValue(attendeeEmail);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mino//Mino Mail//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${cleanUid}`,
    `DTSTAMP:${formatUtcTimestamp(new Date())}`,
  ];

  if (invite.allDay) {
    lines.push(`DTSTART;VALUE=DATE:${formatUtcDate(startDate)}`);
    if (endDate && !Number.isNaN(endDate.getTime())) {
      lines.push(`DTEND;VALUE=DATE:${formatUtcDate(endDate)}`);
    }
  } else {
    lines.push(`DTSTART:${formatUtcTimestamp(startDate)}`);
    if (endDate && !Number.isNaN(endDate.getTime())) {
      lines.push(`DTEND:${formatUtcTimestamp(endDate)}`);
    }
  }

  lines.push(`SUMMARY:${escapeIcsText(invite.summary)}`);

  if (invite.organizerEmail) {
    const cleanOrgEmail = sanitizeLineValue(invite.organizerEmail);
    if (invite.organizerName) {
      lines.push(`ORGANIZER;CN=${formatParamValue(invite.organizerName)}:mailto:${cleanOrgEmail}`);
    } else {
      lines.push(`ORGANIZER:mailto:${cleanOrgEmail}`);
    }
  }

  const cnPart = attendeeName?.trim() ? `;CN=${formatParamValue(attendeeName)}` : '';
  lines.push(`ATTENDEE;PARTSTAT=${status}${cnPart}:mailto:${cleanAttendeeEmail}`);

  lines.push('END:VEVENT');
  lines.push('END:VCALENDAR');

  return `${lines.join('\r\n')}\r\n`;
}
