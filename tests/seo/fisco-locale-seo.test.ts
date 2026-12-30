import { getTicinoHolidaySeo } from '../../build-plugins/shared/ticinoHolidaysEditorial';
import { describe, expect, it } from 'vitest';
import { renderOfficialWithholdingTaxTables } from '../../build-plugins/staticPagesPlugin';
import { withholdingRatesPath } from '../../services/fisco/officialWithholdingTaxTables';
import { buildPath, getSeoSection, parsePath } from '../../services/router';

import {
  FISCO_LOCALE_SEO_SOURCE_PATHS,
  resolveFiscoLocaleSeo,
  resolveFiscoLocaleSeoByPath,
} from '../../build-plugins/shared/fiscoLocaleSeo';
import {
  buildTitleWithBrand,
  META_DESCRIPTION_MAX_CHARS,
  TITLE_MAX_CHARS,
} from '../../build-plugins/shared/titleSuffix';

describe('localized Tax & Pension SEO metadata', () => {
  it('covers every localized family route in all non-Italian locales', () => {
    expect(FISCO_LOCALE_SEO_SOURCE_PATHS).toHaveLength(15);

    for (const locale of ['en', 'de', 'fr']) {
      for (const sourcePath of FISCO_LOCALE_SEO_SOURCE_PATHS) {
        const metadata = resolveFiscoLocaleSeoByPath(sourcePath, locale);
        expect(metadata, `${locale} ${sourcePath}: missing localized metadata`).toBeTruthy();
        expect(metadata!.title.length, `${locale} ${sourcePath}: title`).toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(buildTitleWithBrand(metadata!.title).length, `${locale} ${sourcePath}: branded title`)
          .toBeLessThanOrEqual(TITLE_MAX_CHARS);
        expect(metadata!.description.length, `${locale} ${sourcePath}: description`)
          .toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
        expect(metadata!.description.length, `${locale} ${sourcePath}: thin description`)
          .toBeGreaterThan(50);
      }
    }
  });

  it('resolves the four reported routes to intent-specific copy', () => {
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/', 'de'))
      .toMatchObject({ title: 'Quellensteuer Tessin 2026' });
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2027/', 'de'))
      .toMatchObject({ title: 'Offizielle Quellensteuertabellen Tessin 2027' });
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/calcola-previdenza/', 'en'))
      .toMatchObject({ title: 'Cross-Border Pension Planner' });
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/festivita-ticino/', 'de'))
      .toMatchObject(getTicinoHolidaySeo('de'));
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/dichiarazione-redditi/', 'fr'))
      .toMatchObject({ title: 'Guide de la déclaration fiscale' });
  });

  it('names no past or current year in the tax-return guides, which stay valid every year', () => {
    for (const locale of ['en', 'de', 'fr']) {
      for (const section of ['tax-return', 'tax-return-italia', 'tax-return-svizzera']) {
        const metadata = resolveFiscoLocaleSeo(section, locale)!;
        expect(`${metadata.title} ${metadata.description}`, `${locale} ${section}`).not.toMatch(/\b20\d{2}\b/);
      }
    }
  });

  it('does not reinterpret an unknown family section or Italian runtime', () => {
    expect(resolveFiscoLocaleSeo('not-a-fisco-section', 'en')).toBeNull();
    expect(resolveFiscoLocaleSeo('fisco', 'it')).toBeNull();
    expect(resolveFiscoLocaleSeo('newFrontierTaxSim', 'en'))
      .toMatchObject({ title: 'Tax Simulation for New Cross-Border Workers' });
    expect(resolveFiscoLocaleSeoByPath('/tasse-e-pensione/non-existent/', 'en')).toBeNull();
  });
});

describe('Ticino withholding tax annual pages', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('keeps the year on the %s route and reciprocal link', (locale) => {
    for (const year of [2026, 2027] as const) {
      const path = withholdingRatesPath(year, locale);
      const { route, locale: parsedLocale } = parsePath(path);
      expect(parsedLocale).toBe(locale);
      expect(getSeoSection(route)).toBe(year === 2026 ? 'withholdingRates' : 'withholdingRates2027');
      expect(buildPath(route, locale)).toBe(path);
      for (const alternateLocale of ['it', 'en', 'de', 'fr'] as const) {
        expect(buildPath(route, alternateLocale)).toBe(withholdingRatesPath(year, alternateLocale));
      }
      const section = renderOfficialWithholdingTaxTables(locale, year);
      const otherYear = year === 2026 ? 2027 : 2026;
      expect(section).toContain(`href="${withholdingRatesPath(otherYear, locale)}"`);
      expect(section.match(new RegExp(`Aliquote_${year}/[^"]+\\.pdf`, 'g')))
        .toHaveLength(year === 2026 ? 8 : 12);
      expect(section).not.toContain(`Aliquote_${otherYear}/`);
    }
  });
});
