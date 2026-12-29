/**
 * Tests for `services/seo/meta-descriptions.ts` — the shared 140-150 char
 * meta-description templates introduced by F3a (Job Page CTR Optimization).
 *
 * Verifies, per page type × locale:
 *   - 140-150 visible-char length (with a 10-character display buffer).
 *   - Primary keyword match.
 *   - Specific dynamic number (live job count) when count > 0.
 *   - Call-to-action verb present.
 *   - All 4 locales covered.
 */

import { describe, it, expect } from 'vitest';
import { type JobPageLocale, JOB_PAGE_LOCALES } from '../services/seo/job-board-titles';
import {
  buildListingHubMeta,
  buildCityHubMeta,
  buildCantonHubMeta,
  buildRoleHubMeta,
  buildEmployerHubMeta,
  buildRecencyHubMeta,
  visibleLength,
  isValidMetaLength,
  META_MIN_CHARS,
  META_MAX_CHARS,
  JOB_HUB_CTA,
} from '../services/seo/meta-descriptions';

const LOCALES: readonly JobPageLocale[] = JOB_PAGE_LOCALES;
const CITIES = ['Lugano', 'Mendrisio', 'Bellinzona', 'Chiasso', 'Locarno'] as const;
const ROLES = ['Infermiere', 'Autista', 'OSS', 'Educatore', 'Amministrativo', 'Sanità'] as const;
const COMPANIES = ['EOC', 'Lidl', 'IKEA', 'PharmaTech', 'Casa Anziani Malcantonese'] as const;
const DAYS = [1, 3, 7] as const;
const SAMPLE_COUNTS = [0, 1, 42, 148, 500, 2408, 12345] as const;
const YEAR = 2026;

const CTA_KEYWORDS: Record<JobPageLocale, RegExp> = {
  it: /(candidati|candidarti|candidature|postula)/i,
  en: /(apply|browse|discover|work with)/i,
  de: /(bewerb|entdeck|durchsuch|arbeite)/i,
  fr: /(postul|parcour|découvr|travaillez)/i,
};

const KEYWORD: Record<JobPageLocale, RegExp> = {
  it: /lavoro|offerte|Ticino/i,
  en: /jobs|Ticino|Switzerland/i,
  de: /Stellen|Tessin|Jobs/i,
  fr: /emploi|Tessin|offres/i,
};

describe('isValidMetaLength', () => {
  it('exports the SERP-safe thresholds', () => {
    expect(META_MIN_CHARS).toBe(140);
    expect(META_MAX_CHARS).toBe(150);
  });

  it('matches the 140-150 range', () => {
    expect(isValidMetaLength('a'.repeat(139))).toBe(false);
    expect(isValidMetaLength('a'.repeat(140))).toBe(true);
    expect(isValidMetaLength('a'.repeat(150))).toBe(true);
    expect(isValidMetaLength('a'.repeat(151))).toBe(false);
  });
});

describe('buildListingHubMeta — listing hub', () => {
  it('stays within 140-150 chars across all locales and counts', () => {
    for (const locale of LOCALES) {
      for (const count of SAMPLE_COUNTS) {
        const meta = buildListingHubMeta({ locale, count });
        expect(
          isValidMetaLength(meta),
          `${locale} count=${count}: "${meta}" length=${visibleLength(meta)}`,
        ).toBe(true);
      }
    }
  });

  it('contains primary keyword per locale', () => {
    for (const locale of LOCALES) {
      const m = buildListingHubMeta({ locale, count: 2408 });
      expect(m, `${locale} keyword`).toMatch(KEYWORD[locale]);
    }
  });

  it('contains live count when count > 0', () => {
    for (const locale of LOCALES) {
      expect(buildListingHubMeta({ locale, count: 2408 })).toContain('2408');
    }
  });

  it('contains a CTA verb per locale', () => {
    for (const locale of LOCALES) {
      const m = buildListingHubMeta({ locale, count: 100 });
      expect(m, `${locale} CTA`).toMatch(CTA_KEYWORDS[locale]);
    }
  });

  it('is deterministic', () => {
    expect(buildListingHubMeta({ locale: 'it', count: 100 }))
      .toBe(buildListingHubMeta({ locale: 'it', count: 100 }));
  });
});

