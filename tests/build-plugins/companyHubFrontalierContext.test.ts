import { describe, expect, it } from 'vitest';
import { renderCompanyHubFrontalierContext } from '../../build-plugins/shared/companyHubFrontalierContext';
import { ticinoSectorMedian } from '../../build-plugins/shared/lseSentences';
import fuelPricesSnapshot from '../../public/data/fuel-prices.json';

const esc = (raw: string): string => raw
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const base = {
  companyName: 'Migros',
  displayCanton: 'Ticino',
  primaryLocation: 'Lugano',
  companyContracts: ['tempo indeterminato'],
  jobCount: 4,
  locale: 'it' as const,
  esc,
};

describe('renderCompanyHubFrontalierContext', () => {
  it('keeps the prose collapsed and dates the exchange rate it uses', () => {
    const snapshot = fuelPricesSnapshot as {
      generatedAt?: string;
      sources?: { exchangeRate?: { eurPerChf?: number } };
    };
    const rate = (snapshot.sources?.exchangeRate?.eurPerChf ?? Number.NaN).toFixed(2).replace('.', ',');
    const date = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'long', year: 'numeric' })
      .format(new Date(snapshot.generatedAt ?? ''));
    const html = renderCompanyHubFrontalierContext(base);

    expect(html).toContain('<details class="company-hub-seo-details"><summary>Lavorare da Migros come frontaliere</summary>');
    expect(html).toContain('<summary>Come candidarsi e domande frequenti</summary>');
    expect(html).not.toContain('<section class="s-7uP4UM">');
    expect(html).toContain(`Al cambio del ${date} (${rate} euro per franco)`);
  });

  it('uses the industry median only when the profile names an industry', () => {
    const anyIndustry = renderCompanyHubFrontalierContext(base);
    expect(anyIndustry).toContain('di tutti i settori');
    expect(anyIndustry).toContain(ticinoSectorMedian('total', 'it'));

    const retail = renderCompanyHubFrontalierContext({ ...base, nogaDivision: '47' });
    expect(retail).toContain('del settore «Commercio al dettaglio»');
    expect(retail).toContain(ticinoSectorMedian('47', 'it'));

    // An unknown division falls back to the general median instead of failing the build.
    expect(renderCompanyHubFrontalierContext({ ...base, nogaDivision: '999' })).toBe(anyIndustry);
  });

  it('says whose salary the example is, in every language', () => {
    const disclaimers = {
      it: 'non lo stipendio di Migros',
      en: 'not the salary paid by Migros',
      de: 'nicht der Lohn bei Migros',
      fr: 'pas le salaire versé par Migros',
    } as const;
    for (const locale of ['it', 'en', 'de', 'fr'] as const) {
      expect(renderCompanyHubFrontalierContext({ ...base, locale }).replace(/’/g, "'")).toContain(disclaimers[locale]);
    }
  });
});
