import { productionRuntimeOptionsFor } from '../scripts/lib/prospector/source-adapters.mjs';
import { describe, it, expect } from 'vitest';
import {
  MEDIMEO_KEY,
  MEDIMEO_COMPANY_NAME,
  isMedimeoJob,
  isMedimeoExpectedDetailFilter,
  resolveMedimeoGeography,
  cantonOfMedimeoLocationLine,
  extractMedimeoDetailFields,
  isTrustedDomain,
} from '../scripts/lib/medimeo-job-parser.mjs';
import { slugify } from '../scripts/lib/crawler-template.mjs';
import { geographyFieldsForDecision } from '../scripts/lib/prospector/spec-crawler.mjs';
import { resolveDetailOrListingSwissGeography, sourceBackedSwissGeographyFields } from '../scripts/lib/prospector/location-evidence.mjs';

describe('Medimeo AG crawler parser', () => {
  // ── Constants ──
  it('exports valid company key and name', () => {
    expect(MEDIMEO_KEY).toBe('medimeo');
    expect(MEDIMEO_COMPANY_NAME).toBe('Medimeo AG');
  });

  // ── isCompanyJob ──
  describe('isMedimeoJob', () => {
    it('matches by companyKey', () => {
      expect(isMedimeoJob({ companyKey: 'medimeo' })).toBe(true);
    });

    it('rejects another crawler key even with the same company metadata', () => {
      expect(isMedimeoJob({
        companyKey: 'medimeo-ch',
        company: 'Medimeo AG',
        url: 'https://medimeo.ch/jobs/123',
      })).toBe(false);
    });

    it('rejects ambiguous company and URL fallbacks', () => {
      expect(isMedimeoJob({ company: 'Medimeo AG' })).toBe(false);
      expect(isMedimeoJob({ url: 'https://medimeo.ch/jobs/123' })).toBe(false);
    });

    it('rejects unrelated jobs', () => {
      expect(isMedimeoJob({ companyKey: 'other-company', company: 'Other', url: 'https://other.com/jobs' })).toBe(false);
    });

    it('handles null/undefined gracefully', () => {
      expect(isMedimeoJob(null)).toBe(false);
      expect(isMedimeoJob(undefined)).toBe(false);
      expect(isMedimeoJob({})).toBe(false);
    });
  });

  // ── isTrustedDomain ──
  describe('isTrustedDomain', () => {
    it('trusts primary domain', () => {
      expect(isTrustedDomain('https://medimeo.ch/careers/job-123')).toBe(true);
    });

    it('trusts subdomains', () => {
      expect(isTrustedDomain('https://careers.medimeo.ch/job/456')).toBe(true);
    });

    it('rejects other domains', () => {
      expect(isTrustedDomain('https://example.com/jobs')).toBe(false);
    });

    it('handles invalid URLs', () => {
      expect(isTrustedDomain('')).toBe(false);
      expect(isTrustedDomain('not-a-url')).toBe(false);
    });
  });

  describe('isMedimeoExpectedDetailFilter', () => {
    it('classifies mixed Swiss/Liechtenstein geography as an expected filter', () => {
      expect(isMedimeoExpectedDetailFilter({
        reason: 'geography',
        decision: { explicitlyForeign: true, geography: null },
      })).toBe(true);
    });

    it('keeps missing geography evidence in the completeness denominator', () => {
      expect(isMedimeoExpectedDetailFilter({
        reason: 'geography',
        decision: { explicitlyForeign: false, geography: null },
      })).toBe(false);
    });

    it('does not classify transport or tenant failures as expected filters', () => {
      expect(isMedimeoExpectedDetailFilter({
        reason: 'detail',
        decision: { explicitlyForeign: true, geography: null },
      })).toBe(false);
    });
  });

  describe('resolveMedimeoGeography', () => {
    it('keeps a broad source region when structured locality repeats the display label', () => {
      expect(resolveMedimeoGeography({
        location: 'Region Basel',
        addressLocality: 'Region Basel',
        addressRegion: 'BS',
        addressCountry: 'CH',
      })).toMatchObject({ location: 'Region Basel', canton: 'BS', addressCountry: 'CH' });
    });

    it('resolves broad Swiss regions without inventing a municipality', () => {
      expect(resolveMedimeoGeography({
        location: 'Region Zürich',
        addressLocality: 'Region Zürich',
        addressRegion: 'ZH',
        addressCountry: 'CH',
      })).toMatchObject({ location: 'Region Zürich', canton: 'ZH', addressCountry: 'CH' });
    });

    it('does not bypass a foreign structured-region conflict through the fallback', () => {
      expect(resolveMedimeoGeography({
        location: 'Region Basel',
        addressLocality: 'Region Basel',
        addressRegion: 'Lombardy',
        addressCountry: 'CH',
      })).toBeNull();
    });

    it('rejects contradictory country fields before preferring addressCountry', () => {
      expect(resolveMedimeoGeography({
        location: 'Lugano',
        addressCountry: 'CH',
        country: 'Italy',
        addressRegion: 'ZH',
      })).toBeNull();
    });

    it('rejects a structured canton that conflicts with the source locality', () => {
      expect(resolveMedimeoGeography({
        location: 'Lugano',
        addressCountry: 'CH',
        addressRegion: 'ZH',
      })).toBeNull();
    });
  });

  describe('source-backed geography projection', () => {
    it('selects a concrete municipality from a multi-area source label', () => {
      expect(sourceBackedSwissGeographyFields(
        {
          location: 'Biel / Solothurn / Mittelland',
          addressLocality: 'Soletta',
          addressCountry: 'CH',
        },
        {
          location: 'Biel / Solothurn / Mittelland',
          canton: 'SO',
          addressCountry: 'CH',
        },
      )).toMatchObject({
        location: 'Biel / Solothurn / Mittelland',
        addressLocality: 'Solothurn',
        addressRegion: 'SO',
      });
      expect(sourceBackedSwissGeographyFields(
        {
          location: 'Biel / Solothurn / Mittelland',
          addressLocality: 'Biel',
          addressCountry: 'CH',
        },
        {
          location: 'Biel / Solothurn / Mittelland',
          canton: 'SO',
          addressCountry: 'CH',
        },
      )?.addressLocality).toBe('Solothurn');
    });

    it('preserves a concrete source locality for a multi-area location', () => {
      expect(sourceBackedSwissGeographyFields(
        {
          location: 'Olten / Aargau',
          addressLocality: 'Olten',
          addressCountry: 'CH',
        },
        {
          location: 'Olten / Aargau',
          canton: 'SO',
          addressCountry: 'CH',
        },
      )?.addressLocality).toBe('Olten');
    });
  });

  // ── slugify (imported from crawler-template) ──
  describe('slugify', () => {
    it('converts title to URL-safe slug', () => {
      const slug = slugify('Software Engineer (m/f/d)');
      expect(slug).toBe('software-engineer-m-f-d');
    });

    it('strips diacritics', () => {
      expect(slugify('Ingénieur qualité')).toBe('ingenieur-qualite');
    });

    it('builds slug with company suffix inline', () => {
      expect(slugify('Developer medimeo ch')).toBe('developer-medimeo-ch');
    });

    it('respects max length', () => {
      const long = 'a'.repeat(200);
      expect(slugify(long).length).toBeLessThanOrEqual(90);
    });
  });

  // ── Job Shape Validation ──
  describe('job shape', () => {
    // A minimal valid job for reference
    const validJob = {
      id: 'medimeo-abc123',
      slug: 'test-position-medimeo-ch',
      slugByLocale: { de: 'test-position-medimeo-ch' },
      company: 'Medimeo AG',
      companyKey: 'medimeo',
      title: 'Test Position',
      titleByLocale: { de: 'Test Position' },
      description: 'A test job description for validation.',
      descriptionByLocale: { de: 'A test job description for validation.' },
      location: 'Lugano',
      canton: 'TI',
      url: 'https://medimeo.ch/jobs/test',
      source: 'Medimeo AG Dedicated Parser',
      sourceLang: 'de',
      crawledAt: new Date().toISOString(),
    };

    it('has all required fields', () => {
      const required = [
        'id', 'slug', 'slugByLocale', 'company', 'companyKey',
        'title', 'titleByLocale', 'description', 'descriptionByLocale',
        'location', 'canton', 'url', 'source', 'sourceLang', 'crawledAt',
      ];
      for (const field of required) {
        expect(validJob).toHaveProperty(field);
      }
    });

    it('slug only contains source locale', () => {
      const locales = Object.keys(validJob.slugByLocale);
      expect(locales).toHaveLength(1);
      expect(locales[0]).toBe(validJob.sourceLang);
    });

    it('id starts with company key', () => {
      expect(validJob.id).toMatch(/^medimeo-/);
    });

    it('slug is URL-safe', () => {
      expect(validJob.slug).toMatch(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/);
    });
  });

  // Shape of the real vacancy page (24-12-2026), with an invented vacancy.
  describe('location line under the title', () => {
    const page = (region: string, line: string, text = '', address?: { addressLocality: string; postalCode: string }) => `<h1>Fachperson Beispiel 60-100%</h1>
      <div class="icon"><i class="ion-ios-pin"></i></div><div class="content"><p>${line}</p>
      </div><script type="application/ld+json">${JSON.stringify({
        '@type': 'JobPosting',
        title: 'Fachperson Beispiel 60-100%',
        description: `${text} ${'Beispieltext '.repeat(60)}`,
        jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressRegion: region, addressCountry: 'CH', ...address } },
      })}</script>`;
    const geography = (region: string, line: string, text = '') => resolveMedimeoGeography(
      extractMedimeoDetailFields(page(region, line, text), 'https://medimeo.ch/job/beispiel/', {}),
    );

    it('takes the canton it names when the structured data names a region of several', () => {
      expect(geography('Zentralschweiz', 'Kanton Schwyz am Zürichsee')).toMatchObject({ canton: 'SZ', location: 'Kanton Schwyz am Zürichsee' });
      expect(geography('Ostschweiz / Liechtenstein', 'Kanton St. Gallen')).toMatchObject({ canton: 'SG' });
    });

    it('never overrules a town the structured data gives', () => {
      expect(geography('Winterthur', 'Kanton Thurgau')).toMatchObject({ canton: 'ZH', location: 'Winterthur' });
    });

    // #23363: the structured value is often an entry of a region menu, and its
    // first town gave the canton (Schaffhausen ads published in Zurich).
    it('lets the line overrule a region menu entry that spans cantons', () => {
      expect(geography('Winterthur / Schaffhausen', 'Kanton Schaffhausen')).toMatchObject({ canton: 'SH', location: 'Kanton Schaffhausen' });
      expect(geography('Olten / Aargau', 'Kanton Aargau')).toMatchObject({ canton: 'AG' });
      expect(geography('Region Basel', 'Raum Basel', 'Gearbeitet wird im Baselbiet.'))
        .toMatchObject({ canton: 'BL', location: 'Baselbiet' });
      expect(geography('Region Basel', 'Basel', 'Wohnen in Basel oder im Baselbiet.'))
        .toMatchObject({ canton: 'BS', location: 'Basel' });
      expect(geography('Biel / Solothurn / Mittelland', '20min von Zürich')).toBeNull();
      expect(geography('Olten / Aargau', 'Zwischen Aarau und Luzern')).toBeNull();
    });

    // The runtime judges the fields again, and the parser its output: «SH» and
    // «BE» read as foreign codes, «Basel-Landschaft» as no place at all.
    it('keeps the placed ad through the runtime and the parser', () => {
      for (const [region, line, text, canton] of [
        ['Winterthur / Schaffhausen', 'Kanton Schaffhausen', '', 'SH'],
        ['Biel / Solothurn / Mittelland', 'Kanton Bern', '', 'BE'],
        ['Ostschweiz', 'Ostschweiz', 'Eine Praxis im Kanton Basel-Landschaft.', 'BL'],
        ['Region Basel', 'Raum Basel', 'Gearbeitet wird im Baselbiet.', 'BL'],
        ['Winterthur / Schaffhausen', 'Deutschschweiz', 'Eine Praxis im Kanton Appenzell Ausserrhoden.', 'AR'],
      ]) {
        const detail = extractMedimeoDetailFields(page(region, line, text), 'https://medimeo.ch/job/beispiel/', {});
        const row = geographyFieldsForDecision(resolveDetailOrListingSwissGeography(detail, {}, {}));
        expect(row && resolveMedimeoGeography(row), line).toMatchObject({ canton });
      }
    });

    it('takes the workplace the text states when the line names no canton', () => {
      expect(geography('Ostschweiz / Liechtenstein', 'Ostschweiz, grenznah', 'Eine Praxis im Kanton Thurgau.'))
        .toMatchObject({ canton: 'TG', location: 'Kanton Thurgau' });
      expect(geography('Ostschweiz / Liechtenstein', 'Dreiländereck CH-AT-DE', 'Im St. Galler Rheintal arbeiten Sie.'))
        .toMatchObject({ canton: 'SG', location: 'Kanton St. Gallen' });
      // a compound canton name is read whole, not by its first word
      for (const [name, canton] of [['Basel-Landschaft', 'BL'], ['Appenzell Ausserrhoden', 'AR'], ['Appenzell Innerrhoden', 'AI'], ['Graubünden', 'GR']]) {
        expect(extractMedimeoDetailFields(
          page('Ostschweiz', 'Ostschweiz', `Eine Praxis im Kanton ${name}.`), 'https://medimeo.ch/job/beispiel/', {},
        ), name).toMatchObject({ addressRegion: canton });
      }
      // a town that is merely reachable, or two cantons, place nothing
      expect(geography('Zentralschweiz', 'Zentralschweiz', 'Luzern und Zürich erreichen Sie in einer Stunde.')).toBeNull();
      expect(geography('Zentralschweiz', 'Zentralschweiz', 'im Kanton Zug oder im Kanton Schwyz')).toBeNull();
    });

    it.each([
      ['Olten / Aargau', 'Deutschschweiz', '', 'SO'],
      ['Freiburg / Neuenburg', 'Seeland', '', 'NE'],
      ['Region Basel', 'Raum Basel', 'Mit dem Zug sind es ungefähr zehn Minuten von Basel.', 'BS'],
      ['Region Basel', 'Raum Basel', 'Eine Klinik im Kanton Basel-Landschaft ist in zehn Minuten erreichbar.', 'BS'],
      ['Region Basel', 'Basel', 'Gearbeitet wird im Baselbiet.', 'BS'],
    ])('keeps the posting listed without assigning a menu canton for %s', (region, line, text, incumbent) => {
      const runtime = productionRuntimeOptionsFor({ companyKey: 'medimeo' });
      const detail = runtime!.detailExtractor!(page(region, line, text), 'https://medimeo.ch/job/beispiel/', {});
      const decision = resolveDetailOrListingSwissGeography(detail, {
        location: region, addressCountry: 'CH', addressRegion: `CH-${incumbent}`,
      });
      expect(detail.unresolvedDeclaredWorkplace).toBe(true);
      expect(resolveMedimeoGeography(detail)).toBeNull();
      expect(decision).toMatchObject({ geography: null, explicitlyForeign: false, hasDeclaredLocation: true });
      expect(runtime!.isExpectedDetailFilter!({ reason: 'geography', decision, detail, descriptionSufficient: true })).toBe(true);
      expect(isMedimeoExpectedDetailFilter({ reason: 'geography', decision, detail, descriptionSufficient: false })).toBe(false);
    });

    it('leaves out a line with no canton, or with two', () => {
      expect(geography('Zentralschweiz', 'Zentralschweiz')).toBeNull();
      expect(cantonOfMedimeoLocationLine('Zwischen Winterthur und St. Gallen')).toBe('');
    });

    it('preserves an authoritative postal address when the visible line and prose conflict', () => {
      const html = page('BS', 'Basel', 'Gearbeitet wird im Baselbiet.', { addressLocality: 'Basel', postalCode: '4051' });
      const detail = extractMedimeoDetailFields(html, 'https://medimeo.ch/job/beispiel/', {});
      expect(resolveDetailOrListingSwissGeography(detail).geography).toMatchObject({ canton: 'BS', postalCode: '4051' });
    });
  });
});
