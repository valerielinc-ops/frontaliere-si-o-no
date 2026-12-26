import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TICINO_ADULT_AVERAGE_PREMIUM_CHF,
  ticinoAdultAveragePremium,
} from '../services/ticinoAveragePremium';

const read = (path: string): string => readFileSync(resolve(__dirname, '..', path), 'utf8');
const LOCALES = ['it', 'en', 'de', 'fr'] as const;

describe('premio medio ticinese: una sola fonte', () => {
  it('passa al premio 2027 il 1° gennaio', () => {
    expect(ticinoAdultAveragePremium(new Date(2026, 11, 31))).toEqual({ year: 2026, chf: 582.3 });
    expect(ticinoAdultAveragePremium(new Date(2027, 0, 1))).toEqual({ year: 2027, chf: 603.6 });
    expect(TICINO_ADULT_AVERAGE_PREMIUM_CHF).toEqual({ 2026: 582.3, 2027: 603.6 });
  });

  it.each(['components/comparators/CostOfLiving.tsx', 'components/guide/PermitCompare.tsx'])(
    '%s non riscrive importi propri',
    (path) => {
      const source = read(path);
      expect(source).toContain('ticinoAdultAveragePremium');
      expect(source).not.toMatch(/health(CHF)?: 3\d\d\b/);
    },
  );
});

describe('tabella permessi', () => {
  const source = read('components/guide/WorkPermitsGuide.tsx');
  const firstValue = (row: string): string | undefined =>
    source.match(new RegExp(`t\\('permits\\.cmp\\.${row}'\\), \\.\\.\\.valuesByPermit\\(\\[t\\('permits\\.cmp\\.(\\w+)'\\)`))?.[1];

  it('dà al permesso G la mobilità professionale e il versamento al 3a', () => {
    expect(firstValue('jobChange')).toBe('free');
    expect(firstValue('selfEmployed')).toBe('yes');
    expect(firstValue('pillar3')).toBe('yesNoAutoDeduction');
  });

  it.each(LOCALES)('%s ha il testo del 3a', (locale) => {
    expect(read(`services/locales/${locale}-guide.ts`)).toContain("'permits.cmp.yesNoAutoDeduction'");
  });
});

describe('contributo SSN e cambio', () => {
  it.each(LOCALES)('%s dice chi paga il contributo e scrive il cambio nel verso giusto', (locale) => {
    const source = read(`services/locales/${locale}-comparatori.ts`);
    expect(source).toContain("'health.lamalSsn.whoPays'");
    expect(source).toContain('1 CHF = {rate} EUR');
    expect(source).not.toContain('{rate} EUR/CHF');
    for (const suffix of ['vita', 'fisco']) {
      expect(read(`services/locales/${locale}-${suffix}.ts`)).not.toMatch(/(fxRate|exchangeRate)': '.*EUR\/CHF/);
    }
  });

  it('il calcolatore LAMal / SSN mostra chi paga', () => {
    expect(read('components/comparators/LamalSsnBreakeven.tsx')).toContain("t('health.lamalSsn.whoPays')");
  });
});
