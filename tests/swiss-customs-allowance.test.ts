/** Franchigia svizzera sulla spesa: 150 franchi nel calcolo e nei testi delle quattro lingue. */
import { describe, expect, it } from 'vitest';
import { SWISS_CUSTOMS_ALLOWANCE_CHF, exceedsSwissCustomsAllowance } from '../services/swissCustomsAllowance';
import it_ from '../services/locales/it-comparatori';
import en from '../services/locales/en-comparatori';
import de from '../services/locales/de-comparatori';
import fr from '../services/locales/fr-comparatori';

describe('franchigia doganale svizzera', () => {
  it('l’avviso scatta oltre i 150 franchi, non oltre i 300', () => {
    const eurPerChf = 1.05;
    expect(SWISS_CUSTOMS_ALLOWANCE_CHF).toBe(150);
    expect(exceedsSwissCustomsAllowance(150 * eurPerChf, eurPerChf)).toBe(false);
    expect(exceedsSwissCustomsAllowance(151 * eurPerChf, eurPerChf)).toBe(true);
    expect(exceedsSwissCustomsAllowance(200 * eurPerChf, eurPerChf)).toBe(true);
  });

  it('senza un cambio valido non segnala nulla', () => {
    expect(exceedsSwissCustomsAllowance(500, 0)).toBe(false);
    expect(exceedsSwissCustomsAllowance(500, Number.NaN)).toBe(false);
  });

  it.each([['it', it_], ['en', en], ['de', de], ['fr', fr]] as const)('testi %s: 150 franchi e IVA al 2,6% per gli alimenti', (_locale, texts) => {
    for (const key of ['shopping.customsDesc', 'shopping.customsWarning', 'shopping.faq2A']) {
      const text = (texts as Record<string, string>)[key];
      expect(text, key).toContain('150');
      expect(text, key).not.toMatch(/(?<!\d)300(?!\d)/);
    }
    for (const key of ['shopping.customsDesc', 'shopping.faq2A']) {
      expect((texts as Record<string, string>)[key], key).toMatch(/2[.,]6/);
    }
  });
});
