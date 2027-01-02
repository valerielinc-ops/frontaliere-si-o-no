import { calculatorMainBlocks, injectHomepageSeoContent, renderLocaleRootShell } from '../build-plugins/staticPagesPlugin';
import { tables2027Notice } from '../services/fisco/tables2027Notice';
import { describe, expect, it } from 'vitest';
import {
  fiscalTables2027Editorial,
  homepageTax2027Html,
  tables2027NoticeHtml,
} from '../build-plugins/shared/tables2027Editorial';
import { WITHHOLDING_RATES_2027_HREF } from '../build-plugins/shared/pillarGuideHrefs';
import {
  formatWithholdingExampleRate,
  s2WithholdingComparison,
} from '../services/fisco/tables2027Examples';

const PATHS = {
  it: '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027/',
  en: '/en/taxes-and-pension/ticino-withholding-tax-rates-2027/',
  de: '/de/steuern-und-vorsorge/quellensteuer-tessin-2027/',
  fr: '/fr/impots-et-retraite/baremes-impot-a-la-source-tessin-2027/',
} as const;

describe('2027 withholding table links', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('links the correct %s table once in each new block', locale => {
    const href = PATHS[locale];
    expect(WITHHOLDING_RATES_2027_HREF[locale]).toBe(href);
    const blocks = [
      homepageTax2027Html(locale, 2026),
      tables2027NoticeHtml(locale, 2026),
      fiscalTables2027Editorial('/tasse-e-pensione/', locale).join(''),
      fiscalTables2027Editorial('/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/', locale).join(''),
    ];
    for (const block of blocks) {
      expect(block.split(`href="${href}"`)).toHaveLength(2);
    }
    expect(fiscalTables2027Editorial('/tasse-e-pensione/calcola-ristorni/', locale)).toEqual([]);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('ends the %s calculator transition copy at the change of year', locale => {
    const transition = tables2027Notice(locale, 2026).transition!;
    expect(homepageTax2027Html(locale, 2026)).toContain('data-tables-2027-notice');
    expect(homepageTax2027Html(locale, 2027)).toContain('data-tables-2027-notice');
    expect(transition).toContain('2026');
    for (const render of [homepageTax2027Html, tables2027NoticeHtml]) {
      expect(render(locale, 2026)).toContain(transition);
      expect(render(locale, 2027)).not.toContain(transition);
    }
  });

  it('matches the 2027 canton PDFs and the 2026 tariff comparison', () => {
    const s2 = s2WithholdingComparison('it');
    expect(s2.source.url).toBe('https://www4.ti.ch/fileadmin/DFE/DC/DOC-IF/Aliquote_2027/Tabella_S_2027.pdf');
    expect(s2.rows.map(row => [row.rate2026, row.rate2027])).toEqual([
      ['0,40%', '2,80%'],
      ['1,10%', '3,90%'],
      ['2,60%', '5,90%'],
    ]);

    const salaries = [4000, 6000, 8000, 10000];
    expect(salaries.map(monthly => formatWithholdingExampleRate('it', 'A0', monthly, 2027))).toEqual(['6,50%', '10,20%', '12,80%', '15,00%']);
    expect(salaries.map(monthly => formatWithholdingExampleRate('it', 'R0', monthly, 2027))).toEqual(['5,20%', '8,10%', '10,20%', '12,00%']);
    for (const rate of ['8,00%', '8,10%', '10,10%', '10,20%']) {
      expect(homepageTax2027Html('it', 2026)).toContain(rate);
    }
  });
});

describe('2027 links in static entry points', () => {
  const shell = '<html><head></head><body><div id="root"></div></body></html>';

  it.each(['it', 'en', 'de', 'fr'] as const)('adds the %s link in fresh and incremental home HTML', locale => {
    const fresh = injectHomepageSeoContent(shell, locale);
    const previous = fresh.replace(/<section id="hp-tax-2027"[\s\S]*?<\/section>/, '');
    const repaired = injectHomepageSeoContent(previous, locale);
    for (const html of [fresh, repaired, injectHomepageSeoContent(repaired, locale)]) {
      const blocks = html.match(/<section id="hp-tax-2027"[\s\S]*?<\/section>/g) ?? [];
      expect(blocks).toHaveLength(1);
      expect(blocks[0].split(`href="${PATHS[locale]}"`)).toHaveLength(2);
    }
  });

  it.each(['en', 'de', 'fr'] as const)('replaces the Italian tax block when mirroring the %s home', locale => {
    const html = renderLocaleRootShell(injectHomepageSeoContent(shell, 'it'), locale);
    const section = html.match(/<section id="hp-tax-2027"[\s\S]*?<\/section>/)?.[0];
    expect(section).toContain(`href="${PATHS[locale]}"`);
    expect(section).not.toContain(PATHS.it);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('ships the %s link in the calculator main content', locale => {
    // cron-count-ok: due pezzi = un solo link nella pagina, non un conteggio dai dati.
    expect(calculatorMainBlocks(locale).join('').split(`href="${PATHS[locale]}"`)).toHaveLength(2);
  });
});
