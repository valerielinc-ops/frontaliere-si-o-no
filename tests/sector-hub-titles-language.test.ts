/**
 * «Emploi Chefs de projet Tessin 2026 — 19 offerte» was published: the shared
 * title formatter wrote the Italian word after the count in every language.
 */
import { describe, expect, it } from 'vitest';
import { buildSectorHubSeo, SECTOR_HUB_DISPLAY } from '@/build-plugins/jobSectorLanding';
import { formatSeoTitle } from '@/build-plugins/shared/seoContentTokensPure';

const NOUNS = { it: ['offerta', 'offerte'], en: ['opening', 'openings'], de: ['Stelle', 'Stellen'], fr: ['offre', 'offres'] } as const;
const FOREIGN = ['en', 'de', 'fr'] as const;
const ITALIAN = /(?<![\p{L}-])(?:offerta|offerte|lavoro|posizion[ei]|annunci[o]?)(?![\p{L}-])/iu;

describe('count word in job titles', () => {
  it('follows the language, singular and plural', () => {
    for (const locale of ['it', ...FOREIGN] as const) {
      const [one, many] = NOUNS[locale];
      expect(formatSeoTitle({ keyword: 'Chef', count: 1, locale })).toBe(`Chef — 1 ${one}`);
      expect(formatSeoTitle({ keyword: 'Chef', count: 19, locale })).toBe(`Chef — 19 ${many}`);
    }
    expect(formatSeoTitle({ keyword: 'Chef', count: 19 })).toBe('Chef — 19 offerte');
  });

  it('keeps Italian out of every translated sector hub', () => {
    const offenders: string[] = [];
    for (const sector of Object.keys(SECTOR_HUB_DISPLAY.it) as Array<keyof typeof SECTOR_HUB_DISPLAY.it>) {
      for (const locale of FOREIGN) {
        for (const count of [0, 1, 66]) {
          const { title, ogT, h1, desc } = buildSectorHubSeo(locale, sector, count, 2026);
          for (const [field, text] of Object.entries({ title, ogT, h1, desc })) {
            if (ITALIAN.test(text)) offenders.push(`${locale} ${sector} ${count} ${field}: ${text}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
