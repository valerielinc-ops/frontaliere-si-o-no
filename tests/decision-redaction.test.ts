import { describe, expect, it } from 'vitest';
import { redactPersonalData } from '../functions/src/lib/decisionRedaction.js';

// Every person, address and number here is invented.
const KNOWN = {
  name: 'Anna Beispiel',
  values: ['anna.beispiel@example.test', '+41 79 000 11 22', 'Via Esempio 12, 6900 Lugano', '1990-04-17', 'Cassiera'],
};

describe('redactPersonalData', () => {
  it('strikes out every known value in the forms a page prints it', () => {
    const page = [
      'Grazie Anna Beispiel!', 'BEISPIEL, Anna', 'Scriveremo a anna.beispiel@example.test.',
      'Tel 079 000 11 22 oppure 0041790001122.', 'Indirizzo: Via   Esempio 12, 6900 Lugano.',
      'Nata il 17.04.1990 (17/4/1990).', 'Ruolo: Cassiera',
    ].join('\n');
    const out = redactPersonalData(page, KNOWN);
    for (const leaked of ['Anna', 'Beispiel', 'example.test', '000 11 22', '0001122', 'Via', 'Lugano', '1990', 'Cassiera']) {
      expect(out, leaked).not.toContain(leaked);
    }
    expect(out).toContain('Grazie');
  });

  it('strikes out e-mails, phones, IBANs, AVS numbers and labelled birth dates nobody told it about', () => {
    const out = redactPersonalData([
      'Mail: x.y-z@posta.example.test', 'Handy: +49 151 234 56 78', 'Telefon 044 123 45 67',
      'IBAN CH93 0076 2011 6238 5295 7', 'AHV 756.1234.5678.97', 'Geburtsdatum: 03.02.1985', 'né le 3 février 1985',
    ].join('\n'));
    expect(out).toContain('[email]');
    expect(out).toContain('[iban]');
    expect(out).toContain('[avs]');
    expect(out).toContain('Geburtsdatum: [birth-date]');
    expect(out).toContain('né le [birth-date]');
    expect(out.match(/\[phone\]/g)).toHaveLength(2);
    expect(out).not.toMatch(/\d{3}/);
  });

  it('leaves the page alone: steps, dates of the page, counters and short known values', () => {
    const page = 'Passo 4 di 4. Chiuso il 30.11.2026. 100% completa. 2026-11-30. Sì';
    expect(redactPersonalData(page, ['Sì', 'No', ''])).toBe(page);
  });

  it('does not strike a known value inside a longer word', () => {
    expect(redactPersonalData('Annabelle and Anna', ['Anna'])).toBe('Annabelle and [personal]');
  });

  it('never throws on odd input', () => {
    expect(redactPersonalData(undefined, null)).toBe('');
    expect(redactPersonalData('a+b (c)', ['+(', '.*'])).toBe('a+b (c)');
  });
});
