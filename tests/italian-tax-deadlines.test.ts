import { describe, expect, it } from 'vitest';
import {
  ITALIAN_TAX_DEADLINES_2026,
  formatDeadline,
  isDeadlinePast,
  nextYearlyDeadline,
} from '@/services/italianTaxDeadlines';

// Giorni fissi: qui si prova l'aritmetica del calendario, non una finestra mobile.
const at = (iso: string) => new Date(`${iso}T12:00:00`);

describe('scadenze fiscali italiane', () => {
  it('nessuna scadenza 2026 cade di sabato o domenica, dove il termine slitta', () => {
    for (const [name, iso] of Object.entries(ITALIAN_TAX_DEADLINES_2026)) {
      expect([0, 6], name).not.toContain(new Date(`${iso}T00:00:00Z`).getUTCDay());
    }
  });

  it('il modello Redditi scade il 2 novembre: il 31 ottobre 2026 è sabato', () => {
    expect(new Date('2026-10-31T00:00:00Z').getUTCDay()).toBe(6);
    expect(ITALIAN_TAX_DEADLINES_2026.redditiPF).toBe('2026-11-02');
    expect(ITALIAN_TAX_DEADLINES_2026.modello730).toBe('2026-09-30');
  });

  it('una scadenza annuale passa all’anno dopo solo dal giorno successivo', () => {
    expect(nextYearlyDeadline('03-31', at('2026-03-31'))).toBe('2026-03-31');
    expect(nextYearlyDeadline('03-31', at('2026-04-01'))).toBe('2027-03-31');
    expect(nextYearlyDeadline('12-31', at('2026-04-01'))).toBe('2026-12-31');
    expect(() => nextYearlyDeadline('31 marzo')).toThrow();
  });

  it('il giorno della scadenza è ancora utile', () => {
    expect(isDeadlinePast('2026-09-30', at('2026-09-30'))).toBe(false);
    expect(isDeadlinePast('2026-09-30', at('2026-10-01'))).toBe(true);
  });

  it.each([
    ['it', '2 novembre 2026'],
    ['en', '2 November 2026'],
    ['de', '2. November 2026'],
    ['fr', '2 novembre 2026'],
  ])('scrive la data nella lingua della pagina (%s)', (locale, expected) => {
    expect(formatDeadline('2026-11-02', locale)).toBe(expected);
  });
});
