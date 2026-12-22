import { describe, expect, it } from 'vitest';
import { buildIcsReply, parseIcsInvite } from '../ics.js';

const GOOGLE_CALENDAR_ICS = [
  'BEGIN:VCALENDAR',
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
  'VERSION:2.0',
  'CALSCALE:GREGORIAN',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'DTSTART:20260515T160000Z',
  'DTEND:20260515T164500Z',
  'DTSTAMP:20260510T120000Z',
  'ORGANIZER;CN=Alice Chen:mailto:alice@company.com',
  'UID:gcal-evt-001@google.com',
  'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Alice ',
  ' Chen:mailto:alice@company.com',
  'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=',
  ' TRUE;CN=Bob Smith:mailto:bob@company.com',
  'DESCRIPTION:Weekly sync\\, Q2 roadmap\\; please review notes.\\nJoin with Goo',
  ' gle Meet: https://meet.google.com/abc-defg-hij\\nPath: C:\\\\docs\\\\plan',
  'LOCATION:Conf Room B / https://meet.google.com/abc-defg-hij',
  'SUMMARY:Product Sync\\, Q2',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const OUTLOOK_EXCHANGE_ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'PRODID:Microsoft Exchange Server 2010',
  'VERSION:2.0',
  'BEGIN:VTIMEZONE',
  'TZID:Pacific Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:-0700',
  'TZOFFSETTO:-0800',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'ORGANIZER;CN="Doe, Jane: VP":MAILTO:jane.doe@contoso.com',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=TENTATIVE;RSVP=TRUE;CN="Pat User":m',
  ' ailto:pat@contoso.com',
  'DESCRIPTION;LANGUAGE=en-US:Please join Microsoft Teams meeting:\\n<https://',
  ' teams.microsoft.com/l/meetup-join/19%3ameeting_xyz/0?context=%7b%22Tid%22',
  ' %3a%22123%22%7d>\\NThanks!',
  'UID:040000008200E00074C5B7101A82E00800000000',
  'SUMMARY;LANGUAGE=en-US:Architecture Review',
  'DTSTART;TZID="Pacific Standard Time":20260710T090000',
  'DTEND;TZID="Pacific Standard Time":20260710T100000',
  'LOCATION;LANGUAGE=en-US:Microsoft Teams Meeting',
  'BEGIN:VALARM',
  'DESCRIPTION:REMINDER',
  'SUMMARY:Alarm Summary Should Be Ignored',
  'DURATION:PT15M',
  'TRIGGER:-PT15M',
  'ACTION:DISPLAY',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

const APPLE_CALENDAR_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Apple Inc.//macOS 15.0//EN',
  'CALSCALE:GREGORIAN',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'UID:APPLE-UID-98765',
  'DTSTART;TZID=America/New_York:20260120T140000',
  'DURATION:PT1H30M',
  'SUMMARY:Design Crit',
  'LOCATION:https://us02web.zoom.us/j/89123456789?pwd=secret',
  'ORGANIZER;CN=Clara Oswald;EMAIL=clara@apple.test:urn:uuid:1111-2222',
  'ATTENDEE;CN=David Tennant;EMAIL=david@apple.test:urn:uuid:3333-4444',
  'DESCRIPTION:Walkthrough of new\\n',
  '\ticons and layout.',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\n');

describe('parseIcsInvite', () => {
  it('parses a Google Calendar invite with folded lines, escapes, Meet URL, and myStatus', () => {
    const parsed = parseIcsInvite(GOOGLE_CALENDAR_ICS, {
      selfEmail: 'BOB@COMPANY.COM',
      attachmentId: 42,
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.uid).toBe('gcal-evt-001@google.com');
    expect(parsed?.method).toBe('REQUEST');
    expect(parsed?.summary).toBe('Product Sync, Q2');
    expect(parsed?.description).toBe(
      'Weekly sync, Q2 roadmap; please review notes.\nJoin with Google Meet: https://meet.google.com/abc-defg-hij\nPath: C:\\docs\\plan',
    );
    expect(parsed?.location).toBe('Conf Room B / https://meet.google.com/abc-defg-hij');
    expect(parsed?.startIso).toBe('2026-05-15T16:00:00.000Z');
    expect(parsed?.endIso).toBe('2026-05-15T16:45:00.000Z');
    expect(parsed?.allDay).toBe(false);
    expect(parsed?.organizerName).toBe('Alice Chen');
    expect(parsed?.organizerEmail).toBe('alice@company.com');
    expect(parsed?.attendees).toEqual([
      { name: 'Alice Chen', email: 'alice@company.com', partstat: 'ACCEPTED' },
      { name: 'Bob Smith', email: 'bob@company.com', partstat: 'NEEDS-ACTION' },
    ]);
    expect(parsed?.meetingUrl).toBe('https://meet.google.com/abc-defg-hij');
    expect(parsed?.attachmentId).toBe(42);
    expect(parsed?.myStatus).toBe('NEEDS-ACTION');
  });

  it('parses an Outlook/Exchange invite with Windows TZID, Teams URL, quoted CN, and nested VALARM', () => {
    const parsed = parseIcsInvite(OUTLOOK_EXCHANGE_ICS, {
      selfEmail: 'pat@contoso.com',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.summary).toBe('Architecture Review');
    expect(parsed?.organizerName).toBe('Doe, Jane: VP');
    expect(parsed?.organizerEmail).toBe('jane.doe@contoso.com');
    // July is PDT (UTC-7), so 09:00 Pacific = 16:00 UTC
    expect(parsed?.startIso).toBe('2026-07-10T16:00:00.000Z');
    expect(parsed?.endIso).toBe('2026-07-10T17:00:00.000Z');
    expect(parsed?.allDay).toBe(false);
    expect(parsed?.meetingUrl).toBe(
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_xyz/0?context=%7b%22Tid%22%3a%22123%22%7d',
    );
    // VALARM description must not overwrite VEVENT description
    expect(parsed?.description).toContain('Please join Microsoft Teams meeting:');
    expect(parsed?.description).toContain('\nThanks!');
    expect(parsed?.myStatus).toBe('TENTATIVE');
  });

  it('parses an Apple Calendar invite with IANA TZID, DURATION, urn:uuid EMAIL param, and tab folding', () => {
    const parsed = parseIcsInvite(APPLE_CALENDAR_ICS, {
      selfEmail: 'david@apple.test',
    });

    expect(parsed).not.toBeNull();
    expect(parsed?.uid).toBe('APPLE-UID-98765');
    expect(parsed?.summary).toBe('Design Crit');
    // Jan 20 is EST (UTC-5), so 14:00 America/New_York = 19:00 UTC; +1h30m = 20:30 UTC
    expect(parsed?.startIso).toBe('2026-01-20T19:00:00.000Z');
    expect(parsed?.endIso).toBe('2026-01-20T20:30:00.000Z');
    expect(parsed?.allDay).toBe(false);
    expect(parsed?.organizerName).toBe('Clara Oswald');
    expect(parsed?.organizerEmail).toBe('clara@apple.test');
    expect(parsed?.attendees).toEqual([
      { name: 'David Tennant', email: 'david@apple.test', partstat: null },
    ]);
    // RFC 5545 default PARTSTAT for matched attendee without explicit PARTSTAT
    expect(parsed?.myStatus).toBe('NEEDS-ACTION');
    expect(parsed?.meetingUrl).toBe('https://us02web.zoom.us/j/89123456789?pwd=secret');
    expect(parsed?.description).toBe('Walkthrough of new\nicons and layout.');
  });

  it('parses all-day events with VALUE=DATE and bare YYYYMMDD dates', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:allday-1',
      'SUMMARY:Company Offsite',
      'DTSTART;VALUE=DATE:20260901',
      'DTEND;VALUE=DATE:20260903',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsed = parseIcsInvite(ics);
    expect(parsed).not.toBeNull();
    expect(parsed?.allDay).toBe(true);
    expect(parsed?.startIso).toBe('2026-09-01T00:00:00.000Z');
    expect(parsed?.endIso).toBe('2026-09-03T00:00:00.000Z');

    const icsWithDuration = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:allday-2',
      'SUMMARY:Holiday',
      'DTSTART:20261225',
      'DURATION:P1D',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsedDur = parseIcsInvite(icsWithDuration);
    expect(parsedDur?.allDay).toBe(true);
    expect(parsedDur?.startIso).toBe('2026-12-25T00:00:00.000Z');
    expect(parsedDur?.endIso).toBe('2026-12-26T00:00:00.000Z');
  });

  it('parses floating timestamps cleanly into valid ISO strings', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:float-1',
      'SUMMARY:Dentist',
      'DTSTART:20260805T113000',
      'DTEND:20260805T123000',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsed = parseIcsInvite(ics);
    expect(parsed).not.toBeNull();
    expect(parsed?.allDay).toBe(false);
    expect(Number.isNaN(Date.parse(parsed?.startIso ?? ''))).toBe(false);
    expect(Number.isNaN(Date.parse(parsed?.endIso ?? ''))).toBe(false);
    const diffMs = Date.parse(parsed?.endIso ?? '') - Date.parse(parsed?.startIso ?? '');
    expect(diffMs).toBe(60 * 60 * 1000);
  });

  it('extracts video meeting URLs for Zoom, Meet, Teams, Webex, Whereby, Jitsi, and Cal.com', () => {
    const urls = [
      'https://zoom.us/j/123456789',
      'https://acme.zoom.us/j/987654321?pwd=xyz',
      'https://meet.google.com/xyz-abcd-efg',
      'https://teams.microsoft.com/l/meetup-join/abc123',
      'https://acme.webex.com/acme/j.php?MTID=m12345',
      'https://whereby.com/standup-room',
      'https://meet.jit.si/MinoDailyStandup',
      'https://app.cal.com/video/booking-42',
    ];

    for (const expectedUrl of urls) {
      const ics = [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:vid-test',
        'DTSTART:20260601T100000Z',
        'SUMMARY:Call',
        `DESCRIPTION:Join here: ${expectedUrl}.`,
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');

      const parsed = parseIcsInvite(ics);
      expect(parsed?.meetingUrl).toBe(expectedUrl);
    }
  });

  it('ignores non-meeting or spoofed URLs when extracting meetingUrl', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'UID:spoof-test',
      'DTSTART:20260601T100000Z',
      'SUMMARY:Coffee',
      'LOCATION:https://evil.example/zoom.us/j/123',
      'DESCRIPTION:See https://zoom.us.evil.example/j/123 or http://zoom.us/j/123',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsed = parseIcsInvite(ics);
    expect(parsed?.meetingUrl).toBeNull();
  });

  it('extracts only the first VEVENT when multiple VEVENT blocks exist', () => {
    const ics = [
      'BEGIN:VCALENDAR',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:evt-first',
      'SUMMARY:First Event',
      'DTSTART:20260601T100000Z',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:evt-second',
      'SUMMARY:Second Event',
      'DTSTART:20260602T100000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const parsed = parseIcsInvite(ics);
    expect(parsed?.uid).toBe('evt-first');
    expect(parsed?.summary).toBe('First Event');
  });

  it('returns null for invalid or VEVENT-less inputs', () => {
    expect(parseIcsInvite('')).toBeNull();
    expect(parseIcsInvite('not an ics file')).toBeNull();
    expect(parseIcsInvite('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR')).toBeNull();
    expect(
      parseIcsInvite(
        'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:no-date\r\nEND:VEVENT\r\nEND:VCALENDAR',
      ),
    ).toBeNull();
  });
});

describe('buildIcsReply', () => {
  it('generates a valid RFC 5546 REPLY with CRLF line endings that round-trips cleanly', () => {
    const invite = parseIcsInvite(GOOGLE_CALENDAR_ICS, { selfEmail: 'bob@company.com' });
    expect(invite).not.toBeNull();
    if (!invite) return;

    const reply = buildIcsReply({
      invite,
      attendeeEmail: 'bob@company.com',
      attendeeName: 'Bob Smith',
      status: 'ACCEPTED',
    });

    // Must use CRLF endings throughout
    expect(reply.endsWith('\r\n')).toBe(true);
    expect(reply.replace(/\r\n/g, '')).not.toContain('\n');

    expect(reply).toContain('BEGIN:VCALENDAR\r\n');
    expect(reply).toContain('METHOD:REPLY\r\n');
    expect(reply).toContain('UID:gcal-evt-001@google.com\r\n');
    expect(reply).toContain('DTSTART:20260515T160000Z\r\n');
    expect(reply).toContain('DTEND:20260515T164500Z\r\n');
    expect(reply).toContain('SUMMARY:Product Sync\\, Q2\r\n');
    expect(reply).toContain('ORGANIZER;CN=Alice Chen:mailto:alice@company.com\r\n');
    expect(reply).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN=Bob Smith:mailto:bob@company.com\r\n');
    expect(reply).toContain('END:VEVENT\r\nEND:VCALENDAR\r\n');

    // Round-trip verification
    const reparsed = parseIcsInvite(reply, { selfEmail: 'bob@company.com' });
    expect(reparsed).not.toBeNull();
    expect(reparsed?.method).toBe('REPLY');
    expect(reparsed?.uid).toBe('gcal-evt-001@google.com');
    expect(reparsed?.summary).toBe('Product Sync, Q2');
    expect(reparsed?.myStatus).toBe('ACCEPTED');
  });

  it('formats all-day invites with VALUE=DATE and handles DECLINED without attendeeName', () => {
    const invite = parseIcsInvite(
      [
        'BEGIN:VCALENDAR',
        'BEGIN:VEVENT',
        'UID:allday-reply-1',
        'SUMMARY:Summit',
        'DTSTART;VALUE=DATE:20261010',
        'DTEND;VALUE=DATE:20261012',
        'ORGANIZER:mailto:org@example.com',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n'),
    );
    expect(invite).not.toBeNull();
    if (!invite) return;

    const reply = buildIcsReply({
      invite,
      attendeeEmail: 'me@example.com',
      status: 'DECLINED',
    });

    expect(reply).toContain('DTSTART;VALUE=DATE:20261010\r\n');
    expect(reply).toContain('DTEND;VALUE=DATE:20261012\r\n');
    expect(reply).toContain('ORGANIZER:mailto:org@example.com\r\n');
    expect(reply).toContain('ATTENDEE;PARTSTAT=DECLINED:mailto:me@example.com\r\n');
  });
});
