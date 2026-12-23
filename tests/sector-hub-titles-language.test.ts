/**
 * «Emploi Chefs de projet Tessin 2026 — 19 offerte» was published: an Italian
 * word after the count in every language. Every sector hub, in every foreign
 * language, with no job, one and many.
 */
import { describe, expect, it } from 'vitest';
import { buildSectorHubSeo, SECTOR_HUB_DISPLAY } from '@/build-plugins/jobSectorLanding';

const ITALIAN = /(?<![\p{L}-])(?:offerta|offerte|lavoro|posizion[ei]|annunci[o]?)(?![\p{L}-])/iu;

describe('titles of the sector hubs', () => {
  it('keep Italian out of every translated sector hub', () => {
    const offenders: string[] = [];
    for (const sector of Object.keys(SECTOR_HUB_DISPLAY.it) as Array<keyof typeof SECTOR_HUB_DISPLAY.it>) {
      for (const locale of ['en', 'de', 'fr'] as const) {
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
