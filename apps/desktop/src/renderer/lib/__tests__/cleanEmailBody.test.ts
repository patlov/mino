import { describe, expect, it } from 'vitest';
import { splitPlainTextEmail } from '../cleanEmailBody.js';

describe('splitPlainTextEmail', () => {
  it('folds German corporate signature + nested >>>> quoted history while keeping the reply crisp', () => {
    const raw = [
      'Hallo Herr Lov,',
      '',
      'Alles Weitere erfolgt wie besprochen.',
      'Ich wünsche ein schönes Wochenende und verbleibe',
      '',
      'mit freundlichen Grüßen',
      'Markus Pilzweger',
      '',
      '_____________________________',
      'Real-Treuhand Immobilien Bayern GmbH',
      '80333 München, Brienner Straße 23',
      'HRB 150521, Amtsgericht München',
      '',
      'Der Austausch von Nachrichten mit o.a. Absender via e-mail dient ausschließlich Informationszwecken.',
      '',
      'Am 18.12.2026 um 14:22 schrieb Patrick Lov:',
      '>>>> Passt für mich — bitte senden Sie mir die finale Version.',
      '>>>>',
      '>>> <TÜRK_HSA_WHG 3.0.1.pdf>',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toContain('Alles Weitere erfolgt wie besprochen.');
    expect(cleaned.mainText).toContain('Markus Pilzweger');
    expect(cleaned.mainText).not.toContain('Real-Treuhand Immobilien Bayern GmbH');
    expect(cleaned.mainText).not.toContain('>>>>');
    expect(cleaned.hiddenText).toContain('Real-Treuhand Immobilien Bayern GmbH');
    expect(cleaned.hiddenText).toContain('>>>> Passt für mich');
    expect(cleaned.hiddenLabel).toBe('quoted history & disclaimer');
  });

  it('folds English On ... wrote: reply chains including multi-line wrapped headers', () => {
    const raw = [
      'Sounds good, let us ship on Thursday.',
      '',
      'On Tue, Dec 22, 2026 at 10:15 AM Clara Weber',
      '<clara@example.com> wrote:',
      '> Hey Patrick,',
      '> Can we target Thursday for the release?',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toBe('Sounds good, let us ship on Thursday.');
    expect(cleaned.hiddenText).toContain('Clara Weber');
    expect(cleaned.hiddenText).toContain('Can we target Thursday');
    expect(cleaned.hiddenLabel).toBe('quoted history');
  });

  it('folds Outlook Von:/Gesendet:/An:/Betreff: headers cleanly', () => {
    const raw = [
      'Danke, habe ich erhalten.',
      '',
      'Von: Markus Pilzweger <pilzweger@rtm.at>',
      'Gesendet: Freitag, 19. Dezember 2026 09:30',
      'An: Patrick Lov <patrick@example.com>',
      'Betreff: AW: MV - Türkenstr. 52e',
      '',
      'Anbei die Unterlagen.',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toBe('Danke, habe ich erhalten.');
    expect(cleaned.hiddenText).toContain('Von: Markus Pilzweger');
    expect(cleaned.hasQuoted).toBe(true);
  });

  it('folds trailing legal disclaimer without a divider line', () => {
    const raw = [
      'Thanks for sending the invoice over.',
      'Best,',
      'Alex',
      '',
      'This email and any attachments are confidential and intended solely for the addressee.',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toBe('Thanks for sending the invoice over.\nBest,\nAlex');
    expect(cleaned.hiddenText).toContain('confidential');
    expect(cleaned.hiddenLabel).toBe('signature & disclaimer');
  });

  it('preserves interleaved inline replies and only folds the trailing quote block', () => {
    const raw = [
      'See answers inline:',
      '',
      '> Question 1: Does Tuesday work?',
      'Yes, 10am works great.',
      '',
      '> Question 2: Should we invite Sam?',
      'Sure, go ahead.',
      '',
      '>>>> Old thread text from last week',
      '>>>> More old text',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toContain('Yes, 10am works great.');
    expect(cleaned.mainText).toContain('Sure, go ahead.');
    expect(cleaned.mainText).not.toContain('Old thread text from last week');
    expect(cleaned.hiddenText).toContain('Old thread text from last week');
  });

  it('never hides the entire message if the email consists solely of quoted lines', () => {
    const raw = [
      '>>>> Alles Weitere erfolgt wie besprochen.',
      '>>>> Real-Treuhand Immobilien Bayern GmbH',
    ].join('\n');

    const cleaned = splitPlainTextEmail(raw);
    expect(cleaned.mainText).toBe(raw);
    expect(cleaned.hiddenText).toBe('');
  });
});