describe('buildCityHubMeta — per-city hub', () => {
  it('stays within 140-150 chars across all locales, cities, counts', () => {
    for (const locale of LOCALES) {
      for (const city of CITIES) {
        for (const count of SAMPLE_COUNTS) {
          const meta = buildCityHubMeta({ locale, cityDisplay: city, count });
          expect(
            isValidMetaLength(meta),
            `${locale}/${city} count=${count}: len=${visibleLength(meta)} "${meta}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('mentions the city name', () => {
    for (const city of CITIES) {
      for (const locale of LOCALES) {
        const m = buildCityHubMeta({ locale, cityDisplay: city, count: 50 });
        expect(m).toContain(city);
      }
    }
  });

  it('contains CTA verb', () => {
    for (const locale of LOCALES) {
      const m = buildCityHubMeta({ locale, cityDisplay: 'Lugano', count: 50 });
      expect(m).toMatch(CTA_KEYWORDS[locale]);
    }
  });

  it('disambiguates repeated Italian city names with their canton', () => {
    const argovia = buildCityHubMeta({ locale: 'it', cityDisplay: 'Lengnau', cantonDisplay: 'Argovia', count: 1 });
    const berna = buildCityHubMeta({ locale: 'it', cityDisplay: 'Lengnau', cantonDisplay: 'Berna', count: 1 });
    expect(argovia).toContain('Lengnau (Canton Argovia)');
    expect(berna).toContain('Lengnau (Canton Berna)');
    expect(argovia).not.toBe(berna);
    expect(isValidMetaLength(argovia)).toBe(true);
    expect(isValidMetaLength(berna)).toBe(true);
  });
});

// Per-canton hub (issue #2996 — canton landings shipped a ~50-char thin lede
// flagged "Description too short" by GSC). Includes the longest localized
// canton names + the Switzerland-wide aggregator.
const CANTONS = [
  'Argovia', 'Zurigo', 'Aargau', 'Zürich', 'Graubünden', 'Vallese',
  'Appenzell Ausserrhoden', 'Appenzell Rhodes-Extérieures', 'San Gallo', 'Saint-Gall',
] as const;
const AGGREGATES: Record<JobPageLocale, string> = {
  it: 'Svizzera', en: 'Switzerland', de: 'Schweiz', fr: 'Suisse',
};

describe('buildCantonHubMeta — per-canton hub', () => {
  it('stays within 140-150 chars across all locales, cantons, counts', () => {
    for (const locale of LOCALES) {
      for (const canton of CANTONS) {
        for (const count of SAMPLE_COUNTS) {
          const meta = buildCantonHubMeta({ locale, cantonDisplay: canton, count });
          expect(
            isValidMetaLength(meta),
            `${locale}/${canton} count=${count}: len=${visibleLength(meta)} "${meta}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('aggregator stays within 140-150 and does not duplicate the country name', () => {
    for (const locale of LOCALES) {
      const country = AGGREGATES[locale];
      for (const count of SAMPLE_COUNTS) {
        const meta = buildCantonHubMeta({ locale, cantonDisplay: country, count, isAggregate: true });
        expect(
          isValidMetaLength(meta),
          `${locale} aggregate count=${count}: len=${visibleLength(meta)} "${meta}"`,
        ).toBe(true);
        // ", <country>" region suffix must be suppressed for the aggregator.
        expect(meta, `${locale} aggregate dup`).not.toMatch(new RegExp(`${country},\\s*${country}`));
      }
    }
  });

  it('mentions the canton name', () => {
    for (const canton of ['Argovia', 'Zurigo'] as const) {
      for (const locale of LOCALES) {
        const m = buildCantonHubMeta({ locale, cantonDisplay: canton, count: 50 });
        expect(m).toContain(canton);
      }
    }
  });

  it('contains CTA verb and live count when count > 0', () => {
    for (const locale of LOCALES) {
      const m = buildCantonHubMeta({ locale, cantonDisplay: 'Zurigo', count: 137 });
      expect(m, `${locale} CTA`).toMatch(CTA_KEYWORDS[locale]);
      expect(m, `${locale} count`).toContain('137');
    }
  });
});

describe('buildRoleHubMeta — per-role hub', () => {
  it('stays within 140-150 chars across all locales, roles, counts', () => {
    for (const locale of LOCALES) {
      for (const role of ROLES) {
        for (const count of SAMPLE_COUNTS) {
          const meta = buildRoleHubMeta({ locale, roleDisplay: role, count });
          expect(
            isValidMetaLength(meta),
            `${locale}/${role} count=${count}: len=${visibleLength(meta)} "${meta}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('mentions the role in a case-insensitive match', () => {
    for (const role of ROLES) {
      for (const locale of LOCALES) {
        const m = buildRoleHubMeta({ locale, roleDisplay: role, count: 10 });
        expect(m.toLowerCase()).toContain(role.toLowerCase());
      }
    }
  });
});

describe('buildEmployerHubMeta — employer hub', () => {
  it('stays within 140-150 chars across all locales, companies, counts', () => {
    for (const locale of LOCALES) {
      for (const co of COMPANIES) {
        for (const count of SAMPLE_COUNTS) {
          const meta = buildEmployerHubMeta({ locale, companyDisplay: co, count });
          expect(
            isValidMetaLength(meta),
            `${locale}/${co} count=${count}: len=${visibleLength(meta)} "${meta}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('mentions the company', () => {
    for (const co of ['EOC', 'Lidl'] as const) {
      for (const locale of LOCALES) {
        const m = buildEmployerHubMeta({ locale, companyDisplay: co, count: 10 });
        expect(m).toContain(co);
      }
    }
  });

  it('says what the listings show and invents no field of work', () => {
    expect(buildEmployerHubMeta({ locale: 'it', companyDisplay: 'BancaStato', count: 7 }))
      .toMatch(/^Lavora con BancaStato in Ticino: 7 posizioni aperte oggi, con sede/u);
    for (const locale of LOCALES) {
      for (const count of SAMPLE_COUNTS) {
        expect(buildEmployerHubMeta({ locale, companyDisplay: 'BancaStato', count }))
          .not.toMatch(/sanità|commercio|healthcare|retail|Pflege|Handel|santé|commerce/u);
      }
    }
  });

  it('counts one job in the singular', () => {
    const one = { it: '1 posizione aperta oggi', en: '1 open role today', de: 'heute 1 offene Stelle,', fr: "1 poste ouvert aujourd'hui" };
    for (const locale of LOCALES) {
      expect(buildEmployerHubMeta({ locale, companyDisplay: 'Fondazione Diamante', count: 1 })).toContain(one[locale]);
    }
  });
});

describe('buildRecencyHubMeta — recency hub', () => {
  it('stays within 140-150 chars across all locales, days, counts', () => {
    for (const locale of LOCALES) {
      for (const days of DAYS) {
        for (const count of SAMPLE_COUNTS) {
          const meta = buildRecencyHubMeta({ locale, days, count, year: YEAR });
          expect(
            isValidMetaLength(meta),
            `${locale}/${days}d count=${count}: len=${visibleLength(meta)} "${meta}"`,
          ).toBe(true);
        }
      }
    }
  });

  it('includes year when provided', () => {
    for (const locale of LOCALES) {
      expect(buildRecencyHubMeta({ locale, days: 3, count: 10, year: YEAR })).toContain(String(YEAR));
    }
  });

  it('uses "since yesterday" idiom for days=1 per locale', () => {
    expect(buildRecencyHubMeta({ locale: 'it', days: 1, count: 5 }).toLowerCase()).toContain('da ieri');
    expect(buildRecencyHubMeta({ locale: 'en', days: 1, count: 5 }).toLowerCase()).toContain('since yesterday');
    expect(buildRecencyHubMeta({ locale: 'de', days: 1, count: 5 }).toLowerCase()).toContain('seit gestern');
    expect(buildRecencyHubMeta({ locale: 'fr', days: 1, count: 5 }).toLowerCase()).toContain('depuis hier');
  });
});

describe('all 4 locales covered for every page type', () => {
  it('no locale returns empty or fallback', () => {
    for (const locale of LOCALES) {
      expect(buildListingHubMeta({ locale, count: 42 }).length).toBeGreaterThan(0);
      expect(buildCityHubMeta({ locale, cityDisplay: 'Lugano', count: 42 }).length).toBeGreaterThan(0);
      expect(buildRoleHubMeta({ locale, roleDisplay: 'Infermiere', count: 42 }).length).toBeGreaterThan(0);
      expect(buildEmployerHubMeta({ locale, companyDisplay: 'EOC', count: 10 }).length).toBeGreaterThan(0);
      expect(buildRecencyHubMeta({ locale, days: 3, count: 42, year: YEAR }).length).toBeGreaterThan(0);
    }
  });
});

// ──────────────────────────────────────────────────────────────────────
// Regression: non-TI city hubs must NOT hardcode "Ticino Switzerland" /
// "Tessin" / "Tessin Suisse" in the meta description (PR #318 — buildCityHubMeta
// gained optional cantonDisplay).
// ──────────────────────────────────────────────────────────────────────
describe('buildCityHubMeta — non-TI cantonDisplay (no Ticino/Tessin leak)', () => {
  it('EN/DE/FR non-TI: meta substitutes the actual canton', () => {
    const cantonByLocale = {
      en: 'Basel-City',
      de: 'Basel-Stadt',
      fr: 'Bâle-Ville',
    } as const;
    for (const locale of ['en', 'de', 'fr'] as const) {
      const m = buildCityHubMeta({
        locale,
        cityDisplay: 'Pratteln',
        count: 3,
        cantonDisplay: cantonByLocale[locale],
      });
      expect(m, `${locale}`).not.toContain('Ticino');
      expect(m, `${locale}`).not.toContain('Tessin');
      expect(m, `${locale}`).toContain(cantonByLocale[locale]);
      expect(m, `${locale}`).toContain('Pratteln');
    }
  });

  it('TI callers (cantonDisplay undefined) keep legacy Ticino/Tessin copy', () => {
    const en = buildCityHubMeta({ locale: 'en', cityDisplay: 'Lugano', count: 50 });
    const de = buildCityHubMeta({ locale: 'de', cityDisplay: 'Lugano', count: 50 });
    const fr = buildCityHubMeta({ locale: 'fr', cityDisplay: 'Lugano', count: 50 });
    expect(en).toContain('Ticino');
    expect(de).toContain('Tessin');
    expect(fr).toContain('Tessin');
  });
});


describe('job-hub application contract', () => {
  it('non chiude tutti gli hub con la stessa frase', () => {
    const endings = new Set(['Lugano', 'Bellinzona', 'Locarno', 'Mendrisio', 'Chiasso', 'Biasca'].map(cityDisplay => {
      const meta = buildCityHubMeta({ locale: 'it', cityDisplay, count: 120 });
      return JOB_HUB_CTA.it.find(cta => meta.endsWith(cta));
    }));
    expect(endings.size).toBeGreaterThan(1);
  });

  it('preserves the full reading/sign-in CTA even with long names and counts', () => {
    for (const locale of LOCALES) {
      for (const count of SAMPLE_COUNTS) {
        const metas = [
          buildListingHubMeta({ locale, count }),
          buildCityHubMeta({ locale, cityDisplay: 'Bellinzona', count }),
          buildCantonHubMeta({ locale, cantonDisplay: 'Appenzell Rhodes-Extérieures', count }),
          buildRoleHubMeta({ locale, roleDisplay: 'Amministrativo', count }),
          buildEmployerHubMeta({ locale, companyDisplay: 'Casa Anziani Malcantonese', count }),
          buildRecencyHubMeta({ locale, days: 7, count, year: YEAR }),
        ];
        for (const meta of metas) {
          expect(JOB_HUB_CTA[locale].some(cta => meta.endsWith(cta)), meta).toBe(true);
          expect(isValidMetaLength(meta), meta).toBe(true);
        }
      }
    }
  });
});
