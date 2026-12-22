import { describe, expect, it } from 'vitest';
import { parseMailtoUrl } from '../mailto.js';

describe('parseMailtoUrl', () => {
  it('parses a full mailto URL with multiple recipients, cc, bcc, subject, and body', () => {
    const result = parseMailtoUrl(
      'mailto:alice@example.com,bob@example.com?cc=carol@example.com,dave@example.com&bcc=secret@example.com&subject=Hello%20World&body=Line%201%0ALine%202',
    );

    expect(result).toEqual({
      to: ['alice@example.com', 'bob@example.com'],
      cc: ['carol@example.com', 'dave@example.com'],
      bcc: ['secret@example.com'],
      subject: 'Hello World',
      body: 'Line 1\nLine 2',
    });
  });

  it('preserves literal + while decoding %20 as space and %2B as +', () => {
    const result = parseMailtoUrl(
      'mailto:alice+tag@example.com?cc=bob+work@example.com&subject=C++%20and%201%2B1&body=a+b%20=%20c',
    );

    expect(result).toEqual({
      to: ['alice+tag@example.com'],
      cc: ['bob+work@example.com'],
      bcc: [],
      subject: 'C++ and 1+1',
      body: 'a+b = c',
    });
  });

  it('handles case-insensitive scheme and query keys, plus to= query parameter', () => {
    const result = parseMailtoUrl(
      'MAILTO:first@example.com?TO=second@example.com&CC=c1@example.com&cc=c2@example.com&Bcc=b@example.com&SUBJECT=Status&Body=All%20good',
    );

    expect(result).toEqual({
      to: ['first@example.com', 'second@example.com'],
      cc: ['c1@example.com', 'c2@example.com'],
      bcc: ['b@example.com'],
      subject: 'Status',
      body: 'All good',
    });
  });

  it('handles empty recipient mailto URLs', () => {
    expect(parseMailtoUrl('mailto:?subject=Hi&body=Quick%20note')).toEqual({
      to: [],
      cc: [],
      bcc: [],
      subject: 'Hi',
      body: 'Quick note',
    });

    expect(parseMailtoUrl('mailto:')).toEqual({
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      body: '',
    });
  });

  it('handles quoted display names with commas, Unicode, and malformed percent escapes', () => {
    const quoted = parseMailtoUrl(
      'mailto:%22Doe%2C%20Jane%22%20%3Cjane%40example.com%3E,bob@example.com?subject=Caf%C3%A9%20100% done',
    );

    expect(quoted).toEqual({
      to: ['"Doe, Jane" <jane@example.com>', 'bob@example.com'],
      cc: [],
      bcc: [],
      subject: 'Café 100% done',
      body: '',
    });
  });

  it('returns null for non-mailto URLs and empty strings', () => {
    expect(parseMailtoUrl('')).toBeNull();
    expect(parseMailtoUrl('   ')).toBeNull();
    expect(parseMailtoUrl('https://example.com')).toBeNull();
    expect(parseMailtoUrl('javascript:alert(1)')).toBeNull();
    expect(parseMailtoUrl('alice@example.com')).toBeNull();
  });
});
